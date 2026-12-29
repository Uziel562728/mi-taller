<?php
declare(strict_types=1);

// Copy outside the web document root. Never commit the actual file.
return [
    'db_host' => 'localhost',
    'db_port' => 3306,
    'db_name' => 'unlugarp_mitaller',
    'db_user' => 'CHANGE_ME',
    'db_password' => 'CHANGE_ME',
    // Exact HTTPS origin, without trailing slash, and trusted application URL.
    'app_origin' => 'https://CHANGE_ME.invalid',
    'app_url' => 'https://CHANGE_ME.invalid/',
    'mail_from' => 'CHANGE_ME@example.invalid',
    'private_storage' => '/PRIVATE_PATH/mitaller-files',
];
