<?php
declare(strict_types=1);

namespace MiTaller;

use PDO;
use RuntimeException;
use Throwable;

final class LogoStore
{
    private readonly string $dir;
    public function __construct(private readonly PDO $db,private readonly string $actorId,string $dir,string $documentRoot)
    {
        $path=realpath($dir);$root=realpath($documentRoot);
        if($path===false||$root===false||!is_dir($path)||$path===$root||str_starts_with($path,rtrim($root,DIRECTORY_SEPARATOR).DIRECTORY_SEPARATOR)) throw new RuntimeException('Private storage required');
        $this->dir=$path;
    }
    private function query(string $sql,array $params): \PDOStatement
    {
        $q=$this->db->prepare($sql);$q->execute($params);return $q;
    }
    public function read(string $workshop,?string $expectedPath=null): array
    {
        Domain::validateUuid($workshop);
        $row=$this->query("SELECT f.sha256,f.bytes,f.content_type,f.object_path FROM workshops w JOIN storage_manifest f ON f.workshop_id=w.id AND f.bucket='workshop-logos' AND f.object_path=w.logo_path JOIN workshop_members m ON m.workshop_id=w.id JOIN users u ON u.id=m.user_id WHERE w.id=? AND m.user_id=? AND u.status='active'",[$workshop,$this->actorId])->fetch();
        if($expectedPath!==null&&($row['object_path']??null)!==$expectedPath) throw new DomainError(404,'Logo actualizado o no disponible');
        if(!$row||!preg_match('/^[a-f0-9]{64}$/D',$row['sha256']??'')||!in_array($row['content_type'],['image/png','image/jpeg','image/webp'],true)) throw new DomainError(404,'Logo no disponible');
        $path=$this->dir.DIRECTORY_SEPARATOR.$row['sha256'];
        if(is_link($path)||!is_file($path)||filesize($path)!==(int)$row['bytes']||hash_file('sha256',$path)!==$row['sha256']) throw new DomainError(404,'Logo no disponible');
        return ['path'=>$path,'type'=>$row['content_type'],'size'=>(int)$row['bytes']];
    }
    public function upload(string $workshop,string $encoded): string
    {
        Domain::validateUuid($workshop);
        if(strlen($encoded)>2796204) throw new DomainError(413,'Logo demasiado grande');
        $bytes=base64_decode($encoded,true);
        if($bytes===false||strlen($bytes)>2097152) throw new DomainError(400,'Imagen inválida');
        $type=(new \finfo(FILEINFO_MIME_TYPE))->buffer($bytes);
        $ext=['image/png'=>'png','image/jpeg'=>'jpg','image/webp'=>'webp'][$type]??null;
        $dimensions=@getimagesizefromstring($bytes);
        if(!$ext||!$dimensions||$dimensions['mime']!==$type||$dimensions[0]<1||$dimensions[1]<1||$dimensions[0]>4096||$dimensions[1]>4096) throw new DomainError(400,'Imagen inválida');
        $digest=hash('sha256',$bytes);$path=$this->dir.DIRECTORY_SEPARATOR.$digest;
        $object=$workshop.'/logo-'.Domain::uuid().'.'.$ext;
        $this->db->beginTransaction();
        try {
            $row=$this->query("SELECT w.id FROM workshops w JOIN workshop_members m ON m.workshop_id=w.id JOIN users u ON u.id=m.user_id WHERE w.id=? AND m.user_id=? AND m.role IN ('owner','admin') AND u.status='active' FOR UPDATE",[$workshop,$this->actorId])->fetchColumn();
            if(!$row) throw new DomainError(403,'Sin permisos para modificar el logo');
            // Content-addressed write; never overwrite another file. A failed DB
            // transaction can leave an unreferenced private file for offline cleanup.
            if(!file_exists($path)){
                $temp=tempnam($this->dir,'.upload-');
                if($temp===false) throw new RuntimeException('Storage write failed');
                try {
                    chmod($temp,0600);
                    if(file_put_contents($temp,$bytes,LOCK_EX)!==strlen($bytes)) throw new RuntimeException('Storage write failed');
                    if(!@link($temp,$path)&&!is_file($path)) throw new RuntimeException('Storage write failed');
                }finally{if(is_file($temp))unlink($temp);}
            }
            if(is_link($path)||!is_file($path)||hash_file('sha256',$path)!==$digest) throw new RuntimeException('Storage integrity failed');
            $this->query("INSERT INTO storage_manifest(bucket,object_path,workshop_id,content_type,bytes,sha256) VALUES ('workshop-logos',?,?,?,?,?)",[$object,$workshop,$type,strlen($bytes),$digest]);
            $this->query('UPDATE workshops SET logo_path=? WHERE id=?',[$object,$workshop]);
            $this->db->commit();
            return $object;
        }catch(Throwable $e){if($this->db->inTransaction())$this->db->rollBack();throw $e;}
    }
}
