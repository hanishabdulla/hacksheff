import { useEffect, useState } from 'react'

/** Persisted explicit Off-Grid mode: blocks all cloud API calls and forces local-only operation. */
export const OFF_GRID_KEY = 'chalk-off-grid-v1'
export const OFF_GRID_CHANGE_EVENT = 'chalk-off-grid-change'

export type OffGridStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

function defaultStorage(): OffGridStorage | null {
  try {
    return globalThis.localStorage ?? null
  } catch {
    return null
  }
}

export function isOffGrid(storage: OffGridStorage | null = defaultStorage()): boolean {
  if (!storage) return false
  try {
    return storage.getItem(OFF_GRID_KEY) === '1'
  } catch {
    return false
  }
}

export function setOffGrid(enabled: boolean, storage: OffGridStorage | null = defaultStorage()): boolean {
  if (storage) {
    try {
      if (enabled) storage.setItem(OFF_GRID_KEY, '1')
      else storage.removeItem(OFF_GRID_KEY)
    } catch {
      /* Storage unavailable or full. */
    }
  }
  try {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(OFF_GRID_CHANGE_EVENT, { detail: { enabled } }))
    }
  } catch {
    /* Non-DOM environment. */
  }
  return enabled
}

export function toggleOffGrid(storage: OffGridStorage | null = defaultStorage()): boolean {
  return setOffGrid(!isOffGrid(storage), storage)
}

/** True when either explicit Off-Grid mode is enabled or the browser reports no network connection. */
export function isNetworkBlocked(storage: OffGridStorage | null = defaultStorage()): boolean {
  if (isOffGrid(storage)) return true
  return typeof navigator !== 'undefined' && navigator.onLine === false
}

export function useOffGrid(): [boolean, (enabled: boolean) => void] {
  const [enabled, setEnabled] = useState(() => isOffGrid())
  useEffect(() => {
    const sync = () => setEnabled(isOffGrid())
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === OFF_GRID_KEY) sync()
    }
    window.addEventListener(OFF_GRID_CHANGE_EVENT, sync)
    window.addEventListener('storage', onStorage)
    sync()
    return () => {
      window.removeEventListener(OFF_GRID_CHANGE_EVENT, sync)
      window.removeEventListener('storage', onStorage)
    }
  }, [])
  return [enabled, (next: boolean) => setOffGrid(next)]
}
