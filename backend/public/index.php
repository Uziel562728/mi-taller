<?php
declare(strict_types=1);

// Phase 5: only the connectivity endpoint is exposed. Domain operations stay
// internal until authenticated sessions and CSRF controls are implemented.
ini_set('display_errors', '0');
header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');
require_once dirname(__DIR__) . '/src/Database.php';

if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'GET') {
    header('Allow: GET'); http_response_code(405); echo '{"error":"method_not_allowed"}'; exit;
}
if (($_GET['route'] ?? '') !== 'health') {
    http_response_code(404); echo '{"error":"not_found"}'; exit;
}
try {
    $db = \MiTaller\Database::fromPrivateConfig();
    $ok = (int)$db->query('SELECT 1')->fetchColumn() === 1;
    http_response_code($ok ? 200 : 503);
    echo json_encode(['ok' => $ok]);
} catch (Throwable $e) {
    // Do not reveal connection strings, file paths, or exception details.
    error_log('MiTaller health: ' . get_class($e));
    http_response_code(503); echo '{"ok":false}';
}
