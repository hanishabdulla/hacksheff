import type {
  ActiveAction,
  GestureFrame,
  InteractionMode,
  RadialMenuItem,
  TrackedHand,
  TrackingSnapshot,
  Vec2,
} from './types'

const SETTLE_MS = 80
const DEADZONE = 0.0018
const RADIAL_DWELL_MS = 600
const RESET_DWELL_MS = 1000
const RADIAL_COOLDOWN_MS = 650
const RADIAL_DWELL_MOVE_MAX = 0.065
const RADIAL_INNER_DEADZONE = 0.04
const RADIAL_CANCEL_RADIUS = 0.34
const DWELL_MAX_SPEED = 0.22
// A brief wobble back toward the hub while tapping must not drop the previewed choice.
const RADIAL_HOVER_GRACE_MS = 450

export const RADIAL_MENU_ITEMS: readonly RadialMenuItem[] = [
  'VIEW',
  'SECTION',
  'EXPLODE',
  'INSPECT',
  'RESET',
]

function menuPoint(hand: TrackedHand): Vec2 {
  return { x: hand.palmX ?? hand.x, y: hand.palmY ?? hand.y }
}

function unwrapAngleDelta(prev: number, curr: number): number {
  let d = curr - prev
  while (d > Math.PI) d -= Math.PI * 2
  while (d < -Math.PI) d += Math.PI * 2
  return d
}

export function sectorForRadialOffset(dx: number, dy: number): RadialMenuItem | null {
  const dist = Math.hypot(dx, dy)
  if (dist < RADIAL_INNER_DEADZONE || dist > RADIAL_CANCEL_RADIUS) return null
  const angle = Math.atan2(dy, dx)
  // Clockwise from straight up (-PI/2) across 5 equal 72-degree sectors
  const normalized = (angle + Math.PI / 2 + Math.PI * 2) % (Math.PI * 2)
  const sectorSize = (Math.PI * 2) / RADIAL_MENU_ITEMS.length
  const idx = Math.floor((normalized + sectorSize * 0.5) / sectorSize) % RADIAL_MENU_ITEMS.length
  return RADIAL_MENU_ITEMS[idx]
}

export class GestureEngine {
  private secondaryMenus: boolean
  private readonly directManipulation: boolean
  private readonly fistsExplode: boolean

  constructor(options: { secondaryMenus?: boolean; directManipulation?: boolean; fistsExplode?: boolean } = {}) {
    // Hosts can choose gesture menus and the two-fist assembly shortcut.
    this.secondaryMenus = options.secondaryMenus ?? true
    this.directManipulation = options.directManipulation ?? false
    this.fistsExplode = options.fistsExplode ?? false
  }

  /** Stage width / height, so menu directions match what the user sees on screen. */
  setViewportAspect(aspect: number): void {
    if (Number.isFinite(aspect) && aspect > 0.2 && aspect < 5) this.viewportAspect = aspect
  }

  private viewportAspect = 1

  setSecondaryMenusEnabled(enabled: boolean): void {
    this.secondaryMenus = enabled
    this.reset()
  }

  private movement(dx: number, dy: number): Vec2 {
    const length = Math.hypot(dx, dy)
    const scale = this.directManipulation && length > 0.08 ? 0.08 / length : 1
    return { x: dx * scale, y: dy * scale }
  }

  private rotateHandId: number | null = null
  private rotateStartMs = 0
  private rotateLastX = 0
  private rotateLastY = 0

  private twoHandAId: number | null = null
  private twoHandBId: number | null = null
  private twoHandMode: 'scale' | 'explode' | null = null
  private twoHandGrip: 'pinch' | 'fist' | null = null
  private twoHandStartMs = 0
  private twoHandInitialDist = 0.2
  private twoHandPrevDist = 0.2
  private twoHandPrevMidX = 0.5
  private twoHandPrevMidY = 0.5
  private twoHandPrevAngle = 0

  private sectionHandId: number | null = null
  private sectionStartMs = 0
  private sectionLastY = 0

  private inspectGrabHandId: number | null = null
  private inspectGrabStartMs = 0
  private inspectGrabLastX = 0
  private inspectGrabLastY = 0

  private radialDwellHandId: number | null = null
  private radialDwellStartMs = 0
  private radialDwellAnchor: Vec2 = { x: 0.5, y: 0.5 }
  private resetDwellStartMs: number | null = null
  private resetDwellAnchor: Vec2 = { x: 0.5, y: 0.5 }
  private radialMenu: {
    handId: number
    anchor: Vec2
    hovered: RadialMenuItem | null
    hoveredAtMs: number
  } | null = null
  private radialCooldownUntilMs = 0

  private readonly suppressedPinchIds = new Set<number>()
  private readonly byId = new Map<number, TrackedHand>()
  private readonly presentHands: TrackedHand[] = []
  private readonly pinchingHands: TrackedHand[] = []
  private readonly pointingHands: TrackedHand[] = []
  private readonly openHands: TrackedHand[] = []
  private readonly fists: TrackedHand[] = []

  reset(): void {
    this.rotateHandId = null
    this.twoHandAId = null
    this.twoHandBId = null
    this.twoHandMode = null
    this.sectionHandId = null
    this.inspectGrabHandId = null
    this.radialDwellHandId = null
    this.resetDwellStartMs = null
    this.radialMenu = null
    this.suppressedPinchIds.clear()
  }

  update(
    snapshot: TrackingSnapshot,
    mode: InteractionMode,
    currentExplodeFactor: number,
    hasHoveredPart: boolean
  ): GestureFrame {
    const now = snapshot.timestamp
    this.byId.clear()
    this.presentHands.length = 0
    this.pinchingHands.length = 0
    this.pointingHands.length = 0
    this.openHands.length = 0
    this.fists.length = 0

    for (let i = 0; i < snapshot.hands.length; i++) {
      const h = snapshot.hands[i]
      // Tracker already applies hand-size-normalised pinch hysteresis and OneEuro smoothing.
      // Ignore fading/invalid tracks instead of transforming from uncertain landmarks.
      if (!h.present || h.alpha < 0.55 || !Number.isFinite(h.x) || !Number.isFinite(h.y)) continue
      this.byId.set(h.id, h)
      this.presentHands.push(h)
      if (h.pose === 'fist') this.fists.push(h)
      if (!h.pinching) {
        this.suppressedPinchIds.delete(h.id)
      }
      if (h.pinching && !this.suppressedPinchIds.has(h.id)) {
        this.pinchingHands.push(h)
      } else if (h.pose === 'point' && !h.pinching) {
        this.pointingHands.push(h)
      } else if (h.pose === 'open' && !h.pinching) {
        this.openHands.push(h)
      }
    }

    for (const id of this.suppressedPinchIds) {
      if (!this.byId.has(id)) this.suppressedPinchIds.delete(id)
    }

    if (this.pinchingHands.length > 1) {
      this.pinchingHands.sort((a, b) => a.x - b.x)
    }

    const frame: GestureFrame = {
      action: 'idle',
      rotateDelta: null,
      rotateSpeed: 0,
      clutchStarted: false,
      clutchReleased: false,
      settling: false,
      twoHand: null,
      explodeDelta: null,
      sectionDragDeltaY: null,
      pointer: null,
      inspectGrabbing: false,
      inspectGrabDelta: null,
      dwell: null,
      radialDwell: null,
      radialMenu: null,
      radialSelected: null,
      cycleModeTriggered: false,
      resetTriggered: false,
      connector: null,
    }

    // 1. Active Radial Menu state machine (blocks model mutation while open)
    if (this.secondaryMenus && this.radialMenu) {
      this.clearAllGrabs(frame, false)
      const menu = this.radialMenu
      const tracked =
        this.presentHands.length === 1 && this.presentHands[0].id === menu.handId
          ? this.presentHands[0]
          : null

      if (!tracked || (tracked.pose === 'fist' && !tracked.pinching)) {
        this.radialMenu = null
        return frame
      }

      const point = menuPoint(tracked)
      // Normalised x spans the stage width, y its height: compare directions in screen space.
      const dx = (point.x - menu.anchor.x) * this.viewportAspect
      const dy = point.y - menu.anchor.y
      const dist = Math.hypot(dx, dy)
      if (dist > RADIAL_CANCEL_RADIUS) {
        this.radialMenu = null
        this.radialCooldownUntilMs = now + 250
        return frame
      }

      const live = sectorForRadialOffset(dx, dy)
      const recent = menu.hovered !== null && now - menu.hoveredAtMs <= RADIAL_HOVER_GRACE_MS
      const hovered = live ?? (recent ? menu.hovered : null)
      if (tracked.pinching) {
        // Commit the previewed choice; closing fingers must not change the target.
        const selected = (recent ? menu.hovered : null) ?? hovered
        if (selected !== null) {
          frame.radialSelected = selected
        }
        this.radialMenu = null
        this.radialCooldownUntilMs = now + RADIAL_COOLDOWN_MS
        this.suppressedPinchIds.add(tracked.id)
        return frame
      }

      if (tracked.pose !== 'open' && tracked.pose !== 'point') {
        this.radialMenu = null
        return frame
      }

      if (live !== null) menu.hoveredAtMs = now
      menu.hovered = hovered
      frame.action = 'radial_menu'
      frame.radialMenu = {
        anchor: menu.anchor,
        pointer: point,
        hovered,
      }
      return frame
    }

    // Two fists always control assembly spacing; two pinches retain mode-specific zoom.
    const fistPair = this.fistsExplode && this.fists.length === 2
    if (fistPair || (this.pinchingHands.length >= 2 && (mode === 'VIEW' || mode === 'EXPLODE'))) {
      this.clearRotate(frame, false)
      this.clearSection()
      this.clearInspectGrab()
      this.radialDwellHandId = null

      const pair = fistPair ? this.fists : this.pinchingHands
      pair.sort((a, b) => a.id - b.id)
      const a = pair[0]
      const b = pair[1]
      const dist = Math.max(Math.hypot(b.x - a.x, b.y - a.y), 0.03)
      const midX = (a.x + b.x) * 0.5
      const midY = (a.y + b.y) * 0.5
      const angle = Math.atan2(b.y - a.y, b.x - a.x)
      const desiredTwoMode: 'scale' | 'explode' = fistPair || mode === 'EXPLODE' ? 'explode' : 'scale'
      const grip = fistPair ? 'fist' : 'pinch'

      if (
        this.twoHandAId !== a.id ||
        this.twoHandBId !== b.id ||
        this.twoHandMode !== desiredTwoMode || this.twoHandGrip !== grip
      ) {
        this.twoHandAId = a.id
        this.twoHandBId = b.id
        this.twoHandMode = desiredTwoMode
        this.twoHandGrip = grip
        this.twoHandStartMs = now
        this.twoHandInitialDist = dist
        this.twoHandPrevDist = dist
        this.twoHandPrevMidX = midX
        this.twoHandPrevMidY = midY
        this.twoHandPrevAngle = angle
        frame.clutchStarted = true
        frame.settling = true
      } else {
        const settling = now - this.twoHandStartMs < SETTLE_MS
        frame.settling = settling
        if (!settling) {
          if (desiredTwoMode === 'explode') {
            const delta = dist - this.twoHandPrevDist
            if (Math.abs(delta) > DEADZONE) {
              frame.explodeDelta = this.directManipulation ? Math.max(-0.12, Math.min(0.12, delta * 2.8)) : delta * 2.8
            }
          } else {
            const scaleFactor = dist / this.twoHandPrevDist
            const dx = midX - this.twoHandPrevMidX
            const dy = midY - this.twoHandPrevMidY
            const rollDelta = unwrapAngleDelta(this.twoHandPrevAngle, angle)
            frame.twoHand = {
              scaleFactor: Math.abs(scaleFactor - 1) > 0.002 ? (this.directManipulation ? Math.max(0.92, Math.min(1.08, scaleFactor)) : scaleFactor) : 1,
              panDelta: {
                x: !this.directManipulation && Math.abs(dx) > DEADZONE ? dx : 0,
                y: !this.directManipulation && Math.abs(dy) > DEADZONE ? dy : 0,
              },
              rollDelta: !this.directManipulation && Math.abs(rollDelta) > 0.003 ? rollDelta : 0,
              totalScaleRatio: dist / this.twoHandInitialDist,
            }
          }
        }
        // Keep unconsumed movement so slow deliberate motion can cross the deadzone.
        if (!this.directManipulation || settling || frame.explodeDelta !== null || (frame.twoHand?.scaleFactor ?? 1) !== 1) {
          this.twoHandPrevDist = dist
        }
        this.twoHandPrevMidX = midX
        this.twoHandPrevMidY = midY
        this.twoHandPrevAngle = angle
      }

      if (desiredTwoMode === 'explode') {
        const pct = Math.round(Math.max(0, Math.min(1, currentExplodeFactor)) * 100)
        frame.action = 'explode'
        frame.connector = {
          a: { x: a.x, y: a.y },
          b: { x: b.x, y: b.y },
          label: `Explode ${pct}%`,
        }
      } else {
        const ratio = dist / this.twoHandInitialDist
        frame.action = 'scale'
        frame.connector = {
          a: { x: a.x, y: a.y },
          b: { x: b.x, y: b.y },
          label: `${ratio.toFixed(2)}×`,
        }
      }
      return frame
    } else if (this.twoHandAId !== null) {
      // Freeze immediately on release or tracking loss
      this.clearTwoHand()
    }

    // 3. Mode-specific single-hand pinch / hover interactions
    if (mode === 'SECTION') {
      this.clearRotate(frame, false)
      this.clearInspectGrab()

      if (this.pinchingHands.length === 1) {
        this.radialDwellHandId = null
        const h = this.pinchingHands[0]
        frame.pointer = { x: h.x, y: h.y }
        frame.action = 'section'

        if (this.sectionHandId !== h.id) {
          this.sectionHandId = h.id
          this.sectionStartMs = now
          this.sectionLastY = h.y
          frame.clutchStarted = true
          frame.settling = true
        } else {
          const settling = now - this.sectionStartMs < SETTLE_MS
          frame.settling = settling
          const dy = h.y - this.sectionLastY
          if (!settling && Math.abs(dy) > DEADZONE) {
            frame.sectionDragDeltaY = this.directManipulation ? Math.max(-0.06, Math.min(0.06, dy)) : dy
          }
          if (!this.directManipulation || settling || frame.sectionDragDeltaY !== null) {
            this.sectionLastY = h.y
          }
        }
        return frame
      } else {
        this.clearSection()
      }
    } else {
      this.clearSection()
    }

    if (mode === 'INSPECT') {
      if (this.inspectGrabHandId !== null) {
        const gh = this.byId.get(this.inspectGrabHandId)
        if (gh && gh.pinching && !this.suppressedPinchIds.has(gh.id)) {
          this.radialDwellHandId = null
          const settling = now - this.inspectGrabStartMs < SETTLE_MS
          frame.settling = settling
          frame.inspectGrabbing = true
          frame.action = 'inspect_grab'
          frame.pointer = { x: gh.x, y: gh.y }
          if (!settling) {
            const dx = gh.x - this.inspectGrabLastX
            const dy = gh.y - this.inspectGrabLastY
            if (Math.hypot(dx, dy) > DEADZONE) frame.inspectGrabDelta = this.movement(dx, dy)
          }
          if (!this.directManipulation || settling || frame.inspectGrabDelta !== null) {
            this.inspectGrabLastX = gh.x
            this.inspectGrabLastY = gh.y
          }
          return frame
        }
        // Freeze immediately on tracking loss or release
        this.clearInspectGrab()
      }

      if (this.pinchingHands.length === 1 && hasHoveredPart) {
        this.radialDwellHandId = null
        this.clearRotate(frame, false)
        const gh = this.pinchingHands[0]
        this.inspectGrabHandId = gh.id
        this.inspectGrabStartMs = now
        this.inspectGrabLastX = gh.x
        this.inspectGrabLastY = gh.y
        frame.inspectGrabbing = true
        frame.action = 'inspect_grab'
        frame.pointer = { x: gh.x, y: gh.y }
        frame.clutchStarted = true
        frame.settling = true
        return frame
      }

      const hoverHand =
        this.pointingHands[0] ?? (this.pinchingHands.length === 0 ? this.openHands[0] : null)
      if (hoverHand && hoverHand.pose === 'point') {
        frame.pointer = { x: hoverHand.x, y: hoverHand.y }
        frame.action = 'inspect_hover'
      }
    } else {
      this.clearInspectGrab()
    }

    // Only View owns one-hand rotation. Release is a stop in direct manipulation mode.
    if (mode === 'VIEW' && this.pinchingHands.length === 1) {
      this.radialDwellHandId = null
      const h = this.pinchingHands[0]

      if (this.rotateHandId !== h.id) {
        this.rotateHandId = h.id
        this.rotateStartMs = now
        this.rotateLastX = h.x
        this.rotateLastY = h.y
        frame.clutchStarted = true
        frame.settling = true
      } else {
        const settling = now - this.rotateStartMs < SETTLE_MS
        frame.settling = settling
        if (!settling) {
          const dx = h.x - this.rotateLastX
          const dy = h.y - this.rotateLastY
          if (Math.hypot(dx, dy) > DEADZONE) {
            if (this.directManipulation && Math.hypot(dx, dy) > 0.24) {
              // A discontinuous detection/reacquisition re-anchors instead of jumping.
              this.rotateStartMs = now; frame.settling = true
            } else {
              frame.rotateDelta = this.movement(dx, dy)
              frame.rotateSpeed = this.directManipulation ? Math.min(0.6, Math.hypot(h.vx, h.vy)) : Math.hypot(h.vx, h.vy)
            }
          }
        }
        if (!this.directManipulation || frame.settling || frame.rotateDelta !== null) {
          this.rotateLastX = h.x
          this.rotateLastY = h.y
        }
      }

      frame.action = 'rotate'
      return frame
    } else if (this.rotateHandId !== null) {
      const tracked = this.byId.get(this.rotateHandId)
      if (tracked && !tracked.pinching) {
        // Deliberate un-pinch: allow flick-to-spin inertia
        this.clearRotate(frame, !this.directManipulation)
      } else {
        // Tracking lost (or suppressed): freeze immediately without phantom inertia
        this.clearRotate(frame, false)
      }
    }

    // 5. Both palms open facing camera for 1.0s triggers safe reset
    if (
      this.secondaryMenus && !this.directManipulation && now >= this.radialCooldownUntilMs &&
      this.presentHands.length === 2 &&
      this.openHands.length === 2 &&
      this.pinchingHands.length === 0
    ) {
      const a = this.openHands[0]
      const b = this.openHands[1]
      const stillA = Math.hypot(a.vx, a.vy) < DWELL_MAX_SPEED
      const stillB = Math.hypot(b.vx, b.vy) < DWELL_MAX_SPEED
      if (a.palmFacing && b.palmFacing && stillA && stillB) {
        const midX = (a.x + b.x) * 0.5
        const midY = (a.y + b.y) * 0.5
        if (
          this.resetDwellStartMs === null ||
          Math.hypot(midX - this.resetDwellAnchor.x, midY - this.resetDwellAnchor.y) >
            RADIAL_DWELL_MOVE_MAX
        ) {
          this.resetDwellStartMs = now
          this.resetDwellAnchor = { x: midX, y: midY }
        }
        const progress = Math.min(1, (now - this.resetDwellStartMs) / RESET_DWELL_MS)
        if (progress >= 1) {
          this.resetDwellStartMs = null
          this.radialCooldownUntilMs = now + RADIAL_COOLDOWN_MS
          frame.resetTriggered = true
          return frame
        }
        frame.action = 'dwell'
        frame.dwell = { kind: 'reset', progress, anchor: this.resetDwellAnchor }
        this.radialDwellHandId = null
        return frame
      }
    }
    this.resetDwellStartMs = null

    // 6. Single palm-facing 0.6s dwell to open radial mode menu (VIEW, SECTION, EXPLODE, INSPECT, RESET)
    if (
      this.secondaryMenus && now >= this.radialCooldownUntilMs &&
      this.presentHands.length === 1 &&
      this.openHands.length === 1 &&
      this.pinchingHands.length === 0
    ) {
      const h = this.openHands[0]
      const point = menuPoint(h)
      const still = Math.hypot(h.vx, h.vy) < DWELL_MAX_SPEED
      if (h.palmFacing && still) {
        if (this.radialDwellHandId !== h.id) {
          this.radialDwellHandId = h.id
          this.radialDwellStartMs = now
          this.radialDwellAnchor = point
        } else if (
          Math.hypot(point.x - this.radialDwellAnchor.x, point.y - this.radialDwellAnchor.y) >
          RADIAL_DWELL_MOVE_MAX
        ) {
          this.radialDwellStartMs = now
          this.radialDwellAnchor = point
        }

        const progress = Math.min(1, (now - this.radialDwellStartMs) / RADIAL_DWELL_MS)
        if (progress >= 1) {
          this.radialDwellHandId = null
          this.radialMenu = {
            handId: h.id,
            anchor: { ...this.radialDwellAnchor },
            hovered: null,
            hoveredAtMs: 0,
          }
          frame.action = 'radial_menu'
          frame.radialMenu = {
            anchor: this.radialMenu.anchor,
            pointer: point,
            hovered: null,
          }
          return frame
        }

        frame.action = 'dwell'
        frame.radialDwell = { progress, anchor: this.radialDwellAnchor }
        return frame
      }
    }

    this.radialDwellHandId = null
    return frame
  }

  private clearAllGrabs(frame: GestureFrame, deliberateRelease: boolean): void {
    this.clearRotate(frame, deliberateRelease)
    this.clearTwoHand()
    this.clearSection()
    this.clearInspectGrab()
    this.radialDwellHandId = null
    this.resetDwellStartMs = null
  }

  private clearRotate(frame: GestureFrame, deliberateRelease = false): void {
    if (this.rotateHandId !== null) {
      if (deliberateRelease) frame.clutchReleased = true
      this.rotateHandId = null
    }
  }

  private clearTwoHand(): void {
    this.twoHandAId = null
    this.twoHandBId = null
    this.twoHandMode = null
    this.twoHandGrip = null
  }

  private clearSection(): void {
    this.sectionHandId = null
  }

  private clearInspectGrab(): void {
    this.inspectGrabHandId = null
  }
}

export function actionLabel(action: ActiveAction, mode: InteractionMode): string {
  switch (action) {
    case 'rotate':
      return mode === 'VIEW' ? 'Orbiting' : `${mode} · Orbiting`
    case 'scale':
      return 'Zooming'
    case 'explode':
      return 'Exploding assembly'
    case 'section':
      return 'Pinch-dragging slice'
    case 'inspect_hover':
      return 'Pointing at part'
    case 'inspect_grab':
      return 'Moving part'
    case 'dwell':
      return 'Hold palm steady for menu…'
    case 'radial_menu':
      return 'Move to mode & pinch to select'
    default:
      if (mode === 'SECTION') return 'Pinch & drag vertically to slice'
      if (mode === 'EXPLODE') return 'Close both fists & pull apart · bring together to assemble'
      if (mode === 'INSPECT') return 'Point at a part, then pinch to pull'
      return 'Palm for options · pinch to rotate · two fists to explode'
  }
}
