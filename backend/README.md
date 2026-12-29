# Fase 5 — base PHP 8.3 / MySQL

Implementación inicial y aislada de la aplicación productiva. No cambia el frontend ni Supabase. No es todavía una aplicación lista para producción.

## Esquema y seguridad

`database/001_initial.sql` reproduce las siete tablas de negocio inspeccionadas en Supabase (27–29/12/2026), conserva UUID, relaciones, nulabilidad, revisiones, estados y precisión decimal. Agrega `users` y `storage_manifest` para la siguiente etapa. Los valores por defecto de texto/JSON deben suministrarse desde PHP/importador; no se copian contraseñas ni sesiones. Los usuarios importados quedarán `pending_reset` hasta activar una nueva credencial. Se requiere MySQL con InnoDB, JSON y CHECK aplicados (MySQL >= 8.0.16; si es MariaDB, validar compatibilidad antes de importar). El límite de `local_id` es 255 caracteres (los existentes medían hasta 7); comprobar la exportación antes de cargarla.

`src/Domain.php` contiene servicios internos con autorización por taller, revisión optimista de presupuestos, borrado restringido a administradores/propietarios y movimientos de stock transaccionales e idempotentes. Aún no están publicados como endpoints: la identidad deberá provenir de sesiones verificadas en fase 6. Todavía faltan CRUD restantes, administración de roles, archivos, correo, adaptación del frontend y sincronización offline.

## Prueba sin SSH

1. Confirmar directorio web y un directorio privado fuera de **todos** los document roots, accesible exclusivamente al PHP de MiTaller. Solicitar al cliente preparación de ese directorio si el FTP está limitado al subdominio; no subir el archivo real de credenciales al directorio público. No guardar secretos en el repositorio.
2. Copiar `config.example.php` a ese directorio privado y configurar `MITALLER_CONFIG_FILE` con su ruta absoluta mediante el proveedor. El código rechaza una ruta dentro del document root. Verificar los permisos del archivo y no exponerlo por otros subdominios.
3. Usar entorno de prueba separado, subiendo únicamente `public/` como document root de API y `src/` fuera de la raíz pública, en la estructura `backend/src` y `backend/public`. No subir el ZIP de respaldo, SQL, README, pruebas ni ejemplo de configuración a la web pública. `.htaccess` aporta protección adicional, no sustituye aislamiento físico. No sobrescribir archivos existentes.
4. Probar `GET /index.php?route=health` en el directorio de API de prueba. Devuelve exclusivamente `{"ok":true}` o `503` sin detalles de conexión. No realiza escrituras. Retirar o restringir este endpoint después de verificarlo.
5. Importar `database/001_initial.sql` exclusivamente en una base vacía de prueba mediante herramientas autorizadas del hosting; no usar la base compartida ni un instalador SQL público. El cliente puede ejecutar la importación o habilitar una base de pruebas. El script no contiene DROP, reemplazos ni datos reales; no es idempotente y no debe repetirse sobre una base parcialmente inicializada.

## Verificación

`tests/integration.php` requiere base desechable `mitaller_test` vacía y variables `MITALLER_TEST_DB` / `MITALLER_TEST_PASSWORD`. No ejecutarlo en producción. Verifica aislamiento, roles, revisiones, stock y repetición de movimientos. Pendientes de ejecución real en PHP 8.3/MySQL y cPanel. No desplegar todavía.
