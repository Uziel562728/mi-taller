<?php
declare(strict_types=1);

namespace MiTaller;

use PDO;
use Throwable;

final class Auth
{
    public const COOKIE = '__Host-mitaller_session';
    public const TTL = 43200;
    private const IDLE = 1800;
    // Valid bcrypt hash solely for timing equalization when an account is absent.
    private const DUMMY = '$2y$12$92IXUNpkjO0rOQ5byMi.Ye4oKoEa3Ro9llC/.og/at2uheWG/igi.';

    public function __construct(private readonly PDO $db) {}

    private function run(string $sql, array $params = []): \PDOStatement
    {
        $q = $this->db->prepare($sql); $q->execute($params); return $q;
    }

    private function tx(callable $fn): mixed
    {
        $this->db->beginTransaction();
        try { $value = $fn(); $this->db->commit(); return $value; }
        catch (Throwable $e) { if ($this->db->inTransaction()) $this->db->rollBack(); throw $e; }
    }

    public static function email(string $value): string
    {
        $value = strtolower(trim($value));
        if (strlen($value) > 254 || !filter_var($value, FILTER_VALIDATE_EMAIL)) throw new DomainError(400, 'Correo inválido');
        return $value;
    }

    public static function password(string $value): string
    {
        if (strlen($value) < 8 || strlen($value) > 72 || str_contains($value, "\0")) throw new DomainError(400, 'La contraseña debe tener entre 8 y 72 bytes.');
        return password_hash($value, PASSWORD_BCRYPT, ['cost'=>12]);
    }

    public static function token(): string { return bin2hex(random_bytes(32)); }
    private static function hash(string $token): string { return hash('sha256', $token); }
    private static function validToken(string $token): bool { return preg_match('/^[a-f0-9]{64}$/D', $token) === 1; }

    // Fixed 15-minute windows; IP from REMOTE_ADDR only, not untrusted forwarding headers.
    // Check both global IP and account buckets before expensive operations.
    public function limit(string $action, string $ip, string $email = '', int $ipMax = 30, int $emailMax = 8): void
    {
        foreach ([['ip:'.$ip,$ipMax],['account:'.$email,$emailMax]] as [$key,$max]) {
            if ($key === 'account:') continue;
            $bucket = self::hash($action.':'.$key);
            $this->run('INSERT INTO auth_throttle(bucket,attempts,window_end) VALUES (?,1,UTC_TIMESTAMP(6)+INTERVAL 15 MINUTE) ON DUPLICATE KEY UPDATE attempts=IF(window_end<=UTC_TIMESTAMP(6),1,attempts+1),window_end=IF(window_end<=UTC_TIMESTAMP(6),UTC_TIMESTAMP(6)+INTERVAL 15 MINUTE,window_end)', [$bucket]);
            if ((int)$this->run('SELECT attempts FROM auth_throttle WHERE bucket=?',[$bucket])->fetchColumn() > $max) throw new DomainError(429, 'Demasiados intentos. Intentá más tarde.');
        }
    }

    public function login(string $email, string $password, string $ip): array
    {
        $email = self::email($email);
        $this->limit('login',$ip,$email);
        if (strlen($password)>72 || str_contains($password,"\0")) throw new DomainError(401,'Correo o contraseña incorrectos.');
        return $this->tx(function () use ($email,$password) {
            $user = $this->run('SELECT id,email,password_hash,status FROM users WHERE email=? FOR UPDATE',[$email])->fetch();
            $ok = password_verify($password,$user['password_hash'] ?? self::DUMMY);
            if (!$ok || !$user || $user['status'] !== 'active' || !$user['password_hash']) throw new DomainError(401,'Correo o contraseña incorrectos.');
            $token = self::token();
            $this->run('INSERT INTO auth_sessions(token_hash,user_id,expires_at) VALUES (?,?,UTC_TIMESTAMP(6)+INTERVAL 12 HOUR)',[self::hash($token),$user['id']]);
            return ['token'=>$token,'user'=>['id'=>$user['id'],'email'=>$user['email']]];
        });
    }

    public function user(string $token): array
    {
        if (!self::validToken($token)) throw new DomainError(401,'Iniciá sesión.');
        $hash=self::hash($token);
        $u=$this->run("SELECT u.id,u.email,TIMESTAMPDIFF(SECOND,'1970-01-01 00:00:00',s.expires_at) AS expires_at FROM auth_sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at>UTC_TIMESTAMP(6) AND s.last_seen_at>UTC_TIMESTAMP(6)-INTERVAL 30 MINUTE AND u.status='active'",[$hash])->fetch();
        if (!$u) throw new DomainError(401,'Tu sesión expiró.');
        $this->run('UPDATE auth_sessions SET last_seen_at=UTC_TIMESTAMP(6) WHERE token_hash=? AND last_seen_at<UTC_TIMESTAMP(6)-INTERVAL 1 MINUTE',[$hash]);
        $u['new_email']=$this->run('SELECT new_email FROM auth_email_changes WHERE user_id=? AND expires_at>UTC_TIMESTAMP(6)',[$u['id']])->fetchColumn() ?: null;
        return $u;
    }

    public function logout(string $token): void
    {
        if (self::validToken($token)) $this->run('DELETE FROM auth_sessions WHERE token_hash=?',[self::hash($token)]);
    }

    public function profile(string $userId): array
    {
        return $this->run('SELECT user_id,display_name,phone,created_at FROM user_profiles WHERE user_id=?',[$userId])->fetch() ?: ['user_id'=>$userId,'display_name'=>null,'phone'=>null];
    }

    public function workshops(string $userId): array
    {
        $rows=$this->run('SELECT m.role,w.* FROM workshop_members m JOIN workshops w ON w.id=m.workshop_id WHERE m.user_id=? ORDER BY w.name,w.id',[$userId])->fetchAll();
        return array_map(function($r){$role=$r['role'];unset($r['role']);return ['workshop_id'=>$r['id'],'role'=>$role,'workshop'=>$r];},$rows);
    }

    public function updateProfile(string $userId,string $name,?string $phone): array
    {
        $name=trim($name);$phone=$phone===null?null:trim($phone);
        if(strlen($name)<2||strlen($name)>200||($phone!==null&&$phone!==''&&(!preg_match('/^[+\d\s()-]{6,30}$/D',$phone)||strlen(preg_replace('/\D/','',$phone))<6))) throw new DomainError(400,'Datos de perfil inválidos.');
        $this->tx(function() use($userId,$name,$phone){
            if(!$this->run("SELECT id FROM users WHERE id=? AND status='active' FOR UPDATE",[$userId])->fetchColumn()) throw new DomainError(403,'Cuenta inactiva.');
            $this->run('INSERT INTO user_profiles(user_id,display_name,phone) VALUES (?,?,?) ON DUPLICATE KEY UPDATE display_name=?,phone=?',[$userId,$name,$phone?:null,$name,$phone?:null]);
        });
        return $this->profile($userId);
    }

    // No role or membership can be requested by a publicly registering user.
    // Set password only AFTER proving possession of the email, never before.
    public function register(string $email,string $name,?string $phone,string $ip): ?string
    {
        $email=self::email($email); $name=trim($name);
        if (strlen($name)<2 || strlen($name)>200 || ($phone!==null && strlen($phone)>30)) throw new DomainError(400,'Datos de perfil inválidos.');
        $this->limit('register',$ip,$email,12,3);
        return $this->tx(function() use($email,$name,$phone){
            $u=$this->run('SELECT id,status FROM users WHERE email=? FOR UPDATE',[$email])->fetch();
            if ($u) return null;
            $id=Domain::uuid();
            $this->run("INSERT INTO users(id,email,status) VALUES (?,?,'pending_reset')",[$id,$email]);
            $this->run('INSERT INTO user_profiles(user_id,display_name,phone) VALUES (?,?,?)',[$id,$name,$phone]);
            return $this->issue($id,'verify');
        });
    }

    public function resetRequest(string $email,string $ip): ?string
    {
        $email=self::email($email);
        $this->limit('reset',$ip,$email,15,3);
        return $this->tx(function() use($email){
            $u=$this->run("SELECT id,status FROM users WHERE email=? FOR UPDATE",[$email])->fetch();
            if (!$u || $u['status']==='disabled') return null;
            return $this->issue($u['id'],'reset');
        });
    }

    private function issue(string $id,string $purpose): string
    {
        $token=self::token();
        $this->run('DELETE FROM auth_tokens WHERE user_id=?',[$id]);
        $this->run('INSERT INTO auth_tokens(token_hash,user_id,purpose,expires_at) VALUES (?,?,?,UTC_TIMESTAMP(6)+INTERVAL 30 MINUTE)',[self::hash($token),$id,$purpose]);
        return $token;
    }

    public function finishPassword(string $token,string $newPassword,string $ip): void
    {
        $this->limit('finish',$ip,'',15);
        if (!self::validToken($token)) throw new DomainError(400,'Enlace inválido o vencido.');
        $hash=self::password($newPassword);
        $this->tx(function() use($token,$hash){
            // Lock user before token, same order as issuance.
            $digest=self::hash($token);
            $id=$this->run('SELECT user_id FROM auth_tokens WHERE token_hash=?',[$digest])->fetchColumn();
            if (!$id) throw new DomainError(400,'Enlace inválido o vencido.');
            $u=$this->run('SELECT status FROM users WHERE id=? FOR UPDATE',[$id])->fetchColumn();
            $t=$this->run('SELECT user_id FROM auth_tokens WHERE token_hash=? AND user_id=? AND expires_at>UTC_TIMESTAMP(6) FOR UPDATE',[$digest,$id])->fetchColumn();
            if (!$t || !in_array($u,['active','pending_reset'],true)) throw new DomainError(400,'Enlace inválido o vencido.');
            $this->run("UPDATE users SET password_hash=?,status='active' WHERE id=?",[$hash,$id]);
            $this->run('DELETE FROM auth_tokens WHERE user_id=?',[$id]);
            $this->run('DELETE FROM auth_sessions WHERE user_id=?',[$id]);
            $this->run('DELETE FROM auth_email_changes WHERE user_id=?',[$id]);
        });
    }

    public function changePassword(string $token,string $current,string $next,string $ip): void
    {
        $u=$this->user($token);$this->limit('change',$ip,$u['email']);
        if (strlen($current)>72 || str_contains($current,"\0")) throw new DomainError(401,'Contraseña incorrecta.');
        $hash=self::password($next);
        $this->tx(function() use($u,$current,$hash,$token){
            $row=$this->run("SELECT password_hash FROM users WHERE id=? AND status='active' FOR UPDATE",[$u['id']])->fetch();
            $active=$this->run('SELECT token_hash FROM auth_sessions WHERE token_hash=? AND user_id=? AND expires_at>UTC_TIMESTAMP(6) AND last_seen_at>UTC_TIMESTAMP(6)-INTERVAL 30 MINUTE FOR UPDATE',[self::hash($token),$u['id']])->fetchColumn();
            if (!$active || !$row || !password_verify($current,$row['password_hash']??self::DUMMY)) throw new DomainError(401,'Contraseña incorrecta o sesión vencida.');
            $this->run('UPDATE users SET password_hash=? WHERE id=?',[$hash,$u['id']]);
            $this->run('DELETE FROM auth_sessions WHERE user_id=?',[$u['id']]);
            $this->run('DELETE FROM auth_tokens WHERE user_id=?',[$u['id']]);
            $this->run('DELETE FROM auth_email_changes WHERE user_id=?',[$u['id']]);
        });
    }

    public function requestEmailChange(string $token,string $current,string $newEmail,string $ip): array
    {
        $u=$this->user($token); $newEmail=self::email($newEmail);
        $this->limit('email-change',$ip,$u['email'],15,5);
        if(strlen($current)>72 || str_contains($current,"\0")) throw new DomainError(401,'Contraseña incorrecta.');
        return $this->tx(function() use($u,$token,$current,$newEmail){
            $row=$this->run("SELECT email,password_hash FROM users WHERE id=? AND status='active' FOR UPDATE",[$u['id']])->fetch();
            $active=$this->run('SELECT token_hash FROM auth_sessions WHERE token_hash=? AND user_id=? AND expires_at>UTC_TIMESTAMP(6) AND last_seen_at>UTC_TIMESTAMP(6)-INTERVAL 30 MINUTE FOR UPDATE',[self::hash($token),$u['id']])->fetchColumn();
            if(!$active||!$row||!password_verify($current,$row['password_hash']??self::DUMMY)) throw new DomainError(401,'Contraseña incorrecta o sesión vencida.');
            if(strtolower($row['email'])===$newEmail) throw new DomainError(400,'El correo debe ser diferente.');
            if($this->run('SELECT id FROM users WHERE email=?',[$newEmail])->fetchColumn()) throw new DomainError(409,'No se puede utilizar ese correo.');
            $oldToken=self::token();$newToken=self::token();
            $this->run('DELETE FROM auth_email_changes WHERE user_id=?',[$u['id']]);
            $this->run('INSERT INTO auth_email_changes(user_id,old_email,new_email,old_hash,new_hash,expires_at) VALUES (?,?,?,?,?,UTC_TIMESTAMP(6)+INTERVAL 30 MINUTE)',[$u['id'],$row['email'],$newEmail,self::hash($oldToken),self::hash($newToken)]);
            return ['old_email'=>$row['email'],'new_email'=>$newEmail,'old_token'=>$oldToken,'new_token'=>$newToken];
        });
    }

    public function cancelEmailChange(string $userId,string $oldToken): void
    {
        $this->run('DELETE FROM auth_email_changes WHERE user_id=? AND old_hash=?',[$userId,self::hash($oldToken)]);
    }

    public function confirmEmailChange(string $token,string $ip): bool
    {
        $this->limit('email-confirm',$ip,'',30);
        if(!self::validToken($token)) throw new DomainError(400,'Enlace inválido o vencido.');
        $hash=self::hash($token);
        try {
            return $this->tx(function() use($hash){
                $id=$this->run('SELECT user_id FROM auth_email_changes WHERE old_hash=? OR new_hash=?',[$hash,$hash])->fetchColumn();
                if(!$id) throw new DomainError(400,'Enlace inválido o vencido.');
                $u=$this->run("SELECT email FROM users WHERE id=? AND status='active' FOR UPDATE",[$id])->fetchColumn();
                $r=$this->run('SELECT * FROM auth_email_changes WHERE user_id=? AND expires_at>UTC_TIMESTAMP(6) FOR UPDATE',[$id])->fetch();
                if(!$u||!$r||$u!==$r['old_email']) throw new DomainError(400,'Enlace inválido o vencido.');
                if(hash_equals($r['old_hash'],$hash)&&!(int)$r['old_confirmed']) {
                    $this->run('UPDATE auth_email_changes SET old_confirmed=TRUE WHERE user_id=?',[$id]);
                    $done=(bool)$r['new_confirmed'];
                } elseif(hash_equals($r['new_hash'],$hash)&&!(int)$r['new_confirmed']) {
                    $this->run('UPDATE auth_email_changes SET new_confirmed=TRUE WHERE user_id=?',[$id]);
                    $done=(bool)$r['old_confirmed'];
                } else throw new DomainError(400,'Enlace inválido, vencido o ya utilizado.');
                if(!$done)return false;
                $this->run('UPDATE users SET email=? WHERE id=?',[$r['new_email'],$id]);
                $this->run('DELETE FROM auth_sessions WHERE user_id=?',[$id]);
                $this->run('DELETE FROM auth_tokens WHERE user_id=?',[$id]);
                $this->run('DELETE FROM auth_email_changes WHERE user_id=?',[$id]);
                return true;
            });
        } catch(\PDOException $e) {
            if($e->getCode()==='23000') throw new DomainError(409,'No se puede utilizar ese correo.');
            throw $e;
        }
    }
}
