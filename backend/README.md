# Fases 5–6 — base PHP 8.3 / MySQL y autenticación

Implementación inicial y aislada de la aplicación productiva. No cambia el frontend ni Supabase. No es todavía una aplicación lista para producción.

## Esquema y seguridad

`database/001_initial.sql` reproduce las siete tablas de negocio inspeccionadas en Supabase (27–29/12/2026), conserva UUID, relaciones, nulabilidad, revisiones, estados y precisión decimal. Agrega `users` y `storage_manifest` para la siguiente etapa. Los valores por defecto de texto/JSON deben suministrarse desde PHP/importador; no se copian contraseñas ni sesiones. Los usuarios importados quedarán `pending_reset` hasta activar una nueva credencial. Se requiere MySQL con InnoDB, JSON y CHECK aplicados (MySQL >= 8.0.16; si es MariaDB, validar compatibilidad antes de importar). El límite de `local_id` es 255 caracteres (los existentes medían hasta 7); comprobar la exportación antes de cargarla.

`src/Domain.php` contiene servicios con autorización por taller, revisión optimista de presupuestos, borrado restringido a administradores/propietarios y movimientos de stock transaccionales e idempotentes. La API ahora obtiene la identidad exclusivamente de sesiones verificadas. También incluye consulta y edición de datos del taller (edición restringida a owner/admin), perfil personal, alta/edición/archivo de stock, compatibilidades y consulta de movimientos. La cantidad inicial y el movimiento correspondiente se guardan juntos; la edición no puede modificar cantidades directamente. La administración permite crear talleres propios, listar y modificar integrantes, invitarlos por correo y protege al último propietario. Todavía faltan adaptación completa del frontend y sincronización offline.

## Autenticación

Aplicar `002_auth.sql` después de `001_initial.sql`. Las contraseñas usan bcrypt, las sesiones y enlaces aleatorios de 256 bits se guardan solamente como hashes SHA-256. La cookie de sesión exige HTTPS, HttpOnly y SameSite=Strict; las operaciones POST requieren el Origin exacto de la aplicación y JSON. No se habilita CORS. Sesiones de hasta 12 horas y 30 minutos de inactividad; cambiar o recuperar contraseña revoca todas las sesiones de la cuenta. Registro público sin permisos ni taller, activación mediante correo; las cuentas migradas usan recuperación de contraseña. No hay roles autoasignados.

Rutas: `auth/login`, `auth/logout`, `auth/register`, `auth/reset`, `auth/finish`, `auth/password` (POST JSON) y `auth/session` (GET). Se invocan mediante `index.php?route=...`. El token de recuperación se transmite en fragmento de URL, no como parámetro de consulta; la interfaz futura debe retirarlo inmediatamente de la barra y enviarlo en el cuerpo JSON junto a la nueva contraseña. El registro solicita email, display_name y phone opcional; la contraseña se establece al verificar el enlace. Las invitaciones de nuevas cuentas vinculan al taller en una transacción; si el correo falla, usar recuperación de contraseña. Las cuentas existentes se vinculan por ID explícito. El cambio de email con doble confirmación todavía falta.

Los logos se sirven por `logo/read` con workshop_id y sesión verificada. `logo/upload` recibe imagen base64 (PNG/JPEG/WebP, hasta 2 MiB, máximo 4096 px por lado); la edición requiere owner/admin. Configurar `private_storage` con el directorio de archivos privados fuera de todos los document roots. El servicio verifica el hash antes de servir archivos y guarda versiones nuevas sin sobreescribir las existentes. No borrar logos anteriores sin revisión de referencias y respaldo. Confirmar que el hosting permite la operación link() dentro de la carpeta privada.

El adaptador aislado `Crash_Solution_Publicacion/src/lib/php-api.js` implementa las llamadas de autenticación, presupuestos y movimientos de stock con cookies del mismo origen, sin almacenamiento de tokens de sesión en JavaScript. Incluye captura del enlace de recuperación y limpieza del fragmento. Aún no está importado por la interfaz productiva; las pruebas del adaptador se ejecutan con `node --test backend/tests/php-api.test.mjs`. No activar hasta completar los servicios restantes y verificar el comportamiento offline.

`php-offline-transport.js` prepara la sincronización de una operación existente: verifica cuenta y taller, envía el identificador esperado para evitar escrituras después de un cambio de sesión y utiliza revisiones atómicas del servidor. Detecta contenido ya sincronizado, borrado remoto y conflictos concurrentes; nunca borra la cola local. Faltan integrarlo con la persistencia IndexedDB existente, los tres modos de resolución de conflictos, el ciclo de sesión de la interfaz y las pruebas de navegador. No activar el transporte automáticamente.

Configurar `app_origin`, `app_url` y `mail_from` en el archivo privado. El envío usa PHP mail() (sendmail del hosting); deben verificarse la configuración y la entrega real de mensajes con cuentas de prueba. Programar limpieza periódica de filas vencidas de auth_sessions, auth_tokens y auth_throttle mediante el proveedor antes de publicar. No se enviaron correos reales.

## Prueba sin SSH

1. Confirmar directorio web y un directorio privado fuera de **todos** los document roots, accesible exclusivamente al PHP de MiTaller. Solicitar al cliente preparación de ese directorio si el FTP está limitado al subdominio; no subir el archivo real de credenciales al directorio público. No guardar secretos en el repositorio.
2. Copiar `config.example.php` a ese directorio privado y configurar `MITALLER_CONFIG_FILE` con su ruta absoluta mediante el proveedor. El código rechaza una ruta dentro del document root. Verificar los permisos del archivo y no exponerlo por otros subdominios.
3. Usar entorno de prueba separado, subiendo únicamente `public/` como document root de API y `src/` fuera de la raíz pública, en la estructura `backend/src` y `backend/public`. No subir el ZIP de respaldo, SQL, README, pruebas ni ejemplo de configuración a la web pública. `.htaccess` aporta protección adicional, no sustituye aislamiento físico. No sobrescribir archivos existentes.
4. Probar `GET /index.php?route=health` en el directorio de API de prueba. Devuelve exclusivamente `{"ok":true}` o `503` sin detalles de conexión. No realiza escrituras. Retirar o restringir este endpoint después de verificarlo.
5. Importar `database/001_initial.sql` y luego `database/002_auth.sql` exclusivamente en una base vacía de prueba mediante herramientas autorizadas del hosting; no usar la base compartida ni un instalador SQL público. El cliente puede ejecutar la importación o habilitar una base de pruebas. Los scripts no contienen DROP, reemplazos ni datos reales; no son idempotentes y no deben repetirse sobre una base parcialmente inicializada.

## Verificación

### Conversión local del respaldo

`migration/prepare_import.py` usa Python 3.10+ sin dependencias ni acceso a red. Está diseñado para el ZIP generado por el exportador local de MiTaller (datos.json, control.json, storage/<id>.bin). No subir el respaldo ni la salida a GitHub o al chat.

`python prepare_import.py RUTA_AL_ZIP` verifica sin escribir. Agregar `--output RUTA_PRIVADA_NUEVA` genera import.sql y private-files/ (logos identificados por SHA-256) en una carpeta nueva. No crea conexiones ni importa automáticamente. Conserva UUID, relaciones y fechas UTC, no copia contraseñas; cuentas con marcas de bloqueo o borrado quedan deshabilitadas. Las restantes deberán configurar contraseña mediante correo. Se verifican checksums, recuentos, referencias y rutas antes de escribir. Si se detecta incompatibilidad, revisar el respaldo localmente, no omitir validaciones.

La salida contiene datos personales y debe permanecer cifrada/restringida. Ejecutar el SQL solo en una base nueva de pruebas que ya tenga 001 y 002. El ejecutor debe detenerse ante el primer error (no usar --force), con una única conexión y transacción; si falla, hacer rollback y verificar recuentos antes de reintentar. El archivo no ejecuta validación de servidor ni sustituye el respaldo original. Los archivos deben cargarse al directorio private_storage, nunca a la raíz web. Todavía falta probar restauración completa.

`tests/integration.php` requiere base desechable `mitaller_test` vacía y variables `MITALLER_TEST_DB` / `MITALLER_TEST_PASSWORD`. No ejecutarlo en producción. Verifica aislamiento, roles, revisiones, stock, repetición de movimientos y autenticación. La fase 5 superó las pruebas en GitHub Actions (PHP 8.3/MySQL 8.4). Las pruebas ampliadas y la validación del hosting deben revisarse antes de desplegar.
