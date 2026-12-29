<?php
declare(strict_types=1);

namespace MiTaller;

use PDO;
use RuntimeException;
use Throwable;

final class DomainError extends RuntimeException
{
    public function __construct(public readonly int $status, string $message) { parent::__construct($message); }
}

final class Domain
{
    // $actorId MUST come from the validated server session, never from request input.
    public function __construct(private readonly PDO $db, private readonly string $actorId) { self::validateUuid($actorId); }

    public static function validateUuid(string $id): void
    {
        if (!preg_match('/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/D', $id)) {
            throw new DomainError(400, 'Identificador inválido');
        }
    }

    public static function uuid(): string
    {
        $b = random_bytes(16);
        $b[6] = chr((ord($b[6]) & 15) | 64);
        $b[8] = chr((ord($b[8]) & 63) | 128);
        return vsprintf('%s%s-%s-%s-%s-%s%s%s', str_split(bin2hex($b), 4));
    }

    private function run(string $sql, array $params = []): \PDOStatement
    {
        $q = $this->db->prepare($sql);
        $q->execute($params);
        return $q;
    }

    private function member(string $workshopId, bool $manage = false, bool $lock = false): void
    {
        self::validateUuid($workshopId);
        $sql = "SELECT m.role FROM workshop_members m JOIN users u ON u.id=m.user_id WHERE m.workshop_id=? AND m.user_id=? AND u.status='active'";
        $role = $this->run($sql . ($lock ? ' FOR UPDATE' : ''), [$workshopId, $this->actorId])->fetchColumn();
        if ($role === false || ($manage && !in_array($role, ['owner', 'admin'], true))) {
            throw new DomainError(403, 'Sin permisos para este taller');
        }
    }

    private function tx(callable $fn): mixed
    {
        $this->db->beginTransaction();
        try { $result = $fn(); $this->db->commit(); return $result; }
        catch (Throwable $e) { if ($this->db->inTransaction()) $this->db->rollBack(); throw $e; }
    }

    public function listJobs(string $workshopId, int $limit = 50, int $offset = 0): array
    {
        $this->member($workshopId);
        $limit = max(1, min(100, $limit)); $offset = max(0, min(100000, $offset));
        $rows = $this->run("SELECT j.* FROM jobs j JOIN workshop_members m ON m.workshop_id=j.workshop_id JOIN users u ON u.id=m.user_id WHERE j.workshop_id=? AND m.user_id=? AND u.status='active' ORDER BY j.updated_at DESC,j.id LIMIT $limit OFFSET $offset", [$workshopId, $this->actorId])->fetchAll();
        foreach ($rows as &$row) { $row['payload'] = json_decode($row['payload'], false, 512, JSON_THROW_ON_ERROR); }
        return $rows;
    }

    public function getJob(string $workshopId,string $id): ?array
    {
        self::validateUuid($id);
        $this->member($workshopId);
        $row=$this->run("SELECT j.* FROM jobs j JOIN workshop_members m ON m.workshop_id=j.workshop_id JOIN users u ON u.id=m.user_id WHERE j.workshop_id=? AND j.id=? AND m.user_id=? AND u.status='active'",[$workshopId,$id,$this->actorId])->fetch();
        if(!$row)return null;
        $row['payload']=json_decode($row['payload'],false,512,JSON_THROW_ON_ERROR);
        return $row;
    }

    public function saveJob(string $workshopId, string $id, int $baseRevision, array $data): int
    {
        self::validateUuid($id);
        if ($baseRevision < 0 || $baseRevision >= 2147483647 || !in_array($data['status'] ?? null, ['Borrador','Enviado','Aprobado','Rechazado'], true) || !is_object($data['payload'] ?? null)) {
            throw new DomainError(400, 'Presupuesto inválido');
        }
        $payload = json_encode($data['payload'], JSON_THROW_ON_ERROR | JSON_UNESCAPED_UNICODE);
        if (strlen($payload) > 8 * 1024 * 1024) throw new DomainError(413, 'Presupuesto demasiado grande');
        $fields = [];
        foreach (['local_id','job_number','customer_name','vehicle_plate'] as $key) {
            $value = $data[$key] ?? null;
            if ($value !== null && (!is_string($value) || strlen($value) > ($key === 'local_id' ? 255 : 4096))) throw new DomainError(400, 'Campo inválido');
            $fields[] = $value;
        }
        return $this->tx(function () use ($workshopId, $id, $baseRevision, $data, $payload, $fields) {
            $this->member($workshopId, lock: true);
            $row = $this->run('SELECT revision FROM jobs WHERE id=? AND workshop_id=? FOR UPDATE', [$id,$workshopId])->fetch();
            if ($row === false) {
                if ($baseRevision !== 0) throw new DomainError(409, 'Revisión desactualizada');
                try {
                    $this->run('INSERT INTO jobs (id,workshop_id,local_id,job_number,customer_name,vehicle_plate,status,payload,revision) VALUES (?,?,?,?,?,?,?,?,1)', [$id,$workshopId,...$fields,$data['status'],$payload]);
                } catch (\PDOException $e) {
                    if (($e->errorInfo[1] ?? null) === 1062) throw new DomainError(409, 'Identificador o registro duplicado');
                    throw $e;
                }
                return 1;
            }
            if ((int)$row['revision'] !== $baseRevision) throw new DomainError(409, 'Revisión desactualizada');
            $this->run('UPDATE jobs SET local_id=?,job_number=?,customer_name=?,vehicle_plate=?,status=?,payload=?,revision=revision+1,updated_at=UTC_TIMESTAMP(6) WHERE id=? AND workshop_id=? AND revision=?', [...$fields,$data['status'],$payload,$id,$workshopId,$baseRevision]);
            return $baseRevision + 1;
        });
    }

    public function deleteJob(string $workshopId, string $id, int $baseRevision): void
    {
        self::validateUuid($id);
        $this->tx(function () use ($workshopId, $id, $baseRevision) {
            $this->member($workshopId, manage: true, lock: true);
            if ($this->run('DELETE FROM jobs WHERE id=? AND workshop_id=? AND revision=?', [$id,$workshopId,$baseRevision])->rowCount() !== 1) {
                throw new DomainError(409, 'Registro inexistente o revisión desactualizada');
            }
        });
    }

    private static function textValue(array $data,string $key,int $max=4096,bool $required=false): ?string
    {
        $v=$data[$key]??null;
        if ($v===null && !$required) return null;
        if (!is_string($v)||strlen($v)>$max||($required&&trim($v)==='')) throw new DomainError(400,'Campo inválido: '.$key);
        return trim($v);
    }

    private static function decimal(mixed $v,int $scale): string
    {
        if ((!is_string($v)&&!is_int($v))||!preg_match('/^\d{1,'.(14-$scale).'}(?:\.\d{1,'.$scale.'})?$/D',(string)$v)) throw new DomainError(400,'Cantidad o precio inválido');
        return (string)$v;
    }

    public function workshop(string $workshopId): array
    {
        $this->member($workshopId);
        $row=$this->run("SELECT w.* FROM workshops w JOIN workshop_members m ON m.workshop_id=w.id JOIN users u ON u.id=m.user_id WHERE w.id=? AND m.user_id=? AND u.status='active'",[$workshopId,$this->actorId])->fetch();
        if (!$row) throw new DomainError(403,'Sin permisos para este taller');
        return $row;
    }

    public function updateWorkshop(string $workshopId,array $data): array
    {
        $keys=['name','legal_name','tax_id','phone','whatsapp','email','address'];
        $values=[];
        foreach($keys as $key) $values[]=self::textValue($data,$key,$key==='address'?4096:254,$key==='name');
        if ($values[5]!==null&&$values[5]!==''&&!filter_var($values[5],FILTER_VALIDATE_EMAIL)) throw new DomainError(400,'Correo inválido');
        return $this->tx(function() use($workshopId,$values){
            $this->member($workshopId,manage:true,lock:true);
            $this->run('UPDATE workshops SET name=?,legal_name=?,tax_id=?,phone=?,whatsapp=?,email=?,address=? WHERE id=?',[...$values,$workshopId]);
            return $this->workshop($workshopId);
        });
    }

    public function listStock(string $workshopId,int $limit=100,int $offset=0): array
    {
        $this->member($workshopId);
        $limit=max(1,min(200,$limit));$offset=max(0,min(100000,$offset));
        $rows=$this->run("SELECT i.* FROM stock_items i JOIN workshop_members m ON m.workshop_id=i.workshop_id JOIN users u ON u.id=m.user_id WHERE i.workshop_id=? AND m.user_id=? AND u.status='active' ORDER BY i.name,i.id LIMIT $limit OFFSET $offset",[$workshopId,$this->actorId])->fetchAll();
        foreach($rows as &$row) {
            $row['compatibilities']=$this->run("SELECT c.* FROM part_compatibility c JOIN workshop_members m ON m.workshop_id=c.workshop_id JOIN users u ON u.id=m.user_id WHERE c.workshop_id=? AND c.stock_item_id=? AND m.user_id=? AND u.status='active' ORDER BY c.id",[$workshopId,$row['id'],$this->actorId])->fetchAll();
        }
        return $rows;
    }

    public function saveStock(string $workshopId,string $id,array $data,array $compatibilities,bool $create): array
    {
        self::validateUuid($id);
        $name=self::textValue($data,'name',480,true);
        $category=self::textValue($data,'category',100,true);
        if (!in_array($category,['Pinturas','Materiales','Insumos','Repuestos','Otros'],true)) throw new DomainError(400,'Categoría inválida');
        $fields=['name'=>$name,'category'=>$category];
        foreach(['brand','sku','description','unit','location','notes'] as $key) $fields[$key]=self::textValue($data,$key,4096,$key==='unit');
        foreach(['purchase_price'=>2,'sale_price'=>2,'minimum_quantity'=>3] as $key=>$scale) {
            if (array_key_exists($key,$data)) $fields[$key]=$data[$key]===null?null:self::decimal($data[$key],$scale);
        }
        $initial=$create?self::decimal($data['initial_quantity']??'0',3):'0';
        if (count($compatibilities)>100) throw new DomainError(400,'Demasiadas compatibilidades');
        $compat=[];
        foreach($compatibilities as $c) {
            if(!is_object($c)) throw new DomainError(400,'Compatibilidad inválida');
            $c=(array)$c;
            $start=$c['year_from']??null;$end=$c['year_to']??null;
            foreach([$start,$end] as $year) if($year!==null&&(!is_int($year)||$year<1900||$year>2100)) throw new DomainError(400,'Año inválido');
            if($start!==null&&$end!==null&&$start>$end) throw new DomainError(400,'Rango inválido');
            $compat[]=[self::textValue($c,'vehicle_make',254,true),self::textValue($c,'vehicle_model',254)??'', $start,$end,self::textValue($c,'version',254),self::textValue($c,'position',254)];
        }
        return $this->tx(function() use($workshopId,$id,$fields,$compat,$create,$initial){
            $this->member($workshopId,lock:true);
            $exists=$this->run('SELECT id FROM stock_items WHERE id=? AND workshop_id=? FOR UPDATE',[$id,$workshopId])->fetchColumn();
            if($create){
                if($exists) throw new DomainError(409,'Producto duplicado');
                $keys=array_keys($fields);
                $this->run('INSERT INTO stock_items(id,workshop_id,quantity,'.implode(',',$keys).') VALUES (?,?,0,'.implode(',',array_fill(0,count($keys),'?')).')',[$id,$workshopId,...array_values($fields)]);
                if((float)$initial>0){
                    $this->run('UPDATE stock_items SET quantity=? WHERE id=? AND workshop_id=?',[$initial,$id,$workshopId]);
                    $this->run('INSERT INTO stock_movements(id,stock_item_id,workshop_id,quantity_change,reason,created_by) VALUES (?,?,?,?,?,?)',[self::uuid(),$id,$workshopId,$initial,'Stock inicial',$this->actorId]);
                }
            }else{
                if(!$exists) throw new DomainError(404,'Producto inexistente');
                $this->run('UPDATE stock_items SET '.implode(',',array_map(fn($k)=>$k.'=?',array_keys($fields))).' WHERE id=? AND workshop_id=?',[...array_values($fields),$id,$workshopId]);
                $this->run('DELETE FROM part_compatibility WHERE stock_item_id=? AND workshop_id=?',[$id,$workshopId]);
            }
            foreach($compat as $c) $this->run('INSERT INTO part_compatibility(id,stock_item_id,workshop_id,vehicle_make,vehicle_model,year_from,year_to,version,position) VALUES (?,?,?,?,?,?,?,?,?)',[self::uuid(),$id,$workshopId,...$c]);
            $row=$this->run('SELECT * FROM stock_items WHERE id=? AND workshop_id=?',[$id,$workshopId])->fetch();
            $row['compatibilities']=$this->run('SELECT * FROM part_compatibility WHERE stock_item_id=? AND workshop_id=?',[$id,$workshopId])->fetchAll();
            return $row;
        });
    }

    public function archiveStock(string $workshopId,string $id,bool $archive): void
    {
        self::validateUuid($id);
        $this->tx(function() use($workshopId,$id,$archive){
            $this->member($workshopId,lock:true);
            if(!$this->run('SELECT id FROM stock_items WHERE id=? AND workshop_id=? FOR UPDATE',[$id,$workshopId])->fetchColumn()) throw new DomainError(404,'Producto inexistente');
            $this->run('UPDATE stock_items SET archived_at='.($archive?'UTC_TIMESTAMP(6)':'NULL').' WHERE id=? AND workshop_id=?',[$id,$workshopId]);
        });
    }

    public function listMovements(string $workshopId,?string $itemId,int $limit=60): array
    {
        $this->member($workshopId);
        $limit=max(1,min(200,$limit));$params=[$workshopId,$this->actorId];$filter='';
        if($itemId!==null){self::validateUuid($itemId);$filter=' AND s.stock_item_id=?';$params[]=$itemId;}
        return $this->run("SELECT s.* FROM stock_movements s JOIN workshop_members m ON m.workshop_id=s.workshop_id JOIN users u ON u.id=m.user_id WHERE s.workshop_id=? AND m.user_id=? AND u.status='active'".$filter." ORDER BY s.created_at DESC,s.id LIMIT $limit",$params)->fetchAll();
    }

    public function createWorkshop(string $name,array $data=[]): array
    {
        $name=self::textValue(['name'=>$name],'name',254,true);
        $values=[];
        foreach(['legal_name','tax_id','phone','whatsapp','email','address'] as $key) $values[]=self::textValue($data,$key,$key==='address'?4096:254);
        if($values[4]!==null&&$values[4]!==''&&!filter_var($values[4],FILTER_VALIDATE_EMAIL)) throw new DomainError(400,'Correo inválido');
        return $this->tx(function() use($name,$values){
            if(!$this->run("SELECT id FROM users WHERE id=? AND status='active' FOR UPDATE",[$this->actorId])->fetchColumn()) throw new DomainError(403,'Cuenta inactiva');
            $id=self::uuid();
            $this->run('INSERT INTO workshops(id,name,created_by,legal_name,tax_id,phone,whatsapp,email,address) VALUES (?,?,?,?,?,?,?,?,?)',[$id,$name,$this->actorId,...$values]);
            $this->run("INSERT INTO workshop_members(workshop_id,user_id,role) VALUES (?,?,'owner')",[$id,$this->actorId]);
            return $this->workshop($id);
        });
    }

    public function members(string $workshopId): array
    {
        $this->member($workshopId,true);
        return $this->run("SELECT m.user_id,m.role,u.email,u.status,p.display_name,p.phone FROM workshop_members m JOIN users u ON u.id=m.user_id LEFT JOIN user_profiles p ON p.user_id=m.user_id JOIN workshop_members caller ON caller.workshop_id=m.workshop_id JOIN users cu ON cu.id=caller.user_id WHERE m.workshop_id=? AND caller.user_id=? AND caller.role IN ('owner','admin') AND cu.status='active' ORDER BY m.role,u.email",[$workshopId,$this->actorId])->fetchAll();
    }

    // All team mutations serialize on the workshop row, preserving the last owner.
    private function lockTeam(string $workshopId): string
    {
        self::validateUuid($workshopId);
        if(!$this->run('SELECT id FROM workshops WHERE id=? FOR UPDATE',[$workshopId])->fetchColumn()) throw new DomainError(403,'Sin permisos para este taller');
        $this->member($workshopId,true,true);
        return $this->run('SELECT role FROM workshop_members WHERE workshop_id=? AND user_id=?',[$workshopId,$this->actorId])->fetchColumn();
    }

    private function setRoleLocked(string $workshopId,string $target,?string $role,string $callerRole): void
    {
        if($role!==null&&!in_array($role,['owner','admin','staff'],true)) throw new DomainError(400,'Rol inválido');
        $old=$this->run('SELECT role FROM workshop_members WHERE workshop_id=? AND user_id=? FOR UPDATE',[$workshopId,$target])->fetchColumn();
        if($callerRole!=='owner'&&($old==='owner'||$role==='owner')) throw new DomainError(403,'Solo el propietario puede cambiar propietarios');
        if($old==='owner'&&$role!=='owner'){
            $owners=$this->run("SELECT user_id FROM workshop_members WHERE workshop_id=? AND role='owner' FOR UPDATE",[$workshopId])->fetchAll();
            if(count($owners)<=1) throw new DomainError(409,'El taller debe conservar al menos un propietario');
        }
        if($role===null){$this->run('DELETE FROM workshop_members WHERE workshop_id=? AND user_id=?',[$workshopId,$target]);return;}
        if(!$this->run("SELECT id FROM users WHERE id=? AND status<>'disabled' FOR UPDATE",[$target])->fetchColumn()) throw new DomainError(404,'Usuario inexistente o inactivo');
        $this->run('INSERT INTO workshop_members(workshop_id,user_id,role) VALUES (?,?,?) ON DUPLICATE KEY UPDATE role=?',[$workshopId,$target,$role,$role]);
    }

    public function changeMember(string $workshopId,string $target,?string $role): void
    {
        self::validateUuid($target);
        $this->tx(function() use($workshopId,$target,$role){
            $caller=$this->lockTeam($workshopId);
            $this->setRoleLocked($workshopId,$target,$role,$caller);
        });
    }

    // Invitation to a new email creates a pending account and membership atomically.
    // Existing accounts must be associated by explicit ID, not silently reset.
    public function invite(string $workshopId,string $email,string $role,?string $name=null,?string $phone=null): array
    {
        $email=Auth::email($email);
        $name=trim($name??'')?:explode('@',$email)[0];
        $phone=trim($phone??'')?:null;
        if(strlen($name)>200||($phone!==null&&(!preg_match('/^[+\d\s()-]{6,30}$/D',$phone)||strlen(preg_replace('/\D/','',$phone))<6))) throw new DomainError(400,'Datos de perfil inválidos.');
        return $this->tx(function() use($workshopId,$email,$role,$name,$phone){
            $caller=$this->lockTeam($workshopId);
            if(!in_array($role,['owner','admin','staff'],true)||($caller!=='owner'&&$role==='owner')) throw new DomainError(403,'Rol no autorizado');
            if($this->run('SELECT id FROM users WHERE email=? FOR UPDATE',[$email])->fetchColumn()) throw new DomainError(409,'La cuenta ya existe. Vinculala por ID de usuario.');
            $id=self::uuid();
            $this->run("INSERT INTO users(id,email,status) VALUES (?,?,'pending_reset')",[$id,$email]);
            $this->run('INSERT INTO user_profiles(user_id,display_name,phone) VALUES (?,?,?)',[$id,$name,$phone]);
            $this->setRoleLocked($workshopId,$id,$role,$caller);
            $token=Auth::token();
            $this->run("INSERT INTO auth_tokens(token_hash,user_id,purpose,expires_at) VALUES (?,?,'verify',UTC_TIMESTAMP(6)+INTERVAL 30 MINUTE)",[hash('sha256',$token),$id]);
            return ['user_id'=>$id,'token'=>$token];
        });
    }

    public function recordStockMovement(string $workshopId, string $itemId, string $movementId, string $delta, string $reason): string
    {
        self::validateUuid($itemId); self::validateUuid($movementId);
        $reason = trim($reason);
        if (!preg_match('/^-?\d{1,11}(?:\.\d{1,3})?$/D', $delta) || (float)$delta === 0.0 || $reason === '' || strlen($reason) > 4096) {
            throw new DomainError(400, 'Movimiento inválido');
        }
        return $this->tx(function () use ($workshopId,$itemId,$movementId,$delta,$reason) {
            $this->member($workshopId, lock: true);
            if (!$this->run('SELECT id FROM stock_items WHERE id=? AND workshop_id=? AND archived_at IS NULL FOR UPDATE', [$itemId,$workshopId])->fetch()) {
                throw new DomainError(404, 'Producto inexistente');
            }
            $existing = $this->run('SELECT id, (stock_item_id=? AND workshop_id=? AND quantity_change=CAST(? AS DECIMAL(14,3)) AND BINARY reason=BINARY ? AND created_by=?) AS matches_request FROM stock_movements WHERE id=? FOR UPDATE', [$itemId,$workshopId,$delta,$reason,$this->actorId,$movementId])->fetch();
            if ($existing) {
                if ((int)$existing['matches_request'] !== 1) throw new DomainError(409, 'Movimiento duplicado');
                return $movementId;
            }
            $changed = $this->run('UPDATE stock_items SET quantity=quantity+CAST(? AS DECIMAL(14,3)) WHERE id=? AND workshop_id=? AND quantity+CAST(? AS DECIMAL(14,3))>=0', [$delta,$itemId,$workshopId,$delta])->rowCount();
            if ($changed !== 1) throw new DomainError(409, 'Stock insuficiente');
            $this->run('INSERT INTO stock_movements (id,stock_item_id,workshop_id,quantity_change,reason,created_by) VALUES (?,?,?,?,?,?)', [$movementId,$itemId,$workshopId,$delta,$reason,$this->actorId]);
            return $movementId;
        });
    }
}
