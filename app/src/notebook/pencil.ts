/* ------------------------------------------------------------------------------------------------
 * Apple Pencil ergonomics for the notebook (pure logic, unit-tested):
 * - two-finger tap = undo, three-finger tap = redo (Notability / GoodNotes / Procreate convention)
 * - palm detection from touch contact size
 * - short "pen just lifted" window where a resting palm must not scroll the page
 * ---------------------------------------------------------------------------------------------- */

export interface TouchPoint {
  id: number
  x: number
  y: number
}

export interface TapGestureOptions {
  /** All fingers must land within this window to count as one tap. */
  landWindowMs?: number
  /** Whole tap must finish within this time. */
  maxDurationMs?: number
  /** Any finger moving further than this cancels the tap (it is a scroll or pinch). */
  maxTravelPx?: number
}

/**
 * Recognises multi-finger taps from a stream of touchstart/move/end updates.
 * Returns the finger count (2 or 3) when a tap completes, otherwise null.
 */
export class MultiFingerTapRecognizer {
  private readonly landWindowMs: number
  private readonly maxDurationMs: number
  private readonly maxTravelPx: number
  private startAt = 0
  private starts = new Map<number, TouchPoint>()
  private maxFingers = 0
  private cancelled = false
  private active = false

  constructor(options: TapGestureOptions = {}) {
    this.landWindowMs = options.landWindowMs ?? 220
    this.maxDurationMs = options.maxDurationMs ?? 380
    this.maxTravelPx = options.maxTravelPx ?? 14
  }

  /** Abandons the current gesture (e.g. the Pencil touched down). */
  cancel() {
    if (this.active) this.cancelled = true
  }

  start(touches: TouchPoint[], now: number) {
    if (!this.active) {
      this.active = true
      this.cancelled = false
      this.startAt = now
      this.starts.clear()
      this.maxFingers = 0
    } else if (now - this.startAt > this.landWindowMs) {
      // A late finger joins an ongoing gesture: not a clean tap.
      this.cancelled = true
    }
    for (const t of touches) if (!this.starts.has(t.id)) this.starts.set(t.id, t)
    this.maxFingers = Math.max(this.maxFingers, this.starts.size)
    if (this.maxFingers > 3) this.cancelled = true
  }

  move(touches: TouchPoint[]) {
    if (!this.active || this.cancelled) return
    for (const t of touches) {
      const s = this.starts.get(t.id)
      if (s && Math.hypot(t.x - s.x, t.y - s.y) > this.maxTravelPx) {
        this.cancelled = true
        return
      }
    }
  }

  /** Call on touchend/touchcancel with the number of touches still down. */
  end(remaining: number, now: number, cancelledByBrowser = false): 2 | 3 | null {
    if (!this.active) return null
    if (cancelledByBrowser) this.cancelled = true
    if (remaining > 0) return null
    this.active = false
    const fingers = this.maxFingers
    if (this.cancelled || now - this.startAt > this.maxDurationMs) return null
    return fingers === 2 || fingers === 3 ? fingers : null
  }
}

/** iPad reports a contact radius per touch; a resting palm or hand edge is far larger than a fingertip. */
export const PALM_RADIUS_PX = 24

export function isPalmContact(touch: { radiusX?: number; radiusY?: number }): boolean {
  const r = Math.max(Number(touch.radiusX) || 0, Number(touch.radiusY) || 0)
  return r >= PALM_RADIUS_PX
}

/** After the Pencil lifts, the writing hand often drags on the glass: don't treat that as a scroll. */
export const PEN_LIFT_GRACE_MS = 450

export function withinPenGrace(lastPenAt: number, now: number): boolean {
  return now - lastPenAt >= 0 && now - lastPenAt < PEN_LIFT_GRACE_MS
}

/** Approximate on-screen diameter (CSS px) of the ink a tool will lay down, for the hover preview. */
export function hoverDotDiameter(tool: string, size: string, zoom: number): number {
  const stroke = ({ s: 2, m: 3.5, l: 5, xl: 10 } as Record<string, number>)[size] ?? 3.5
  const z = Number.isFinite(zoom) && zoom > 0 ? zoom : 1
  if (tool === 'eraser') return 14
  if (tool === 'highlight') return Math.max(8, stroke * 6 * z)
  return Math.max(3, stroke * 1.6 * z)
}
