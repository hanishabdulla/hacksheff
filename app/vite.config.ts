import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig(({ mode }) => {
  const env = { ...process.env, ...loadEnv(mode, process.cwd(), ''), CHALK_DEV: 'true' }
  const buildId = mode === 'development' ? 'dev' : Date.now().toString(36)
  const tts = {
    name: 'chalk-tts',
    configureServer(server: any) {
      server.middlewares.use('/api/session', async (req: any, res: any) => {
        // @ts-ignore Shared JavaScript server module.
        const { handleSession } = await import('./server/session.mjs')
        await handleSession(req, res, env)
      })
      server.middlewares.use('/api/tts', async (req: any, res: any) => {
        // @ts-ignore Shared JavaScript server module.
        const { handleTts } = await import('./server/tts.mjs')
        await handleTts(req, res, env)
      })
      server.middlewares.use('/api/gemini', async (req: any, res: any) => {
        // @ts-ignore Shared JavaScript server module.
        const { handleGemini } = await import('./server/gemini.mjs')
        await handleGemini(req, res, env)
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
  return {
    define: { __CHALK_BUILD_ID__: JSON.stringify(buildId) },
    plugins: [react(), tts, offlineManifest],
    server: {
      host: true,
      port: 5173,
      allowedHosts: true,
    },
  }
})
