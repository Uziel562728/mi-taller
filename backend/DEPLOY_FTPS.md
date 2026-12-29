# MiTaller — instalación de ensayo en cPanel sin SSH

**No instalar sobre el sitio actual ni importar sobre la base de producción.** Este paquete contiene código y estructura SQL; no incluye credenciales ni datos reales. Se genera a partir de una revisión de GitHub identificada en VERSION.txt.

## 1. Preparación

- Solicitar un subdominio HTTPS de pruebas y una base MySQL vacía, exclusivos para MiTaller.
- Confirmar PHP 8.3, PDO MySQL, fileinfo, MySQL 8.0.16 o superior (probado en 8.4), envío por PHP mail() y permiso para link() en almacenamiento privado. MariaDB requiere verificar compatibilidad previamente.
- Confirmar FTPS o el administrador de archivos de cPanel y acceso a phpMyAdmin. No usar FTP sin cifrado para credenciales ni datos.
- Confirmar la ruta absoluta del document root y un directorio hermano privado que no pertenezca a ningún sitio público.

## 2. Cargar el paquete

Ejemplo de estructura final (los nombres y rutas reales dependen del hosting):

```
directorio-padre/
  web-pruebas/                 <- document root del subdominio
    index.html
    assets/
    sw.js
    .htaccess
    api/index.php
  mitaller-private/            <- fuera de TODAS las raíces web
    config.php
    src/
    files/
```

Subir el **contenido** de 01-SUBIR-AL-DOCUMENT-ROOT a web-pruebas, incluyendo los archivos ocultos .htaccess. Subir mitaller-private de 02-FUERA-DE-LA-WEB al directorio hermano. Si FTPS no permite acceder a la ubicación privada, pedí al proveedor que la prepare; no colocarla en public_html. Usar permisos privados compatibles con el proceso PHP y no usar 777.

Copiar config.example.php como config.php **dentro del directorio privado**. Completar el nombre de base exclusiva de pruebas, usuario, contraseña, db_host (localhost si lo confirma el proveedor), app_origin exacto HTTPS sin barra final, app_url con barra final, remitente autorizado y ruta absoluta de files. No enviar esos datos por GitHub ni incluirlos en el ZIP. Si el hosting exige otra estructura, configurar MITALLER_CONFIG_FILE y MITALLER_BACKEND_DIR mediante el proveedor.

## 3. Crear tablas

En phpMyAdmin seleccionar la base vacía de pruebas y comprobar que su nombre es el correcto. Importar los tres archivos de 03-IMPORTAR-EN-PHPMYADMIN en orden 001, 002 y 003. No importar estas carpetas en el sitio web. Son scripts de creación de tablas, no idempotentes. Si alguno falla, detenerse y revisar; no repetir sobre una instalación parcial.

## 4. Verificación

Abrir https://SUBDOMINIO-DE-PRUEBA/api/index.php?route=health. Debe devolver {"ok":true}; esto comprueba la conexión con MySQL, no la migración de los datos. Comprobar que las rutas privadas no sean accesibles públicamente y que el HTTPS y los encabezados funcionen. Si el servidor devuelve 500 después de subir .htaccess, consultar al proveedor sobre las directivas permitidas.

Abrir la aplicación desde ese mismo subdominio. Con cuentas y datos ficticios verificar:

- Registro, recepción de correo, recuperación, cambio de contraseña y doble confirmación de correo.
- Roles e aislamiento entre dos talleres; acceso sin sesión rechazado.
- Perfil, logos, inventario, movimientos, inspecciones, presupuestos y PDF.
- Modo offline, reconexión, conflictos, persistencia tras recargar y dispositivos móviles.

No dar por completada la instalación solo por obtener un resultado positivo en health. Deshabilitar o restringir la ruta health antes de producción.

## 5. Datos reales — todavía no ejecutar

La carpeta 04-HERRAMIENTA-LOCAL permite validar y convertir el respaldo existente mediante Python. No cargar el respaldo o import.sql a la web ni compartirlos por GitHub. Antes de migrar: respaldo completo, ensayo de restauración y comprobación de recuentos, integridad de relaciones y logos. Los usuarios deberán configurar una nueva contraseña; los secretos y sesiones anteriores no se trasladan.

La migración final requiere aprobación, ventana de corte y plan de reversión; mantener la aplicación Supabase y sus respaldos disponibles hasta validar todo.
