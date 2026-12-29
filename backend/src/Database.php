<?php
declare(strict_types=1);

namespace MiTaller;

use PDO;
use RuntimeException;

final class Database
{
    public static function connect(array $config): PDO
    {
        foreach (['db_host', 'db_name', 'db_user', 'db_password'] as $key) {
            if (!is_string($config[$key] ?? null) || $config[$key] === '' || $config[$key] === 'CHANGE_ME') {
                throw new RuntimeException('Database configuration incomplete');
            }
        }
        $port = filter_var($config['db_port'] ?? 3306, FILTER_VALIDATE_INT, ['options' => ['min_range' => 1, 'max_range' => 65535]]);
        if ($port === false || !preg_match('/^[A-Za-z0-9_.-]+$/D', $config['db_host']) || !preg_match('/^[A-Za-z0-9_]+$/D', $config['db_name'])) {
            throw new RuntimeException('Invalid database address');
        }
        $pdo = new PDO(
            sprintf('mysql:host=%s;port=%d;dbname=%s;charset=utf8mb4', $config['db_host'], $port, $config['db_name']),
            $config['db_user'],
            $config['db_password'],
            [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION, PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC, PDO::ATTR_EMULATE_PREPARES => false, PDO::ATTR_TIMEOUT => 5]
        );
        $pdo->exec("SET time_zone = '+00:00'");
        $pdo->exec("SET SESSION sql_mode = 'STRICT_ALL_TABLES,NO_ENGINE_SUBSTITUTION'");
        return $pdo;
    }

    public static function privateConfig(): array
    {
        $file = getenv('MITALLER_CONFIG_FILE');
        $root = realpath($_SERVER['DOCUMENT_ROOT'] ?? '');
        if ((!is_string($file) || $file === '') && $root !== false) {
            $file = dirname($root).'/mitaller-private/config.php';
        }
        $path = is_string($file) && $file !== '' ? realpath($file) : false;
        if ($path === false || $root === false || $path === $root || str_starts_with($path, rtrim($root, DIRECTORY_SEPARATOR) . DIRECTORY_SEPARATOR)) {
            throw new RuntimeException('Private configuration required outside document root');
        }
        $config = require $path;
        if (!is_array($config)) {
            throw new RuntimeException('Invalid configuration');
        }
        return $config;
    }

    public static function fromPrivateConfig(): PDO
    {
        return self::connect(self::privateConfig());
    }
}
