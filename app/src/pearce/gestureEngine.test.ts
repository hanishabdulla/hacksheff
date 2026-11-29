import test from 'node:test'
import assert from 'node:assert/strict'
import { GestureEngine } from './gestureEngine'
import type { PoseKind, TrackedHand, TrackingSnapshot } from './types'

function makeHand(overrides: Partial<TrackedHand> = {}): TrackedHand {
  return {
    id: 1,
    x: 0.5,
    y: 0.5,
    vx: 0,
    vy: 0,
    pinchRatio: 0.85,
    pose: 'open',
    pinching: false,
    palmFacing: true,
    alpha: 1,
    present: true,
    side: 'right',
    ...overrides,
  }
}

function snap(timestamp: number, ...hands: TrackedHand[]): TrackingSnapshot {
  return {
    timestamp,
    hands,
    activeCount: hands.filter((h) => h.present).length,
    edges: { left: 0, right: 0, top: 0, bottom: 0 },
  }
}

test('GestureEngine never mutates model without active pinch (no two-fist explode, no unpinched section)', () => {
  const engine = new GestureEngine()

  // Two fists pulling apart in VIEW or EXPLODE mode must NOT explode
  let f = engine.update(
    snap(1000, makeHand({ id: 1, x: 0.35, pose: 'fist', palmFacing: false }), makeHand({ id: 2, x: 0.65, pose: 'fist', palmFacing: false })),
    'VIEW',
    0,
    false
  )
  assert.equal(f.explodeDelta, null)
  assert.notEqual(f.action, 'explode')

  f = engine.update(
    snap(1050, makeHand({ id: 1, x: 0.2, pose: 'fist', palmFacing: false }), makeHand({ id: 2, x: 0.8, pose: 'fist', palmFacing: false })),
    'EXPLODE',
    0,
    false
  )
  assert.equal(f.explodeDelta, null)

  // Unpinched pointing in SECTION mode must NOT emit section drag or modify model
  f = engine.update(
    snap(1100, makeHand({ id: 1, x: 0.5, y: 0.25, pose: 'point', palmFacing: false })),
    'SECTION',
    0,
    false
  )
  assert.equal(f.sectionDragDeltaY, null)
  assert.equal(f.rotateDelta, null)
})

test('Palm-facing 0.6s dwell opens radial menu; pinch selects hovered sector; fist/away cancels', () => {
  const engine = new GestureEngine()

  // Edge-on open palm (palmFacing: false) does NOT start dwell
  let f = engine.update(snap(1000, makeHand({ palmFacing: false })), 'VIEW', 0, false)
  assert.equal(f.radialDwell, null)

  // Palm-facing open hand held steady for 0.6s opens radial menu
  f = engine.update(snap(1000, makeHand({ x: 0.5, y: 0.5, palmFacing: true })), 'VIEW', 0, false)
  assert.ok(f.radialDwell)
  assert.equal(f.radialMenu, null)

  f = engine.update(snap(1300, makeHand({ x: 0.5, y: 0.5, palmFacing: true })), 'VIEW', 0, false)
  assert.ok(Math.abs((f.radialDwell?.progress ?? 0) - 0.5) < 0.02)

  f = engine.update(snap(1620, makeHand({ x: 0.5, y: 0.5, palmFacing: true })), 'VIEW', 0, false)
  assert.equal(f.action, 'radial_menu')
  assert.ok(f.radialMenu)

  // Move right-down toward EXPLODE sector (~+18deg / +54deg from top -> angle ~ 0.12*PI -> EXPLODE) and pinch
  f = engine.update(
    snap(1700, makeHand({ x: 0.6, y: 0.53, pose: 'open', palmFacing: true })),
    'VIEW',
    0,
    false
  )
  assert.equal(f.radialMenu?.hovered, 'SECTION')

  f = engine.update(
    snap(1750, makeHand({ x: 0.58, y: 0.60, pose: 'pinch', pinching: true, palmFacing: false })),
    'VIEW',
    0,
    false
  )
  assert.equal(f.radialSelected, 'EXPLODE')
  assert.equal(f.radialMenu, null)

  // Same pinch held on the next frame is suppressed so it does not immediately orbit
  f = engine.update(
    snap(1780, makeHand({ x: 0.62, y: 0.65, pose: 'pinch', pinching: true, palmFacing: false })),
    'EXPLODE',
    0,
    false
  )
  assert.equal(f.rotateDelta, null)

  // Re-open menu after cooldown and verify fist cancels without selecting
  f = engine.update(snap(2500, makeHand({ x: 0.5, y: 0.5, pose: 'open', palmFacing: true })), 'VIEW', 0, false)
  f = engine.update(snap(3120, makeHand({ x: 0.5, y: 0.5, pose: 'open', palmFacing: true })), 'VIEW', 0, false)
  assert.ok(f.radialMenu)
  f = engine.update(snap(3150, makeHand({ x: 0.5, y: 0.4, pose: 'fist', palmFacing: false })), 'VIEW', 0, false)
  assert.equal(f.radialMenu, null)
  assert.equal(f.radialSelected, null)
})

test('EXPLODE mode uses two-hand pinch pull apart; VIEW uses two-hand pinch scale', () => {
  const engine = new GestureEngine()

  // In EXPLODE mode, two-hand pinch drives explodeDelta (after 80ms settle)
  let f = engine.update(
    snap(
      1000,
      makeHand({ id: 1, x: 0.4, pose: 'pinch', pinching: true, side: 'left' }),
      makeHand({ id: 2, x: 0.6, pose: 'pinch', pinching: true, side: 'right' })
    ),
    'EXPLODE',
    0,
    false
  )
  assert.equal(f.action, 'explode')
  assert.equal(f.settling, true)
  assert.equal(f.explodeDelta, null)

  f = engine.update(
    snap(
      1100,
      makeHand({ id: 1, x: 0.3, pose: 'pinch', pinching: true, side: 'left' }),
      makeHand({ id: 2, x: 0.7, pose: 'pinch', pinching: true, side: 'right' })
    ),
    'EXPLODE',
    0.2,
    false
  )
  assert.equal(f.action, 'explode')
  assert.ok((f.explodeDelta ?? 0) > 0.4)
  assert.equal(f.twoHand, null)

  // In VIEW mode, two-hand pinch drives twoHand scale/pan/roll instead
  f = engine.update(
    snap(
      1200,
      makeHand({ id: 1, x: 0.35, pose: 'pinch', pinching: true, side: 'left' }),
      makeHand({ id: 2, x: 0.65, pose: 'pinch', pinching: true, side: 'right' })
    ),
    'VIEW',
    0.2,
    false
  )
  f = engine.update(
    snap(
      1300,
      makeHand({ id: 1, x: 0.3, pose: 'pinch', pinching: true, side: 'left' }),
      makeHand({ id: 2, x: 0.7, pose: 'pinch', pinching: true, side: 'right' })
    ),
    'VIEW',
    0.2,
    false
  )
  assert.equal(f.action, 'scale')
  assert.ok((f.twoHand?.scaleFactor ?? 1) > 1.2)
  assert.equal(f.explodeDelta, null)
})

test('Tracking loss freezes immediately without inertia; deliberate release allows flick; new grab re-anchors', () => {
  const engine = new GestureEngine()

  // Start pinch orbit
  let f = engine.update(
    snap(1000, makeHand({ id: 1, x: 0.5, y: 0.5, pose: 'pinch', pinching: true })),
    'VIEW',
    0,
    false
  )
  assert.equal(f.clutchStarted, true)
  assert.equal(f.settling, true)

  // Move after 80ms settle
  f = engine.update(
    snap(1100, makeHand({ id: 1, x: 0.6, y: 0.5, pose: 'pinch', pinching: true, vx: 1.0 })),
    'VIEW',
    0,
    false
  )
  assert.ok((f.rotateDelta?.x ?? 0) > 0.05)

  // Tracking loss (0 hands) -> must freeze immediately (clutchReleased MUST be false!)
  f = engine.update(snap(1120), 'VIEW', 0, false)
  assert.equal(f.clutchReleased, false)
  assert.equal(f.rotateDelta, null)
  assert.equal(f.action, 'idle')

  // Hand reappears far away pinching -> re-anchors with clutchStarted + settling (NO jump delta!)
  f = engine.update(
    snap(1140, makeHand({ id: 2, x: 0.2, y: 0.8, pose: 'pinch', pinching: true })),
    'VIEW',
    0,
    false
  )
  assert.equal(f.clutchStarted, true)
  assert.equal(f.settling, true)
  assert.equal(f.rotateDelta, null)

  // Deliberate un-pinch after movement -> clutchReleased = true (flick-to-spin)
  f = engine.update(
    snap(1240, makeHand({ id: 2, x: 0.3, y: 0.8, pose: 'pinch', pinching: true, vx: 1.2 })),
    'VIEW',
    0,
    false
  )
  f = engine.update(
    snap(1260, makeHand({ id: 2, x: 0.3, y: 0.8, pose: 'open', pinching: false })),
    'VIEW',
    0,
    false
  )
  assert.equal(f.clutchReleased, true)
})

test('SECTION mode slices only on active pinch drag', () => {
  const engine = new GestureEngine()

  let f = engine.update(
    snap(1000, makeHand({ id: 1, x: 0.5, y: 0.3, pose: 'pinch', pinching: true })),
    'SECTION',
    0,
    false
  )
  assert.equal(f.action, 'section')
  assert.equal(f.settling, true)

  f = engine.update(
    snap(1100, makeHand({ id: 1, x: 0.5, y: 0.45, pose: 'pinch', pinching: true })),
    'SECTION',
    0,
    false
  )
  assert.ok(Math.abs((f.sectionDragDeltaY ?? 0) - 0.15) < 1e-6)

  // Release -> no more drag
  f = engine.update(
    snap(1130, makeHand({ id: 1, x: 0.5, y: 0.7, pose: 'open' as PoseKind, pinching: false })),
    'SECTION',
    0,
    false
  )
  assert.equal(f.sectionDragDeltaY, null)
})

test('Both palms open facing camera for 1.0s triggers reset without pinch', () => {
  const engine = new GestureEngine()

  let f = engine.update(
    snap(
      1000,
      makeHand({ id: 1, x: 0.35, y: 0.5, pose: 'open', pinching: false, palmFacing: true, side: 'left' }),
      makeHand({ id: 2, x: 0.65, y: 0.5, pose: 'open', pinching: false, palmFacing: true, side: 'right' })
    ),
    'VIEW',
    0,
    false
  )
  assert.equal(f.action, 'dwell')
  assert.equal(f.dwell?.kind, 'reset')
  assert.equal(f.resetTriggered, false)

  f = engine.update(
    snap(
      1520,
      makeHand({ id: 1, x: 0.35, y: 0.5, pose: 'open', pinching: false, palmFacing: true, side: 'left' }),
      makeHand({ id: 2, x: 0.65, y: 0.5, pose: 'open', pinching: false, palmFacing: true, side: 'right' })
    ),
    'VIEW',
    0,
    false
  )
  assert.equal(f.dwell?.kind, 'reset')
  assert.ok(f.dwell && f.dwell.progress >= 0.5)
  assert.equal(f.resetTriggered, false)

  f = engine.update(
    snap(
      2050,
      makeHand({ id: 1, x: 0.35, y: 0.5, pose: 'open', pinching: false, palmFacing: true, side: 'left' }),
      makeHand({ id: 2, x: 0.65, y: 0.5, pose: 'open', pinching: false, palmFacing: true, side: 'right' })
    ),
    'VIEW',
    0,
    false
  )
  assert.equal(f.resetTriggered, true)
})
