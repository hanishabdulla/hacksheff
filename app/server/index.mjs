import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { resolve, extname } from 'node:path'
import { handleGemini } from './gemini.mjs'
import { handleSession } from './session.mjs'
import { handleLiveToken } from './liveToken.mjs'
import { handleCollab } from './collab.mjs'
import { setSecurityHeaders } from './headers.mjs'
import { handleTelemetry, isTelemetryRoute } from './telemetry.mjs'
try {
  process.loadEnvFile('.env.local')
} catch {
  /* Production injects runtime environment. */
}
const root = resolve('dist')
const mime = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.wav': 'audio/wav',
  '.woff2': 'font/woff2',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.wasm': 'application/wasm',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.task': 'application/octet-stream',
  '.step': 'text/plain; charset=utf-8',
  '.stp': 'text/plain; charset=utf-8',
  '.iges': 'text/plain; charset=utf-8',
  '.igs': 'text/plain; charset=utf-8',
  '.brep': 'text/plain; charset=utf-8',
}
const NO_CACHE = new Set(['/', '/index.html', '/sw.js', '/manifest.webmanifest', '/asset-manifest.json'])
createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost')
  setSecurityHeaders(res, url.pathname)
  if (url.pathname === '/api/gemini') return handleGemini(req, res)
  if (url.pathname === '/api/session') return handleSession(req, res)
  if (url.pathname === '/api/live-token') return handleLiveToken(req, res)
  if (url.pathname === '/api/collab') return handleCollab(req, res)
  if (isTelemetryRoute(url.pathname)) return handleTelemetry(req, res, url)
  if (!['GET', 'HEAD'].includes(req.method)) {
    res.writeHead(405)
    res.end()
    return
  }
  let path
  try {
    path = resolve(
      root,
      '.' + decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname)
    )
  } catch {
    res.writeHead(400)
    res.end('Invalid path')
    return
  }
  if (!path.startsWith(root + '/')) {
    res.writeHead(403)
    res.end()
    return
  }
  try {
    const data = await readFile(path)
    res.setHeader('Content-Type', mime[extname(path)] || 'application/octet-stream')
    // The service worker, HTML shell and offline asset list must revalidate so new builds install.
    if (NO_CACHE.has(url.pathname)) res.setHeader('Cache-Control', 'no-cache')
    res.end(req.method === 'HEAD' ? undefined : data)
  } catch {
    res.writeHead(404)
    res.end('Not found')
  }
}).listen(Number(process.env.PORT || 4173), '0.0.0.0', () =>
  console.log('markr listening on port ' + (process.env.PORT || 4173))
)
