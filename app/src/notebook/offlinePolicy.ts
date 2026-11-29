/**
 * Pure mirror of the caching policy in `public/sw.js` (the worker is plain JS and cannot import
 * this module). `offline-vault.test.ts` evaluates sw.js and checks both agree on every case.
 */
export type CachePolicy = 'bypass' | 'network-first' | 'cache-first'

export interface CacheRequestInfo {
  method: string
  url: string
  /** Origin the service worker is registered on. */
  origin: string
  /** `Request.mode`; 'navigate' marks an HTML page load. */
  mode?: string
}

/** Vite dev-server internals: never cached so HMR and source transforms always hit the server. */
export const DEV_PATH_PREFIXES = ['/@vite/', '/@fs/', '/@id/', '/@react-refresh', '/src/', '/node_modules/', '/__vite']
/** Static, versioned or bundled content served cache-first. */
export const STATIC_PATH_PREFIXES = ['/assets/', '/models/', '/mediapipe/', '/occt/', '/icons/', '/fonts/', '/widgets/', '/tldraw/', '/lessons/', '/cursors/']
export const SHELL_PATHS = ['/', '/index.html', '/manifest.webmanifest']

export function cachePolicy({ method, url, origin, mode }: CacheRequestInfo): CachePolicy {
  if (method.toUpperCase() !== 'GET') return 'bypass'
  let parsed: URL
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

export type OfflineStatus = 'off-grid' | 'offline' | 'offline-ready' | 'saved'

/** Honest footer status: never claims offline readiness before the service worker is active. */
export function offlineStatus(
  online: boolean,
  serviceWorkerReady: boolean,
  offGrid = false
): OfflineStatus {
  if (offGrid) return 'off-grid'
  if (!online) return 'offline'
  return serviceWorkerReady ? 'offline-ready' : 'saved'
}

export const OFFLINE_STATUS_LABEL: Record<OfflineStatus, string> = {
  'off-grid': 'Off-Grid · local only',
  offline: 'Offline mode · local tools ready',
  'offline-ready': 'Offline ready',
  saved: 'Saved on this device',
}
