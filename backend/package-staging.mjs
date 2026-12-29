// Produce an FTP-ready staging directory from an already built PHP frontend.
// No credentials, data exports, dependencies or tests are copied.
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const out = resolve(process.argv[2] || join(root, 'staging-ftps'))
const dist = join(root, 'dist')
const backend = join(root, 'backend')
const sha = process.env.GITHUB_SHA || 'local-uncommitted'
if (existsSync(out)) throw new Error('Destination already exists; choose a new directory.')
if (out === root || out.startsWith(dist + '/') || out.startsWith(backend + '/')) throw new Error('Invalid output directory.')
const html = readFileSync(join(dist, 'index.html'), 'utf8')
if (!html.includes("const PHP_BACKEND='php'==='php'")) throw new Error('Expected PHP frontend build.')
for (const name of ['index.html', 'sw.js', 'manifest.webmanifest', 'precache-manifest.json', 'assets']) {
  if (!existsSync(join(dist, name))) throw new Error('Missing frontend file: ' + name)
}
const allowed = /\.(html|js|css|json|webmanifest|svg|png|jpe?g|webp|ico|woff2?|ttf|gif|avif)$/i
function scanPublic(dir) {
  for (const name of readdirSync(dir)) {
    if (name === '_headers' && dir === dist) continue
    const p = join(dir, name), st = lstatSync(p)
    if (name.startsWith('.') || st.isSymbolicLink() || (!st.isDirectory() && !(st.isFile() && allowed.test(name)))) throw new Error('Unexpected public build entry: ' + p)
    if (st.isDirectory()) scanPublic(p)
    if (st.isFile() && /\.(js|html|json)$/i.test(name)) {
      const contents = readFileSync(p, 'utf8')
      if (/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|postgres(?:ql)?:\/\/[^\s"'<>]+:[^\s"'<>]+@/i.test(contents)) throw new Error('Possible secret in public file: ' + p)
    }
  }
}
scanPublic(dist)
const web = join(out, '01-SUBIR-AL-DOCUMENT-ROOT')
const priv = join(out, '02-FUERA-DE-LA-WEB', 'mitaller-private')
const sql = join(out, '03-IMPORTAR-EN-PHPMYADMIN')
const local = join(out, '04-HERRAMIENTA-LOCAL')
for (const dir of [web, priv, sql, local]) mkdirSync(dir, { recursive: true })
for (const name of readdirSync(dist)) {
  if (name !== '_headers') cpSync(join(dist, name), join(web, name), { recursive: true })
}
mkdirSync(join(web, 'api'))
cpSync(join(backend,'public/index.php'),join(web,'api/index.php'))
// Apache configuration for cPanel, not the Netlify-style _headers file.
writeFileSync(join(web,'.htaccess'), `Options -Indexes
DirectoryIndex index.html
<IfModule mod_headers.c>
  Header always set X-Content-Type-Options "nosniff"
  Header always set Referrer-Policy "no-referrer"
  <FilesMatch "^(index\\.html|sw\\.js|precache-manifest\\.json)$">
    Header set Cache-Control "no-cache"
  </FilesMatch>
</IfModule>
AddType application/manifest+json .webmanifest
`)
writeFileSync(join(web,'api/.htaccess'), 'Options -Indexes\n')
mkdirSync(join(priv,'src'))
for (const name of ['Auth.php','Database.php','Domain.php','LogoStore.php']) {
  cpSync(join(backend,'src',name),join(priv,'src',name))
}
cpSync(join(backend,'config.example.php'),join(priv,'config.example.php'))
cpSync(join(backend,'.htaccess'),join(priv,'.htaccess'))
mkdirSync(join(priv,'files'))
writeFileSync(join(priv,'files/.htaccess'),'Require all denied\n')
for(const name of ['001_initial.sql','002_auth.sql','003_email_change.sql']) cpSync(join(backend,'database',name),join(sql,name))
cpSync(join(backend,'migration/prepare_import.py'),join(local,'prepare_import.py'))
cpSync(join(backend,'README.md'),join(local,'README-tecnico.md'))
cpSync(join(backend,'DEPLOY_FTPS.md'),join(out,'LEEME-PRIMERO.md'))
writeFileSync(join(out,'VERSION.txt'),sha+'\n')
function files(dir,prefix='') {
  return readdirSync(dir).sort().flatMap(name => {
    const path=join(dir,name), relative=prefix+name
    return lstatSync(path).isDirectory()?files(path,relative+'/'):[[path,relative]]
  })
}
writeFileSync(join(out,'SHA256SUMS.txt'),files(out).map(([path,relative])=>createHash('sha256').update(readFileSync(path)).digest('hex')+'  '+relative).join('\n')+'\n')
console.log('Staging package created:',out)
