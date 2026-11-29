import { forwardRef, useImperativeHandle, useRef } from 'react'
import { Expand, Hand, Orbit, RotateCcw, ScanSearch, Scissors } from 'lucide-react'
import { RADIAL_MENU_ITEMS } from './gestureEngine'
import type { GestureFrame, RadialMenuItem } from './types'
import '../copilot/copilot-ui.css'

export interface RadialMenuHandle {
  update(frame: GestureFrame, isDark: boolean): void
}

const ITEMS = {
  VIEW: { label: 'View', Icon: Orbit },
  SECTION: { label: 'Section', Icon: Scissors },
  EXPLODE: { label: 'Explode', Icon: Expand },
  INSPECT: { label: 'Inspect', Icon: ScanSearch },
  RESET: { label: 'Reset', Icon: RotateCcw },
} as const
const RING_R = 24
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_R
const MENU_SIZE = 280

function point(radius: number, angle: number) {
  return `${(140 + Math.cos(angle) * radius).toFixed(2)} ${(140 + Math.sin(angle) * radius).toFixed(2)}`
}

// Geometry and label positions share the gesture engine's clockwise, top-first ordering.
const SECTORS = RADIAL_MENU_ITEMS.map((item, index) => {
  const angle = -Math.PI / 2 + index * Math.PI * 2 / RADIAL_MENU_ITEMS.length
  const half = Math.PI / RADIAL_MENU_ITEMS.length - 0.025
  return {
    item,
    x: Math.cos(angle) * 98,
    y: Math.sin(angle) * 98,
    path: `M ${point(134, angle - half)} A 134 134 0 0 1 ${point(134, angle + half)} L ${point(65, angle + half)} A 65 65 0 0 0 ${point(65, angle - half)} Z`,
  }
})

/** Gesture-rate updates stay outside React's render loop. */
export const RadialMenu = forwardRef<RadialMenuHandle, { onSelect?: (item: RadialMenuItem) => void }>(function RadialMenu({ onSelect }, ref) {
  const dwellRef = useRef<HTMLDivElement>(null)
  const dwellCircleRef = useRef<SVGCircleElement>(null)
  const dwellLabelRef = useRef<HTMLSpanElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const sectorRefs = useRef<Partial<Record<RadialMenuItem, SVGGElement | null>>>({})
  const labelRefs = useRef<Partial<Record<RadialMenuItem, HTMLButtonElement | null>>>({})
  const pointerRef = useRef<HTMLDivElement>(null)
  const titleRef = useRef<HTMLSpanElement>(null)
  const hintRef = useRef<HTMLSpanElement>(null)
  const confirmedUntilRef = useRef(0)
  const parentSizeRef = useRef({ width: 0, height: 0 })

  useImperativeHandle(ref, () => ({
    update(frame, isDark) {
      const dwell = dwellRef.current
      const menu = menuRef.current
      if (!dwell || !menu) return
      dwell.classList.toggle('is-dark', isDark)
      menu.classList.toggle('is-dark', isDark)

      const dwellInfo = frame.radialDwell && frame.radialDwell.progress > 0.03
        ? { ...frame.radialDwell, label: 'Hold for modes' }
        : frame.dwell?.kind === 'reset' && frame.dwell.progress > 0.03
          ? { ...frame.dwell, label: 'Hold to reset' }
          : null
      dwell.classList.toggle('is-visible', Boolean(dwellInfo))
      if (dwellInfo) {
        dwell.style.left = `${dwellInfo.anchor.x * 100}%`
        dwell.style.top = `${dwellInfo.anchor.y * 100}%`
        dwellCircleRef.current?.style.setProperty('stroke-dashoffset', String(RING_CIRCUMFERENCE * (1 - dwellInfo.progress)))
        if (dwellLabelRef.current) dwellLabelRef.current.textContent = dwellInfo.label
      }

      const radial = frame.radialMenu
      const now = performance.now()
      if (frame.radialSelected) {
        confirmedUntilRef.current = now + 240
        menu.classList.add('is-confirmed')
        if (titleRef.current) titleRef.current.textContent = ITEMS[frame.radialSelected].label
        if (hintRef.current) hintRef.current.textContent = 'Selected'
      }
      menu.classList.toggle('is-visible', Boolean(radial) || now < confirmedUntilRef.current)
      menu.setAttribute('aria-hidden', String(!radial))
      menu.inert = !radial
      if (!radial) {
        delete menu.dataset.open
        return
      }
      menu.classList.remove('is-confirmed')
      confirmedUntilRef.current = 0

      // Measure on opening, not every tracking frame. CSS contains the wheel on small stages.
      if (!menu.dataset.open) {
        const parent = menu.parentElement
        parentSizeRef.current = { width: parent?.clientWidth || 0, height: parent?.clientHeight || 0 }
      }
      menu.dataset.open = 'true'
      const { width, height } = parentSizeRef.current
      const size = Math.min(MENU_SIZE, Math.max(0, width - 24), Math.max(0, height - 76))
      const padding = size / 2 + 12
      const x = Math.max(padding, Math.min(width - padding, radial.anchor.x * width))
      const y = Math.max(padding, Math.min(height - padding - 32, radial.anchor.y * height))
      menu.style.left = `${x}px`
      menu.style.top = `${y}px`
      menu.style.setProperty('--cp-wheel-scale', String(size / MENU_SIZE))

      for (const item of RADIAL_MENU_ITEMS) {
        const hovered = radial.hovered === item
        sectorRefs.current[item]?.classList.toggle('is-hovered', hovered)
        labelRefs.current[item]?.classList.toggle('is-hovered', hovered)
      }
      if (titleRef.current) titleRef.current.textContent = radial.hovered ? ITEMS[radial.hovered].label : 'Choose mode'
      if (hintRef.current) hintRef.current.textContent = radial.hovered ? 'Pinch to select' : 'Move your hand'
      // Same screen-space mapping the gesture engine uses to pick a sector, so the cursor is the truth.
      const px = (radial.pointer.x - radial.anchor.x) * width
      const py = (radial.pointer.y - radial.anchor.y) * height
      const distance = Math.hypot(px, py)
      const maxRadius = 118 * (size / MENU_SIZE)
      const gain = distance > maxRadius ? maxRadius / distance : 1
      if (pointerRef.current) {
        pointerRef.current.style.transform = `translate(${(px * gain).toFixed(1)}px, ${(py * gain).toFixed(1)}px)`
      }
    },
  }), [])

  return (
    <>
      <div ref={dwellRef} className="cp-radial-dwell" aria-hidden="true">
        <svg width="60" height="60" viewBox="0 0 60 60">
          <circle className="cp-radial-dwell-track" cx="30" cy="30" r={RING_R} />
          <circle ref={dwellCircleRef} className="cp-radial-dwell-arc" cx="30" cy="30" r={RING_R}
            strokeDasharray={RING_CIRCUMFERENCE} strokeDashoffset={RING_CIRCUMFERENCE} />
        </svg>
        <Hand className="cp-dwell-hand" size={20} />
        <span ref={dwellLabelRef}>Hold for modes</span>
      </div>
      <div ref={menuRef} className="cp-radial-menu" role="group" aria-label="Palm options" aria-hidden="true">
        <div className="cp-radial-wheel">
          <svg className="cp-radial-segments" viewBox="0 0 280 280">
            {SECTORS.map(({ item, path }) => (
              <g key={item} ref={el => { sectorRefs.current[item] = el }} className="cp-radial-sector">
                <path d={path} />
              </g>
            ))}
          </svg>
          {SECTORS.map(({ item, x, y }) => {
            const { label, Icon } = ITEMS[item]
            return (
              <button type="button" key={item} ref={el => { labelRefs.current[item] = el }} className="cp-radial-label" onClick={() => onSelect?.(item)} aria-label={`${label} mode`}
                style={{ left: `calc(50% + ${x}px)`, top: `calc(50% + ${y}px)` }}>
                <Icon size={19} strokeWidth={1.65} />
                <span>{label}</span>
              </button>
            )
          })}
          <div className="cp-radial-center">
            <Hand size={21} strokeWidth={1.5} />
            <span ref={titleRef}>Choose mode</span>
            <span ref={hintRef} className="cp-radial-hint">Move your hand</span>
          </div>
          <div ref={pointerRef} className="cp-radial-pointer" />
        </div>
        <div className="cp-radial-help">Move to a mode · pinch to select</div>
      </div>
    </>
  )
})
