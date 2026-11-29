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

test('Direct manipulation responds to slow pinch movements above the jitter deadzone', () => {
  for (const mode of ['VIEW', 'SECTION', 'EXPLODE', 'INSPECT'] as const) {
    const engine = new GestureEngine({ secondaryMenus: false, directManipulation: true })
    const frameAt = (i: number) => {
      const hands = [makeHand({ x: .4 + i * .0006, y: .4 + i * .0006, pinching: true, pose: 'pinch' })]
      if (mode === 'EXPLODE') hands.push(makeHand({ id: 2, x: .7, y: .4, pinching: true, pose: 'pinch' }))
      return engine.update(snap(1000 + i * 16, ...hands), mode, .5, true)
    }
    frameAt(0)
    let total = 0
    for (let i = 1; i <= 60; i++) {
      const f = frameAt(i)
      total += Math.abs(f.rotateDelta?.x ?? f.sectionDragDeltaY ?? f.explodeDelta ?? f.inspectGrabDelta?.x ?? 0)
    }
    assert.ok(total > .01, `${mode} must respond to slow deliberate movement`)
  }
})

test('Direct gestures stop on release and tracking loss, without carrying movement into the next grab', () => {
  const engine = new GestureEngine({ secondaryMenus: false, directManipulation: true })
  const pinch = (x: number) => makeHand({ x, pinching: true, pose: 'pinch' })
  engine.update(snap(1000, pinch(.4)), 'VIEW', 0, false)
  assert.ok(engine.update(snap(1100, pinch(.45)), 'VIEW', 0, false).rotateDelta)
  const released = engine.update(snap(1116, makeHand({ x: .45 })), 'VIEW', 0, false)
  assert.equal(released.rotateDelta, null)
  assert.equal(released.clutchReleased, false)
  assert.equal(engine.update(snap(1132, pinch(.8)), 'VIEW', 0, false).rotateDelta, null)
  const lost = engine.update(snap(1150), 'VIEW', 0, false)
  assert.equal(lost.rotateDelta, null)
  assert.equal(lost.clutchReleased, false)
  assert.equal(engine.update(snap(1170, pinch(.2)), 'VIEW', 0, false).rotateDelta, null)
})

test('Slow two-hand zoom accumulates while bounded jitter stays still', () => {
  const engine = new GestureEngine({ secondaryMenus: false, directManipulation: true })
  const frameAt = (i: number, distance: number) => engine.update(snap(1000 + i * 16,
    makeHand({ id: 1, x: .5 - distance / 2, pinching: true }),
    makeHand({ id: 2, x: .5 + distance / 2, pinching: true })
  ), 'VIEW', 0, false)
  frameAt(0, .4)
  for (let i = 1; i <= 30; i++) {
    assert.equal(frameAt(i, .4 + (i % 2) * .0001).twoHand?.scaleFactor ?? 1, 1)
  }
  let scale = 1
  for (let i = 31; i <= 90; i++) scale *= frameAt(i, .4 + (i - 30) * .0003).twoHand?.scaleFactor ?? 1
  assert.ok(scale > 1.04, 'slow separation must zoom the model')
})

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
  assert.equal(f.radialSelected, 'SECTION')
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

test('Palm menu works with direct controls and does not move the model while choosing', () => {
  const engine = new GestureEngine({ secondaryMenus: true, directManipulation: true, fistsExplode: true })
  engine.update(snap(1000, makeHand()), 'VIEW', 0, false)
  const menu = engine.update(snap(1650, makeHand()), 'VIEW', 0, false)
  assert.equal(menu.action, 'radial_menu')
  const selected = engine.update(snap(1700, makeHand({ x: .6, y: .53, pinching: true, pose: 'pinch' })), 'VIEW', 0, false)
  assert.equal(selected.radialSelected, 'SECTION')
  assert.equal(selected.rotateDelta, null)
  assert.equal(engine.update(snap(1800, makeHand({ x: .7, pinching: true, pose: 'pinch' })), 'SECTION', 0, false).sectionDragDeltaY, null)
})

test('Two fists explode in every mode, reverse to assemble, and stop on release or loss', () => {
  for (const mode of ['VIEW', 'SECTION', 'INSPECT', 'EXPLODE'] as const) {
    const engine = new GestureEngine({ secondaryMenus: true, directManipulation: true, fistsExplode: true })
    const fists = (half: number) => [makeHand({ id: 1, x: .5 - half, pose: 'fist', palmFacing: false }), makeHand({ id: 2, x: .5 + half, pose: 'fist', palmFacing: false })]
    const first = engine.update(snap(1000, ...fists(.1)), mode, .5, false)
    assert.equal(first.action, 'explode')
    assert.equal(first.explodeDelta, null)
    const apart = engine.update(snap(1100, ...fists(.15)), mode, .5, false)
    assert.ok((apart.explodeDelta ?? 0) > 0)
    assert.equal(apart.twoHand, null)
    assert.equal(apart.rotateDelta, null)
    assert.ok((engine.update(snap(1200, ...fists(.1)), mode, .5, false).explodeDelta ?? 0) < 0)
    assert.equal(engine.update(snap(1216, makeHand()), mode, .5, false).explodeDelta, null)
    assert.equal(engine.update(snap(1232), mode, .5, false).explodeDelta, null)
    assert.equal(engine.update(snap(1250, ...fists(.3)), mode, .5, false).explodeDelta, null)
  }
})

test('Changing from fists to two pinches reanchors without a zoom jump', () => {
  const engine = new GestureEngine({ directManipulation: true, fistsExplode: true })
  const pair = (pose: PoseKind, half: number) => [1, 2].map((id) => makeHand({ id, x: .5 + (id === 1 ? -half : half), pose, pinching: pose === 'pinch', palmFacing: false }))
  engine.update(snap(1000, ...pair('fist', .1)), 'VIEW', 0, false)
  engine.update(snap(1100, ...pair('fist', .2)), 'VIEW', 0, false)
  const switched = engine.update(snap(1200, ...pair('pinch', .3)), 'VIEW', 0, false)
  assert.equal(switched.action, 'scale')
  assert.equal(switched.settling, true)
  assert.equal(switched.twoHand, null)
})

test('Every palm option commits the highlighted sector despite fingertip movement on tap', () => {
  const items = ['VIEW', 'SECTION', 'EXPLODE', 'INSPECT', 'RESET'] as const
  for (let i = 0; i < items.length; i++) {
    const engine = new GestureEngine({ secondaryMenus: true, directManipulation: true, fistsExplode: true })
    const palm = (x: number, y: number, pinching = false) => makeHand({ palmX:x, palmY:y, x: pinching ? .85 : x, y: pinching ? .85 : y, pose:pinching ? 'pinch' : 'open', pinching })
    engine.update(snap(1000, palm(.5,.5)), 'VIEW', .5, false)
    assert.ok(engine.update(snap(1650, palm(.5,.5)), 'VIEW', .5, false).radialMenu)
    const angle = -Math.PI / 2 + i * 2 * Math.PI / items.length
    const x = .5 + .1 * Math.cos(angle), y = .5 + .1 * Math.sin(angle)
    const preview = engine.update(snap(1700, palm(x,y)), 'VIEW', .5, false)
    assert.equal(preview.radialMenu?.hovered, items[i])
    const selected = engine.update(snap(1750, palm(x,y,true)), 'VIEW', .5, false)
    assert.equal(selected.radialSelected, items[i])
    const held = engine.update(snap(1800, palm(x,y,true)), 'SECTION', .5, false)
    assert.equal(held.sectionDragDeltaY, null)
    assert.equal(held.rotateDelta, null)
    assert.equal(held.radialSelected, null)
  }
})

test('On a wide stage, moving the palm toward the on-screen Explode sector selects Explode', () => {
  const aspect = 1246 / 766
  const engine = new GestureEngine({ secondaryMenus: true, directManipulation: true, fistsExplode: true })
  engine.setViewportAspect(aspect)
  const palm = (x: number, y: number, pinching = false) => makeHand({ palmX: x, palmY: y, x, y, pose: pinching ? 'pinch' : 'open', pinching })
  engine.update(snap(1000, palm(.5, .5)), 'VIEW', 0, false)
  assert.ok(engine.update(snap(1650, palm(.5, .5)), 'VIEW', 0, false).radialMenu)
  // Explode is drawn 144° clockwise from up. Move 100 px in that screen direction.
  const angle = -Math.PI / 2 + 2 * (2 * Math.PI / 5)
  const x = .5 + (100 * Math.cos(angle)) / 1246
  const y = .5 + (100 * Math.sin(angle)) / 766
  assert.equal(engine.update(snap(1700, palm(x, y)), 'VIEW', 0, false).radialMenu?.hovered, 'EXPLODE')
  assert.equal(engine.update(snap(1750, palm(x, y, true)), 'VIEW', 0, false).radialSelected, 'EXPLODE')
})

test('A tap that drifts the palm back into the hub still commits the recently highlighted option', () => {
  const engine = new GestureEngine({ secondaryMenus: true, directManipulation: true, fistsExplode: true })
  const palm = (x: number, y: number, pinching = false) => makeHand({ palmX: x, palmY: y, x, y, pose: pinching ? 'pinch' : 'open', pinching })
  engine.update(snap(1000, palm(.5, .5)), 'VIEW', 0, false)
  engine.update(snap(1650, palm(.5, .5)), 'VIEW', 0, false)
  const angle = -Math.PI / 2 + 2 * (2 * Math.PI / 5)
  assert.equal(engine.update(snap(1700, palm(.5 + .1 * Math.cos(angle), .5 + .1 * Math.sin(angle))), 'VIEW', 0, false).radialMenu?.hovered, 'EXPLODE')
  engine.update(snap(1750, palm(.51, .51)), 'VIEW', 0, false)
  assert.equal(engine.update(snap(1800, palm(.51, .51, true)), 'VIEW', 0, false).radialSelected, 'EXPLODE')
})
