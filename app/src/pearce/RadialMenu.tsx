import { forwardRef, useImperativeHandle, useRef } from 'react'
import { RADIAL_MENU_ITEMS } from './gestureEngine'
import type { GestureFrame, RadialMenuItem } from './types'

export interface RadialMenuHandle {
  update(frame: GestureFrame, isDark: boolean): void
}

const ITEM_LABELS: Record<RadialMenuItem, string> = {
  VIEW: 'View',
  SECTION: 'Section',
  EXPLODE: 'Explode',
  INSPECT: 'Inspect',
  RESET: 'Reset',
}

const RING_R = 24
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_R

/**
 * Lightweight imperative overlay for the 0.6s palm-dwell ring and 5-sector radial mode menu.
 * Updates DOM transforms & CSS classes directly without triggering React re-renders at 60 fps.
 */
export const RadialMenu = forwardRef<RadialMenuHandle>(function RadialMenu(_props, ref) {
  const dwellRef = useRef<HTMLDivElement>(null)
  const dwellCircleRef = useRef<SVGCircleElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const sectorRefs = useRef<Record<RadialMenuItem, HTMLDivElement | null>>({
    VIEW: null,
    SECTION: null,
    EXPLODE: null,
    INSPECT: null,
    RESET: null,
  })
  const pointerDotRef = useRef<HTMLDivElement>(null)

  useImperativeHandle(
    ref,
    () => ({
      update(frame: GestureFrame, isDark: boolean) {
        const dwellEl = dwellRef.current
        const menuEl = menuRef.current
        if (!dwellEl || !menuEl) return

        dwellEl.classList.toggle('is-dark', isDark)
        menuEl.classList.toggle('is-dark', isDark)

        const dwellInfo =
          frame.radialDwell && frame.radialDwell.progress > 0.03
            ? { progress: frame.radialDwell.progress, anchor: frame.radialDwell.anchor, label: 'Mode menu' }
            : frame.dwell && frame.dwell.kind === 'reset' && frame.dwell.progress > 0.03
              ? { progress: frame.dwell.progress, anchor: frame.dwell.anchor, label: 'Resetting…' }
              : null

        if (dwellInfo) {
          dwellEl.style.display = 'block'
          dwellEl.style.left = `${(dwellInfo.anchor.x * 100).toFixed(2)}%`
          dwellEl.style.top = `${(dwellInfo.anchor.y * 100).toFixed(2)}%`
          if (dwellCircleRef.current) {
            dwellCircleRef.current.style.strokeDashoffset = String(
              RING_CIRCUMFERENCE * (1 - dwellInfo.progress)
            )
          }
          const span = dwellEl.querySelector('span')
          if (span && span.textContent !== dwellInfo.label) {
            span.textContent = dwellInfo.label
          }
        } else {
          dwellEl.style.display = 'none'
        }

        if (frame.radialMenu) {
          menuEl.style.display = 'block'
          menuEl.style.left = `${(frame.radialMenu.anchor.x * 100).toFixed(2)}%`
          menuEl.style.top = `${(frame.radialMenu.anchor.y * 100).toFixed(2)}%`

          for (const item of RADIAL_MENU_ITEMS) {
            const el = sectorRefs.current[item]
            if (el) el.classList.toggle('is-hovered', frame.radialMenu.hovered === item)
          }
          if (pointerDotRef.current) {
            const dx = Math.max(-96, Math.min(96, (frame.radialMenu.pointer.x - frame.radialMenu.anchor.x) * 320))
            const dy = Math.max(-96, Math.min(96, (frame.radialMenu.pointer.y - frame.radialMenu.anchor.y) * 320))
            pointerDotRef.current.style.transform = `translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px)`
          }
        } else {
          menuEl.style.display = 'none'
        }
      },
    }),
    []
  )

  return (
    <>
      <div ref={dwellRef} className="cp-radial-dwell" style={{ display: 'none' }} aria-hidden="true">
        <svg width="60" height="60" viewBox="0 0 60 60">
          <circle className="cp-radial-dwell-track" cx="30" cy="30" r={RING_R} />
          <circle
            ref={dwellCircleRef}
            className="cp-radial-dwell-arc"
            cx="30"
            cy="30"
            r={RING_R}
            strokeDasharray={RING_CIRCUMFERENCE}
            strokeDashoffset={RING_CIRCUMFERENCE}
          />
        </svg>
        <span>Mode menu</span>
      </div>

      <div ref={menuRef} className="cp-radial-menu" style={{ display: 'none' }} aria-hidden="true">
        <div className="cp-radial-center">Pinch to pick</div>
        <div ref={pointerDotRef} className="cp-radial-pointer" />
        {RADIAL_MENU_ITEMS.map((item, idx) => {
          const angle = -Math.PI / 2 + (idx * Math.PI * 2) / RADIAL_MENU_ITEMS.length
          const rx = Math.round(Math.cos(angle) * 76)
          const ry = Math.round(Math.sin(angle) * 76)
          return (
            <div
              key={item}
              ref={(el) => {
                sectorRefs.current[item] = el
              }}
              className="cp-radial-sector"
              style={{ transform: `translate(calc(-50% + ${rx}px), calc(-50% + ${ry}px))` }}
            >
              {ITEM_LABELS[item]}
            </div>
          )
        })}
      </div>
    </>
  )
})
