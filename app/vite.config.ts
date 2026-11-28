import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig(({ mode }) => {
  const env = { ...process.env, ...loadEnv(mode, process.cwd(), '') }
  const tts = {
    name: 'chalk-tts',
    configureServer(server: any) {
      server.middlewares.use('/api/tts', async (req: any, res: any) => {
        // @ts-ignore Shared JavaScript server module.
        const { handleTts } = await import('./server/tts.mjs')
        await handleTts(req, res, env)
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
    plugins: [react(), tts, telemetry],
    server: {
      host: true,
      port: 5173,
      allowedHosts: true,
    },
  }
})
