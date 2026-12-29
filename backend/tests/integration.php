<?php
declare(strict_types=1);

use MiTaller\Database;
use MiTaller\Domain;
use MiTaller\DomainError;
use MiTaller\Auth;
use MiTaller\LogoStore;

require __DIR__ . '/../src/Database.php';
require __DIR__ . '/../src/Domain.php';
require __DIR__ . '/../src/Auth.php';
require __DIR__ . '/../src/LogoStore.php';

function check(bool $condition, string $message): void { if (!$condition) throw new RuntimeException($message); }
function fails(int $status, callable $fn): void {
    try { $fn(); } catch (DomainError $e) { check($e->status === $status, 'Unexpected HTTP status'); return; }
    throw new RuntimeException('Expected rejection');
}

// Dedicated disposable CI database only. Never run this against production.
$name = getenv('MITALLER_TEST_DB');
check($name === 'mitaller_test', 'Dedicated test database required');
$db = Database::connect(['db_host'=>'127.0.0.1','db_port'=>3306,'db_name'=>$name,'db_user'=>'root','db_password'=>getenv('MITALLER_TEST_PASSWORD')]);
foreach (['001_initial.sql','002_auth.sql','003_email_change.sql'] as $file) {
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
check((int)$a->getJob($w,$job)['revision']===2,'Read exact job revision');
fails(403,fn()=>$b->getJob($w,$job));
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
check((int)$auth->user($session['token'])['expires_at']>time(),'Server session expiry');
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
$session=$auth->login('test0@example.invalid',$pass,'192.0.2.40');
fails(401,fn()=>$auth->requestEmailChange($session['token'],'wrong','changed@example.invalid','192.0.2.40'));
fails(409,fn()=>$auth->requestEmailChange($session['token'],$pass,'test2@example.invalid','192.0.2.40'));
$change=$auth->requestEmailChange($session['token'],$pass,'changed@example.invalid','192.0.2.40');
check($change['old_token']!==$change['new_token'],'Distinct confirmation tokens');
check($auth->user($session['token'])['new_email']==='changed@example.invalid','Pending email visible');
check($db->query('SELECT old_hash FROM auth_email_changes')->fetchColumn()===hash('sha256',$change['old_token']),'Only hashed tokens stored');
check(!$auth->confirmEmailChange($change['new_token'],'192.0.2.40'),'First confirmation is not final');
check($auth->user($session['token'])['email']==='test0@example.invalid','Old email stays active');
fails(400,fn()=>$auth->confirmEmailChange($change['new_token'],'192.0.2.40'));
check($auth->confirmEmailChange($change['old_token'],'192.0.2.40'),'Both confirmations complete change');
fails(400,fn()=>$auth->confirmEmailChange($change['old_token'],'192.0.2.40'));
fails(401,fn()=>$auth->user($session['token']));
$session=$auth->login('changed@example.invalid',$pass,'192.0.2.40');
$change=$auth->requestEmailChange($session['token'],$pass,'test0@example.invalid','192.0.2.40');
check(!$auth->confirmEmailChange($change['old_token'],'192.0.2.40'),'Old email can confirm first');
check($auth->confirmEmailChange($change['new_token'],'192.0.2.40'),'Both confirmation orders work');
$session=$auth->login('test0@example.invalid',$pass,'192.0.2.40');
$change=$auth->requestEmailChange($session['token'],$pass,'unused@example.invalid','192.0.2.40');
$auth->changePassword($session['token'],$pass,$next,'192.0.2.40');
fails(400,fn()=>$auth->confirmEmailChange($change['old_token'],'192.0.2.40'));
$session=$auth->login('test0@example.invalid',$next,'192.0.2.40');
$auth->changePassword($session['token'],$next,$pass,'192.0.2.41');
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
fails(409,fn()=>$a->changeMember($w,$owner,'staff'));
$a->changeMember($w,$other,'admin');
fails(403,fn()=>$b->changeMember($w,$owner,'staff'));
fails(403,fn()=>$b->changeMember($w,$other,'owner'));
$invite=$a->invite($w,'invite@example.invalid','staff','Persona invitada','123456');
check($auth->profile($invite['user_id'])['display_name']==='Persona invitada','Invitation profile saved');
check(count($a->members($w))===4,'Invited membership created');
$auth->finishPassword($invite['token'],$pass,'192.0.2.4');
$invited=$auth->login('invite@example.invalid',$pass,'192.0.2.4');
check($auth->workshops($invited['user']['id'])[0]['role']==='staff','Invitation activation');
$a->changeMember($w,$other,null);
fails(403,fn()=>$b->members($w));
$newWorkshop=$a->createWorkshop('Otro taller',['legal_name'=>'Razón social','phone'=>'123456']);
check($newWorkshop['legal_name']==='Razón social'&&$newWorkshop['phone']==='123456','Workshop details saved atomically');
check($newWorkshop['created_by']===$owner,'New workshop owner');
$storage=sys_get_temp_dir().'/mitaller-test-'.bin2hex(random_bytes(8));
mkdir($storage,0700);
try {
    $logo=new LogoStore($db,$owner,$storage,__DIR__);
    $foreign=new LogoStore($db,$other,$storage,__DIR__);
    $image='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR5sAAAAASUVORK5CYII=';
    fails(400,fn()=>$logo->upload($w,base64_encode('<?php echo 1;')));
    fails(403,fn()=>$foreign->upload($w,$image));
    $path=$logo->upload($w,$image);
    check(str_starts_with($path,$w.'/logo-') && $logo->read($w)['type']==='image/png','Private logo stored');
    check($logo->read($w,$path)['type']==='image/png','Expected logo path');
    fails(404,fn()=>$logo->read($w,$w.'/old-logo.png'));
    fails(404,fn()=>$foreign->read($w));
} finally {
    foreach(glob($storage.'/*') as $file) if(is_file($file)) unlink($file);
    rmdir($storage);
}
echo "Integration checks passed\n";
