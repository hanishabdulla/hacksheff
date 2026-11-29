import { useSyncExternalStore } from 'react'

/* ------------------------------------------------------------------------------------------------
 * "Draw with finger" mode.
 * - iPad + Apple Pencil (default off): Pencil writes, one finger scrolls, palms are ignored.
 * - iPhone / phones (default on): there is no Pencil, so one finger writes and two fingers scroll
 *   or pinch-zoom (Notability / GoodNotes convention).
 * The user's explicit choice is remembered per device.
 * ---------------------------------------------------------------------------------------------- */

const KEY = 'markr-finger-draw'
const listeners = new Set<() => void>()

/** Phone-sized touch device (no Apple Pencil support): fingers must be able to write. */
export function isPhoneLike(): boolean {
  if (typeof window === 'undefined' || typeof matchMedia !== 'function') return false
  const coarse = matchMedia('(pointer: coarse)').matches
  const shortSide = Math.min(window.screen?.width || innerWidth, window.screen?.height || innerHeight)
  return coarse && shortSide < 600
}

export function hasTouchScreen(): boolean {
  return typeof navigator !== 'undefined' && (navigator.maxTouchPoints || 0) > 0
}

function read(): boolean {
  try {
    const stored = localStorage.getItem(KEY)
    if (stored === '1') return true
    if (stored === '0') return false
  } catch {
    /* private mode */
  }
  return isPhoneLike()
}

let current: boolean | null = null

export function getFingerDraw(): boolean {
  if (current === null) current = read()
  return current
}

export function setFingerDraw(next: boolean) {
  current = next
  try {
    localStorage.setItem(KEY, next ? '1' : '0')
  } catch {
    /* private mode */
  }
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useFingerDraw(): boolean {
  return useSyncExternalStore(subscribe, getFingerDraw, () => false)
}
