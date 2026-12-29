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
