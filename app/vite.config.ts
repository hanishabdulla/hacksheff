import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
// @ts-ignore Shared Node-only cache repair helper.
import { repairViteCache } from './server/viteCache.mjs'

export default defineConfig(({ mode, command }) => {
  const loaded = loadEnv(mode, process.cwd(), '')
  const env = {
    ...process.env,
    ...loaded,
    GEMINI_API_KEY:
      process.env.GEMINI_API_KEY || loaded.GEMINI_API_KEY || loaded.VITE_GEMINI_API_KEY || '',
    CHALK_DEV: 'true',
  }
  const portIndex = process.argv.indexOf('--port')
  const devPort = portIndex >= 0 && /^\d+$/.test(process.argv[portIndex + 1] || '') ? process.argv[portIndex + 1] : 'default'
  const cacheDir = process.env.MARKR_VITE_CACHE_DIR || `node_modules/.vite-${devPort}`
  if (command === 'serve' && repairViteCache(cacheDir)) console.warn('Rebuilding incomplete Vite dependency cache.')
  const buildId = mode === 'development' ? 'dev' : Date.now().toString(36)
  const tts = {
    name: 'chalk-tts',
    configureServer(server: any) {
      server.middlewares.use('/api/session', async (req: any, res: any) => {
        // @ts-ignore Shared JavaScript server module.
        const { handleSession } = await import('./server/session.mjs')
        await handleSession(req, res, env)
      })
      server.middlewares.use('/api/gemini', async (req: any, res: any) => {
        // @ts-ignore Shared JavaScript server module.
        const { handleGemini } = await import('./server/gemini.mjs')
        await handleGemini(req, res, env)
      })
      server.middlewares.use('/api/live-token', async (req: any, res: any) => {
        // @ts-ignore Shared JavaScript server module.
        const { handleLiveToken } = await import('./server/liveToken.mjs')
        await handleLiveToken(req, res, env)
      })
      server.middlewares.use('/api/collab', async (req: any, res: any) => {
        // @ts-ignore Shared JavaScript server module.
        const { handleCollab } = await import('./server/collab.mjs')
        await handleCollab(req, res, env)
      })
    },
  }
  // Lists every hashed build output so the service worker can precache lazy chunks for offline use.
  const offlineManifest = {
    name: 'chalk-offline-manifest',
    apply: 'build' as const,
    generateBundle(this: any, _options: unknown, bundle: Record<string, unknown>) {
      const files = Object.keys(bundle)
        .filter((file) => file.startsWith('assets/') && !file.endsWith('.map'))
        .map((file) => '/' + file)
        .sort()
      this.emitFile({
        type: 'asset',
        fileName: 'asset-manifest.json',
        source: JSON.stringify({ build: buildId, files }, null, 2),
      })
    },
  }
  const telemetry = {
    name: 'chalk-telemetry',
    configureServer(server: any) {
      server.middlewares.use(async (req: any, res: any, next: () => void) => {
        const url = new URL(req.url, 'http://localhost')
        if (!/^\/api\/(telemetry|class|db)\//.test(url.pathname)) return next()
        // @ts-ignore Shared JavaScript server module.
        const { handleTelemetry, isTelemetryRoute } = await import('./server/telemetry.mjs')
        if (!isTelemetryRoute(url.pathname)) return next()
        await handleTelemetry(req, res, url, env)
      })
    },
  }
  return {
    cacheDir,
    define: { __CHALK_BUILD_ID__: JSON.stringify(buildId) },
    plugins: [react(), tts, telemetry, offlineManifest],
    // Prebundle lazy model dependencies before a lesson starts to prevent a mid-lesson reload.
    optimizeDeps: { include: ['@react-three/fiber', '@react-three/drei/core/OrbitControls.js'] },
    server: {
      host: true,
      port: 5173,
      allowedHosts: true,
    },
  }
})
