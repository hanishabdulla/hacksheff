import { useEffect, useState } from 'react'
import { offlineStatus, type OfflineStatus } from './offlinePolicy'
import { isOffGrid, OFF_GRID_CHANGE_EVENT, OFF_GRID_KEY } from './offGrid'

/** Fired on `window` once an active service worker controls offline caching. */
export const OFFLINE_READY_EVENT = 'chalk-offline-ready'

let ready = false

export function isOfflineReady() {
  return ready
}

function markReady() {
  if (ready) return
  ready = true
  ;(window as unknown as { __chalkOfflineReady?: boolean }).__chalkOfflineReady = true
  window.dispatchEvent(new Event(OFFLINE_READY_EVENT))
}

/**
 * Registers /sw.js for production builds. The Vite dev server stays SW-free (HMR, and Playwright
 * request routing cannot observe worker-handled requests); set localStorage `chalk-sw-dev` to "1"
 * to opt in while developing. Failures are silent: Chalk works the same without offline caching.
 */
export function registerServiceWorker(enabled = import.meta.env.PROD) {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return
  try {
    if (!enabled && localStorage.getItem('chalk-sw-dev') !== '1') return
  } catch {
    if (!enabled) return
  }
  const start = () => {
    navigator.serviceWorker
      .register(`/sw.js?build=${encodeURIComponent(__CHALK_BUILD_ID__)}`, { scope: '/' })
      .then(() => navigator.serviceWorker.ready)
      .then((registration) => {
        if (registration.active) markReady()
      })
      .catch(() => {
        /* Offline caching is an enhancement; the notebook keeps working without it. */
      })
  }
  if (document.readyState === 'complete') start()
  else window.addEventListener('load', start, { once: true })
}

/** Live connectivity + Off-Grid + service-worker readiness for the footer pill. */
export function useOfflineStatus(): OfflineStatus {
  const [online, setOnline] = useState(() => (typeof navigator === 'undefined' ? true : navigator.onLine))
  const [swReady, setSwReady] = useState(isOfflineReady)
  const [offGrid, setOffGridState] = useState(() => isOffGrid())
  useEffect(() => {
    const update = () => setOnline(navigator.onLine)
    const readyNow = () => setSwReady(true)
    const syncOffGrid = () => setOffGridState(isOffGrid())
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === OFF_GRID_KEY) syncOffGrid()
    }
    window.addEventListener('online', update)
    window.addEventListener('offline', update)
    window.addEventListener(OFFLINE_READY_EVENT, readyNow)
    window.addEventListener(OFF_GRID_CHANGE_EVENT, syncOffGrid)
    window.addEventListener('storage', onStorage)
    if (isOfflineReady()) setSwReady(true)
    syncOffGrid()
    return () => {
      window.removeEventListener('online', update)
      window.removeEventListener('offline', update)
      window.removeEventListener(OFFLINE_READY_EVENT, readyNow)
      window.removeEventListener(OFF_GRID_CHANGE_EVENT, syncOffGrid)
      window.removeEventListener('storage', onStorage)
    }
  }, [])
  return offlineStatus(online, swReady, offGrid)
}
