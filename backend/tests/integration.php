<?php
declare(strict_types=1);

use MiTaller\Database;
use MiTaller\Domain;
use MiTaller\DomainError;
use MiTaller\Auth;

require __DIR__ . '/../src/Database.php';
require __DIR__ . '/../src/Domain.php';
require __DIR__ . '/../src/Auth.php';

function check(bool $condition, string $message): void { if (!$condition) throw new RuntimeException($message); }
function fails(int $status, callable $fn): void {
    try { $fn(); } catch (DomainError $e) { check($e->status === $status, 'Unexpected HTTP status'); return; }
    throw new RuntimeException('Expected rejection');
}

// Dedicated disposable CI database only. Never run this against production.
$name = getenv('MITALLER_TEST_DB');
check($name === 'mitaller_test', 'Dedicated test database required');
$db = Database::connect(['db_host'=>'127.0.0.1','db_port'=>3306,'db_name'=>$name,'db_user'=>'root','db_password'=>getenv('MITALLER_TEST_PASSWORD')]);
foreach (['001_initial.sql','002_auth.sql'] as $file) {
    $schema = file_get_contents(__DIR__ . '/../database/'.$file);
    foreach (explode(';', preg_replace('/^--.*$/m', '', $schema)) as $statement) {
        if (trim($statement) !== '') $db->exec($statement);
    }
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
$auth=new Auth($db);
$pass='TestOnly-1234'; $next='OtherTest-5678';
$db->prepare('UPDATE users SET password_hash=? WHERE id=?')->execute([Auth::password($pass),$owner]);
fails(401,fn()=>$auth->login('test0@example.invalid','wrong','192.0.2.1'));
$session=$auth->login('test0@example.invalid',$pass,'192.0.2.1');
check($auth->user($session['token'])['id']===$owner,'Verified session identity');
check(count($auth->workshops($owner))===1 && $auth->workshops($owner)[0]['role']==='owner','Membership lookup');
check($db->query('SELECT token_hash FROM auth_sessions')->fetchColumn()!==$session['token'],'No raw session tokens');
$auth->logout($session['token']);fails(401,fn()=>$auth->user($session['token']));
$session=$auth->login('test0@example.invalid',$pass,'192.0.2.1');
$reset=$auth->resetRequest('test0@example.invalid','192.0.2.1');
check($reset!==null && $auth->resetRequest('missing@example.invalid','192.0.2.1')===null,'Account recovery');
$auth->finishPassword($reset,$next,'192.0.2.1');
fails(400,fn()=>$auth->finishPassword($reset,$pass,'192.0.2.1'));
fails(401,fn()=>$auth->user($session['token']));
fails(401,fn()=>$auth->login('test0@example.invalid',$pass,'192.0.2.1'));
$session=$auth->login('test0@example.invalid',$next,'192.0.2.1');
$auth->changePassword($session['token'],$next,$pass,'192.0.2.1');
fails(401,fn()=>$auth->user($session['token']));
$pending=$auth->register('new@example.invalid','New User',null,'192.0.2.2');
check($pending!==null,'Registration awaiting email');
fails(401,fn()=>$auth->login('new@example.invalid',$pass,'192.0.2.2'));
$auth->finishPassword($pending,$pass,'192.0.2.2');
$new=$auth->login('new@example.invalid',$pass,'192.0.2.2');
check($auth->workshops($new['user']['id'])===[],'Public registration cannot create privileges');
$db->prepare('UPDATE auth_sessions SET last_seen_at=UTC_TIMESTAMP(6)-INTERVAL 31 MINUTE WHERE user_id=?')->execute([$new['user']['id']]);
fails(401,fn()=>$auth->user($new['token']));
for($i=0;$i<3;$i++) $auth->limit('test','192.0.2.3','',3);
fails(429,fn()=>$auth->limit('test','192.0.2.3','',3));
$newItem=Domain::uuid();
$stockData=['name'=>'Filtro','category'=>'Repuestos','unit'=>'un.','initial_quantity'=>'3.125','sale_price'=>'50.25'];
$compat=[(object)['vehicle_make'=>'Ford','year_from'=>2010,'year_to'=>2020]];
$created=$a->saveStock($w,$newItem,$stockData,$compat,true);
check((string)$created['quantity']==='3.125' && count($created['compatibilities'])===1,'Atomic stock creation');
unset($stockData['sale_price']);
$stockData['quantity']='999';
$edited=$a->saveStock($w,$newItem,$stockData,[],false);
check((string)$edited['quantity']==='3.125' && (string)$edited['sale_price']==='50.25','Quantity protected, sale price preserved');
check(count($a->listMovements($w,$newItem))===1,'Initial quantity audit');
fails(403,fn()=>$b->saveStock($w,$newItem,$stockData,[],false));
$a->archiveStock($w,$newItem,true);
fails(404,fn()=>$a->recordStockMovement($w,$newItem,Domain::uuid(),'1','Ingreso'));
check(count($a->listStock($w))===2 && count($b->listStock($w2))===0,'Scoped stock listing');
check($a->updateWorkshop($w,['name'=>'Taller actualizado'])['name']==='Taller actualizado','Workshop update');
fails(403,fn()=>$b->workshop($w));
check($auth->updateProfile($owner,'Nombre Prueba','123456')['display_name']==='Nombre Prueba','Profile update');
echo "Integration checks passed\n";
