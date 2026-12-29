<?php
declare(strict_types=1);

use MiTaller\Database;
use MiTaller\Domain;
use MiTaller\DomainError;

require __DIR__ . '/../src/Database.php';
require __DIR__ . '/../src/Domain.php';

function check(bool $condition, string $message): void { if (!$condition) throw new RuntimeException($message); }
function fails(int $status, callable $fn): void {
    try { $fn(); } catch (DomainError $e) { check($e->status === $status, 'Unexpected HTTP status'); return; }
    throw new RuntimeException('Expected rejection');
}

// Dedicated disposable CI database only. Never run this against production.
$name = getenv('MITALLER_TEST_DB');
check($name === 'mitaller_test', 'Dedicated test database required');
$db = Database::connect(['db_host'=>'127.0.0.1','db_port'=>3306,'db_name'=>$name,'db_user'=>'root','db_password'=>getenv('MITALLER_TEST_PASSWORD')]);
$schema = file_get_contents(__DIR__ . '/../database/001_initial.sql');
foreach (explode(';', preg_replace('/^--.*$/m', '', $schema)) as $statement) {
    if (trim($statement) !== '') $db->exec($statement);
}
$owner=Domain::uuid(); $staff=Domain::uuid(); $other=Domain::uuid(); $w=Domain::uuid(); $w2=Domain::uuid(); $job=Domain::uuid(); $item=Domain::uuid();
$q=$db->prepare("INSERT INTO users(id,email,status) VALUES (?,?,'active')");
foreach ([$owner,$staff,$other] as $i=>$id) $q->execute([$id,"test$i@example.invalid"]);
$q=$db->prepare('INSERT INTO workshops(id,name,created_by) VALUES (?,?,?)');
$q->execute([$w,'Taller A',$owner]); $q->execute([$w2,'Taller B',$other]);
$q=$db->prepare('INSERT INTO workshop_members(workshop_id,user_id,role) VALUES (?,?,?)');
$q->execute([$w,$owner,'owner']); $q->execute([$w,$staff,'staff']); $q->execute([$w2,$other,'owner']);
$a=new Domain($db,$owner); $s=new Domain($db,$staff); $b=new Domain($db,$other);
$data=['status'=>'Borrador','payload'=>(object)['test'=>true],'local_id'=>'local1'];
check($a->saveJob($w,$job,0,$data)===1,'Create revision');
check($s->saveJob($w,$job,1,$data)===2,'Update revision');
fails(409,fn()=>$a->saveJob($w,$job,1,$data));
fails(403,fn()=>$b->listJobs($w)); fails(403,fn()=>$b->saveJob($w,$job,2,$data));
fails(403,fn()=>$s->deleteJob($w,$job,2));
check(count($a->listJobs($w))===1 && count($b->listJobs($w2))===0,'Tenant-filtered read');
$q=$db->prepare("INSERT INTO stock_items(id,workshop_id,name,category,unit) VALUES (?,?,'Repuesto','Otros','unidad')"); $q->execute([$item,$w]);
$movement=Domain::uuid();
check($s->recordStockMovement($w,$item,$movement,'10.125','Ingreso')===$movement,'Record stock');
$s->recordStockMovement($w,$item,$movement,'10.125','Ingreso');
fails(409,fn()=>$s->recordStockMovement($w,$item,$movement,'1','Ingreso'));
fails(409,fn()=>$s->recordStockMovement($w,$item,Domain::uuid(),'-20','Salida'));
fails(403,fn()=>$b->recordStockMovement($w,$item,Domain::uuid(),'1','Ingreso'));
check((string)$db->query('SELECT quantity FROM stock_items')->fetchColumn()==='10.125','Stock amount unchanged on rejection');
check((int)$db->query('SELECT COUNT(*) FROM stock_movements')->fetchColumn()===1,'One movement only');
$a->deleteJob($w,$job,2); check(count($a->listJobs($w))===0,'Owner delete');
$db->prepare("UPDATE users SET status='disabled' WHERE id=?")->execute([$staff]);
fails(403,fn()=>$s->listJobs($w));
echo "Integration checks passed\n";
