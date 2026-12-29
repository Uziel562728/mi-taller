import { defineConfig, loadEnv } from 'vite'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { resolve, join } from 'node:path'

const appRoot = resolve(import.meta.dirname, 'Crash_Solution_Publicacion')
const outDir = resolve(import.meta.dirname, 'dist')

function retireDevelopmentWorker() {
  return {
    name: 'retire-development-service-worker',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        if (request.url?.split('?')[0] !== '/sw.js') return next()
        response.setHeader('Content-Type', 'application/javascript')
        response.setHeader('Cache-Control', 'no-store')
        // Retire an old registration even when its page still has old code.
        // Production builds continue to copy the real offline worker.
        response.end("self.addEventListener('install', () => self.skipWaiting()); self.addEventListener('activate', event => event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith('crash-solution-shell-')).map(k => caches.delete(k)))).then(() => self.registration.unregister())));")
      })
    }
  }
}

function copyStaticPwaAssets() {
  let base = '/'
  return {
    name: 'copy-static-pwa-assets',
    configResolved(config) { base = config.base },
    generateBundle: { order: 'post', handler(_options, bundle) {
      const code = Object.keys(bundle).filter(name => /\.(js|css)$/.test(name))
      const vehiclesDir = join(appRoot, 'public', 'vehicle-assets')
      const vehicles = existsSync(vehiclesDir) ? readdirSync(vehiclesDir).map(name => `vehicle-assets/${name}`) : []
      const manifest = JSON.stringify([...code, ...vehicles])
      // Include HTML, worker and static files: an inline UI or icon change must
      // create a new shell even when the compiled JS filenames do not change.
      const hash = createHash('sha256').update(base).update(manifest)
      for (const [name, entry] of Object.entries(bundle).sort(([a], [b]) => a.localeCompare(b))) {
        hash.update(name).update(entry.type === 'chunk' ? entry.code : entry.source)
      }
      const hashFiles = directory => {
        for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
          const path = join(directory, entry.name)
          if (entry.isDirectory()) hashFiles(path)
          else hash.update(path.slice(appRoot.length)).update(readFileSync(path))
        }
      }
      hashFiles(join(appRoot, 'public'))
      hashFiles(join(appRoot, 'icons'))
      const worker = readFileSync(join(appRoot, 'sw.js'), 'utf8')
      const revision = hash.update(worker).digest('hex').slice(0, 16)
      this.emitFile({ type: 'asset', fileName: 'precache-manifest.json', source: JSON.stringify({ version: revision, assets: [...code, ...vehicles] }) })
      const html = bundle['index.html']
      html.source = String(html.source).replace('</head>', `<meta name="app-build-version" content="${revision}"></head>`)
      this.emitFile({ type: 'asset', fileName: 'sw.js', source: worker.replaceAll('__BUILD_VERSION__', revision) })
    } },
    closeBundle() {
      if (!existsSync(outDir)) mkdirSync(outDir, { recursive: true })
      const rootFiles = [
        '_headers',
        'auto_1_sedan_4_puertas.png',
        'auto_2_coupe_2_puertas.png',
        'auto_3_camioneta_doble_cabina.png',
        'auto_4_van_3_filas.png',
        'auto_4_van_3_filas.svg',
        'comparativa.png'
      ]
      for (const file of rootFiles) {
        const src = join(appRoot, file)
        if (existsSync(src)) copyFileSync(src, join(outDir, file))
      }
      const iconsSrc = join(appRoot, 'icons')
      const iconsDest = join(outDir, 'icons')
      if (existsSync(iconsSrc)) {
        if (!existsSync(iconsDest)) mkdirSync(iconsDest, { recursive: true })
        for (const icon of readdirSync(iconsSrc)) {
          copyFileSync(join(iconsSrc, icon), join(iconsDest, icon))
        }
      }
    }
  }
}

function backendMarker() {
  let backend='supabase'
  return {
    name:'mitaller-backend-marker',
    configResolved(config) {
      const env=loadEnv(config.mode,import.meta.dirname,'VITE_')
      backend=process.env.VITE_MITALLER_BACKEND || env.VITE_MITALLER_BACKEND || 'supabase'
      if (!['supabase','php'].includes(backend)) throw new Error('Invalid MiTaller backend')
      if (backend==='php' && !(process.env.VITE_MITALLER_PHP_ENDPOINT || env.VITE_MITALLER_PHP_ENDPOINT)) throw new Error('Missing PHP endpoint')
    },
    transformIndexHtml:{order:'pre',handler:html=>html.replace('__MITALLER_BACKEND_MARKER__',backend)}
  }
}

export default defineConfig({
  root: appRoot,
  server: {
    host: 'localhost',
    port: 5173,
    strictPort: true,
    headers: { 'Cache-Control': 'no-store' }
  },
  envDir: import.meta.dirname,
  envPrefix: ['VITE_', 'NEXT_PUBLIC_'],
  build: {
    outDir: '../dist',
    emptyOutDir: true
  },
  plugins: [backendMarker(), retireDevelopmentWorker(), copyStaticPwaAssets()],
  test: {
    root: '.',
    environment: 'jsdom',
    include: ['tests/**/*.test.js']
  }
})

