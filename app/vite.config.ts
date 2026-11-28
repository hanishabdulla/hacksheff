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
  return {
    plugins: [react(), tts],
    server: {
      host: true,
      port: 5173,
      allowedHosts: true,
    },
  }
})
