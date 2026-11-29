/* Chalk offline service worker. Policy mirrored (and parity-tested) in src/notebook/offlinePolicy.ts. */
const BUILD = new URL(self.location.href).searchParams.get('build') || 'dev'
const SHELL_CACHE = 'chalk-shell-' + BUILD
// Optional model/WASM assets are cached when first used, scoped to this build.
const STATIC_CACHE = 'chalk-static-' + BUILD
const CACHE_PREFIX = 'chalk-'
const NAVIGATION_TIMEOUT_MS = 3500

const SHELL = ['/', '/index.html', '/manifest.webmanifest']
const STATIC = [
  '/icons/icon.svg',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/fonts/Caveat.ttf',
  '/cursors/chalk-cursor.png',
  '/models/2CylinderEngine.glb',
  '/models/lesson-engine-preview.png',
  '/models/2cylinder-engine.parts.json',
  '/models/2cylinder-engine.tour.json',
  '/lessons/audio/manifest.json',
  '/capture.worklet.js',
  '/tldraw/icons/icon/0_merged.svg',
  '/tldraw/fonts/Shantell_Sans-Informal_Regular.woff2',
  '/tldraw/fonts/IBMPlexSans-Medium.woff2',
  '/widgets/runtime-v1.js',
  '/widgets/bridge-v1.js',

]

const DEV_PATH_PREFIXES = ['/@vite/', '/@fs/', '/@id/', '/@react-refresh', '/src/', '/node_modules/', '/__vite']
const STATIC_PATH_PREFIXES = ['/assets/', '/models/', '/mediapipe/', '/occt/', '/icons/', '/fonts/', '/widgets/', '/tldraw/', '/lessons/', '/cursors/']
const SHELL_PATHS = ['/', '/index.html', '/manifest.webmanifest']

function cachePolicy({ method, url, origin, mode }) {
  if (String(method).toUpperCase() !== 'GET') return 'bypass'
  let parsed
  try {
    parsed = new URL(url, origin)
  } catch {
    return 'bypass'
  }
  if (parsed.origin !== origin) return 'bypass'
  const path = parsed.pathname
  if (path === '/api' || path.startsWith('/api/')) return 'bypass'
  if (DEV_PATH_PREFIXES.some((prefix) => path.startsWith(prefix))) return 'bypass'
  if (path === '/sw.js' || path === '/asset-manifest.json') return 'bypass'
  if (mode === 'navigate' || SHELL_PATHS.includes(path)) return 'network-first'
  if (STATIC_PATH_PREFIXES.some((prefix) => path.startsWith(prefix))) return 'cache-first'
  if (path === '/capture.worklet.js') return 'cache-first'
  return 'bypass'
}
self.chalkCachePolicy = cachePolicy

function cacheFor(url) {
  const path = new URL(url, self.location.origin).pathname
  return path.startsWith('/assets/') || SHELL_PATHS.includes(path) ? SHELL_CACHE : STATIC_CACHE
}

async function precache(cacheName, urls, reuseExisting, required = false) {
  const cache = await caches.open(cacheName)
  const pending = urls.map(async (path) => {
      const url = new URL(path, self.location.origin).href
      const existing = reuseExisting && (await caches.match(url))
      if (existing) {
        if (!(await cache.match(url))) await cache.put(url, existing)
        return
      }
      await cache.add(new Request(url, { cache: 'reload' }))
    })
  return required ? Promise.all(pending) : Promise.allSettled(pending)
}

async function builtAssets() {
  try {
    const response = await fetch('/asset-manifest.json', { cache: 'no-cache' })
    if (!response.ok) throw new Error('Offline manifest unavailable')
    const manifest = await response.json()
    const notebookResponse = await fetch('/tldraw/asset-manifest.json', { cache: 'no-cache' })
    if (!notebookResponse.ok) throw new Error('Notebook assets unavailable')
    const notebook = await notebookResponse.json()
    const local = Array.isArray(notebook.files) ? notebook.files.filter(file => typeof file === 'string' && /^\/tldraw\/(fonts\/[^/]+\.woff2|icons\/icon\/0_merged\.svg|translations\/en\.json|embed-icons\/[^/]+\.png)$/.test(file)) : []
    return Array.isArray(manifest.files)
      ? [...manifest.files.filter((file) => typeof file === 'string' && file.startsWith('/assets/')), ...local]
      : []
  } catch {
    throw new Error('Offline assets could not be installed')
  }
}

async function preparedLessonAssets() {
  // Same-origin bundled narration only. No cloud request or API response is ever cached.
  try {
  const response = await fetch('/lessons/audio/manifest.json', { cache: 'reload' })
  if (!response.ok) return []
  const manifest = await response.json()
  return Object.values(manifest.clips || {}).map(clip => clip.url).filter(url => typeof url === 'string' && /^\/lessons\/audio\/[a-z0-9-]+\.wav$/.test(url))
  } catch { return [] } // Captions/device speech remain available when no audio bundle was generated.
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      // Required shell failure keeps the previous working worker. Optional assets remain lazy.
      await Promise.all([
        precache(SHELL_CACHE, SHELL, false, true),
        builtAssets().then((files) => precache(SHELL_CACHE, files, true, true)),
        precache(STATIC_CACHE, STATIC, false),
        preparedLessonAssets().then(files => precache(STATIC_CACHE, files, false, true)),
      ])
      // Updates wait for the existing notebook tabs to close; do not evict live lazy chunks.
    })()
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keep = new Set([SHELL_CACHE, STATIC_CACHE])
      const names = await caches.keys()
      await Promise.all(
        names
          .filter((name) => name.startsWith(CACHE_PREFIX) && !keep.has(name))
          .map((name) => caches.delete(name))
      )
      await self.clients.claim()
    })()
  )
})

function keepAlive(event, promise) {
  const settled = promise.catch(() => {})
  try {
    event.waitUntil(settled)
  } catch {
    /* The event already finished; the write still completes in the background. */
  }
}

function cacheable(response) {
  return response && response.ok && response.status === 200 && response.type === 'basic'
}

async function offlineFallback(request) {
  return (
    (await caches.match(request, { ignoreSearch: true })) ||
    (await caches.match('/index.html')) ||
    (await caches.match('/'))
  )
}

async function networkFirst(event) {
  const request = event.request
  let timerId
  const network = fetch(request).then((response) => {
    clearTimeout(timerId)
    if (cacheable(response)) {
      const copy = response.clone()
      keepAlive(event, caches.open(SHELL_CACHE).then((cache) => cache.put(request, copy)))
    }
    return response
  })
  network.catch(() => clearTimeout(timerId))
  // A stalled connection ("lie-fi") falls back to the cached shell after a short wait.
  const slow = new Promise((resolve) => {
    timerId = setTimeout(resolve, NAVIGATION_TIMEOUT_MS)
  }).then(() => offlineFallback(request))
  try {
    const winner = await Promise.race([network, slow])
    return winner || (await network)
  } catch {
    const cached = await offlineFallback(request)
    if (cached) return cached
    return new Response('Chalk is offline and this page has not been saved yet.', {
      status: 503,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    })
  }
}

async function cacheFirst(event) {
  const request = event.request
  const cached = await caches.match(request)
  if (cached) return cached
  const response = await fetch(request)
  if (cacheable(response)) {
    const copy = response.clone()
    keepAlive(event, caches.open(cacheFor(request.url)).then((cache) => cache.put(request, copy)))
  }
  return response
}

self.addEventListener('fetch', (event) => {
  const request = event.request
  const policy = cachePolicy({
    method: request.method,
    url: request.url,
    origin: self.location.origin,
    mode: request.mode,
  })
  // Not calling respondWith leaves the request entirely to the browser (API, dev server, CDN…).
  if (policy === 'bypass' || request.headers.has('range')) return
  event.respondWith(policy === 'network-first' ? networkFirst(event) : cacheFirst(event))
})
