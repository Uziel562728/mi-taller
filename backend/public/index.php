<?php
declare(strict_types=1);

use MiTaller\{Auth,Database,Domain,DomainError};
use MiTaller\LogoStore;
ini_set('display_errors', '0');
header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');
$root=realpath($_SERVER['DOCUMENT_ROOT']??'');
$private=getenv('MITALLER_BACKEND_DIR') ?: ($root!==false?dirname($root).'/mitaller-private':'');
$source=realpath($private.'/src');
if($source===false) $source=realpath(dirname(__DIR__).'/src');
if($root===false||$source===false||$source===$root||str_starts_with($source,rtrim($root,DIRECTORY_SEPARATOR).DIRECTORY_SEPARATOR)){
    http_response_code(503);echo '{"error":"Servicio no disponible."}';exit;
}
require_once $source . '/Database.php';
require_once $source . '/Domain.php';
require_once $source . '/Auth.php';
require_once $source . '/LogoStore.php';
header('Referrer-Policy: no-referrer');

function respond(array $value,int $status=200): never {
    http_response_code($status); echo json_encode($value,JSON_THROW_ON_ERROR|JSON_UNESCAPED_UNICODE); exit;
}
function body(): array {
    if (!preg_match('~^application/json(?:\s*;|$)~i',$_SERVER['CONTENT_TYPE']??'')) throw new DomainError(415,'Se requiere JSON.');
    $raw=file_get_contents('php://input',false,null,0,9*1024*1024);
    if ($raw===false || strlen($raw)>=9*1024*1024) throw new DomainError(413,'Solicitud demasiado grande.');
    try {$data=json_decode($raw,false,512,JSON_THROW_ON_ERROR);} catch (JsonException) {throw new DomainError(400,'JSON inválido.');}
    if (!is_object($data)) throw new DomainError(400,'JSON inválido.');
    return (array)$data;
}
function field(array $data,string $name): string {
    if (!is_string($data[$name]??null)) throw new DomainError(400,'Campo inválido: '.$name);
    return $data[$name];
}
function revision(array $data): int {
    if (!is_int($data['revision']??null)) throw new DomainError(400,'Revisión inválida.');
    return $data['revision'];
}
function cookie(string $token): void {
    setcookie(Auth::COOKIE,$token,['expires'=>$token===''?time()-3600:time()+Auth::TTL,'path'=>'/','secure'=>true,'httponly'=>true,'samesite'=>'Strict']);
}
function mailLink(array $config,string $email,string $token,bool $emailChange=false): bool {
    $url=$config['app_url']??''; $from=$config['mail_from']??'';
    if (!is_string($url)||!is_string($from)||!filter_var($from,FILTER_VALIDATE_EMAIL)||
        !filter_var($url,FILTER_VALIDATE_URL)||!str_starts_with($url,($config['app_origin']??'').'/')||
        str_contains($url,'#')||str_contains($url,'?')||!str_starts_with($url,'https://')) throw new RuntimeException('Mail configuration incomplete');
    $sent=mail($email,$emailChange?'MiTaller - Confirmar cambio de correo':'MiTaller - Configurar contraseña',
        ($emailChange?"Confirmá el cambio de correo de tu cuenta. Se requieren ambas confirmaciones.":"Usá este enlace para configurar o recuperar tu contraseña.")." Vence en 30 minutos.\n\n".$url.($emailChange?'#confirm-email&email_token=':'#update-password&reset_token=').$token."\n\nSi no lo solicitaste, ignorá este correo.",
        ['From'=>$from,'MIME-Version'=>'1.0','Content-Type'=>'text/plain; charset=UTF-8']);
    if (!$sent) error_log('MiTaller: password mail delivery failed');
    return $sent;
}
$route=$_GET['route']??''; $method=$_SERVER['REQUEST_METHOD']??'';
if (!is_string($route)) respond(['error'=>'Ruta inválida'],400);
$routes=['health'=>'GET','auth/session'=>'GET','auth/login'=>'POST','auth/logout'=>'POST','auth/register'=>'POST','auth/reset'=>'POST','auth/finish'=>'POST','auth/password'=>'POST','profile/update'=>'POST','workshop/create'=>'POST','workshop/read'=>'POST','workshop/update'=>'POST','logo/read'=>'GET','logo/upload'=>'POST','admin/members'=>'POST','admin/role'=>'POST','admin/remove'=>'POST','admin/invite'=>'POST','jobs/list'=>'POST','jobs/get'=>'POST','jobs/save'=>'POST','jobs/delete'=>'POST','stock/movement'=>'POST','stock/list'=>'POST','stock/save'=>'POST','stock/archive'=>'POST','stock/movements'=>'POST'];
$routes['auth/email/request']='POST';
$routes['auth/email/confirm']='POST';
if (!isset($routes[$route])) respond(['error'=>'Ruta inexistente'],404);
if ($method!==$routes[$route]) {header('Allow: '.$routes[$route]);respond(['error'=>'Método no permitido'],405);}
try {
    if ($route==='health') {
        $db=Database::fromPrivateConfig();
        $ok=(int)$db->query('SELECT 1')->fetchColumn()===1;
        respond(['ok'=>$ok],$ok?200:503);
    }
    $config=Database::privateConfig(); $origin=$config['app_origin']??'';
    if (!is_string($origin)||!preg_match('~^https://[a-z0-9.-]+(?::[0-9]+)?$~iD',$origin)||
        !in_array(strtolower((string)($_SERVER['HTTPS']??'')),['on','1'],true)) throw new DomainError(403,'Se requiere HTTPS.');
    if ($method==='POST'&&($_SERVER['HTTP_ORIGIN']??'')!==$origin) throw new DomainError(403,'Origen no autorizado.');
    $data=$method==='POST'?body():[];
    $db=Database::connect($config); $auth=new Auth($db);
    $ip=$_SERVER['REMOTE_ADDR']??'unknown';
    $token=$_COOKIE[Auth::COOKIE]??''; if (!is_string($token)) $token='';
    if ($route==='auth/login') {
        $result=$auth->login(field($data,'email'),field($data,'password'),$ip);
        $auth->logout($token);cookie($result['token']);respond(['ok'=>true,'user'=>$result['user']]);
    }
    if ($route==='auth/register'||$route==='auth/reset') {
        $email=Auth::email(field($data,'email'));
        $link=$route==='auth/register'?$auth->register($email,field($data,'display_name'),isset($data['phone'])?field($data,'phone'):null,$ip):$auth->resetRequest($email,$ip);
        if ($link!==null) {try {mailLink($config,$email,$link);} catch (Throwable $e) {error_log('MiTaller: mail unavailable');}}
        respond(['ok'=>true,'message'=>'Si corresponde, recibirás un correo para continuar.']);
    }
    if ($route==='auth/finish') {
        $auth->finishPassword(field($data,'token'),field($data,'password'),$ip);
        $auth->logout($token);cookie('');respond(['ok'=>true]);
    }
    if ($route==='auth/email/confirm') {
        respond(['ok'=>true,'completed'=>$auth->confirmEmailChange(field($data,'token'),$ip)]);
    }
    if ($route==='auth/logout') {
        if(isset($data['expected_user_id'])&&$auth->user($token)['id']!==field($data,'expected_user_id')) throw new DomainError(403,'La cuenta activa cambió.');
        $auth->logout($token);cookie('');respond(['ok'=>true]);
    }
    $user=$auth->user($token);
    if(isset($data['expected_user_id'])&&field($data,'expected_user_id')!==$user['id']) throw new DomainError(403,'La cuenta activa cambió.');
    if ($route==='auth/session') {
        if(isset($_GET['expected_user_id'])&&field($_GET,'expected_user_id')!==$user['id']) throw new DomainError(403,'La cuenta activa cambió.');
        $expires=(int)$user['expires_at'];unset($user['expires_at']);
        respond(['ok'=>true,'user'=>$user,'expires_at'=>$expires,'profile'=>$auth->profile($user['id']),'workshops'=>$auth->workshops($user['id'])]);
    }
    if ($route==='auth/password') {
        $auth->changePassword($token,field($data,'current_password'),field($data,'password'),$ip);
        cookie('');respond(['ok'=>true]);
    }
    if ($route==='auth/email/request') {
        $change=$auth->requestEmailChange($token,field($data,'current_password'),field($data,'new_email'),$ip);
        try {
            $sent=mailLink($config,$change['old_email'],$change['old_token'],true)
                &&mailLink($config,$change['new_email'],$change['new_token'],true);
        } catch (Throwable $e) {$sent=false;error_log('MiTaller: email change mail unavailable');}
        if(!$sent){
            $auth->cancelEmailChange($user['id'],$change['old_token']);
            throw new DomainError(503,'No se pudieron enviar ambos correos. Intentá nuevamente.');
        }
        respond(['ok'=>true,'current_email'=>$change['old_email'],'pending_email'=>$change['new_email']]);
    }
    if ($route==='profile/update') respond(['ok'=>true,'profile'=>$auth->updateProfile($user['id'],field($data,'display_name'),isset($data['phone'])?field($data,'phone'):null)]);
    $domain=new Domain($db,$user['id']);
    if($route==='logo/read'||$route==='logo/upload'){
        $store=new LogoStore($db,$user['id'],$config['private_storage']??'',$_SERVER['DOCUMENT_ROOT']??'');
        if($route==='logo/read'){
            if(isset($_GET['expected_user_id'])&&field($_GET,'expected_user_id')!==$user['id']) throw new DomainError(403,'La cuenta activa cambió.');
            $file=$store->read(field($_GET,'workshop_id'),isset($_GET['object_path'])?field($_GET,'object_path'):null);
            header('Content-Type: '.$file['type']);header('Content-Length: '.$file['size']);header('Content-Disposition: inline');header("Content-Security-Policy: default-src 'none'; sandbox");
            readfile($file['path']);exit;
        }
        respond(['ok'=>true,'logo_path'=>$store->upload(field($data,'workshop_id'),field($data,'base64'))]);
    }
    if($route==='workshop/create') respond(['ok'=>true,'workshop'=>$domain->createWorkshop(field($data,'name'),$data)]);
    $workshop=field($data,'workshop_id');
    switch ($route) {
        case 'admin/members':
            respond(['ok'=>true,'members'=>$domain->members($workshop)]);
        case 'admin/role':
            $domain->changeMember($workshop,field($data,'user_id'),field($data,'role'));respond(['ok'=>true]);
        case 'admin/remove':
            $domain->changeMember($workshop,field($data,'user_id'),null);respond(['ok'=>true]);
        case 'admin/invite':
            $email=Auth::email(field($data,'email'));
            $auth->limit('invite',$ip,$email,20,3);
            $invite=$domain->invite($workshop,$email,field($data,'role'),isset($data['display_name'])?field($data,'display_name'):null,isset($data['phone'])?field($data,'phone'):null);
            $sent=false;
            try {$sent=mailLink($config,$email,$invite['token']);} catch(Throwable $e){error_log('MiTaller: invitation mail unavailable');}
            respond(['ok'=>true,'user_id'=>$invite['user_id'],'mail_accepted'=>$sent,'message'=>$sent?'Invitación procesada.':'Cuenta creada; el correo no pudo enviarse. Usá recuperación de contraseña.']);
        case 'workshop/read':
            respond(['ok'=>true,'workshop'=>$domain->workshop($workshop)]);
        case 'workshop/update':
            respond(['ok'=>true,'workshop'=>$domain->updateWorkshop($workshop,$data)]);
        case 'stock/list':
            respond(['ok'=>true,'items'=>$domain->listStock($workshop,is_int($data['limit']??null)?$data['limit']:100,is_int($data['offset']??null)?$data['offset']:0)]);
        case 'stock/save':
            if(!is_array($data['compatibilities']??null)||!is_bool($data['create']??null)) throw new DomainError(400,'Datos inválidos');
            respond(['ok'=>true,'item'=>$domain->saveStock($workshop,field($data,'id'),$data,$data['compatibilities'],$data['create'])]);
        case 'stock/archive':
            if(!is_bool($data['archive']??null)) throw new DomainError(400,'Estado inválido');
            $domain->archiveStock($workshop,field($data,'id'),$data['archive']);respond(['ok'=>true]);
        case 'stock/movements':
            respond(['ok'=>true,'movements'=>$domain->listMovements($workshop,isset($data['stock_item_id'])?field($data,'stock_item_id'):null,is_int($data['limit']??null)?$data['limit']:60)]);
        case 'jobs/list':
            respond(['ok'=>true,'jobs'=>$domain->listJobs($workshop,is_int($data['limit']??null)?$data['limit']:50,is_int($data['offset']??null)?$data['offset']:0)]);
        case 'jobs/get':
            respond(['ok'=>true,'job'=>$domain->getJob($workshop,field($data,'id'))]);
        case 'jobs/save':
            respond(['ok'=>true,'revision'=>$domain->saveJob($workshop,field($data,'id'),revision($data),$data)]);
        case 'jobs/delete':
            $domain->deleteJob($workshop,field($data,'id'),revision($data));respond(['ok'=>true]);
        case 'stock/movement':
            respond(['ok'=>true,'id'=>$domain->recordStockMovement($workshop,field($data,'stock_item_id'),field($data,'id'),field($data,'quantity_change'),field($data,'reason'))]);
    }
} catch (DomainError $e) {respond(['error'=>$e->getMessage()],$e->status);}
catch (Throwable $e) {
    error_log('MiTaller API: '.get_class($e));
    if ($route==='health') respond(['ok'=>false],503);
    respond(['error'=>'Servicio temporalmente no disponible.'],503);
}
