import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createPendulumScene } from '../worlds/examples'
import { createGearScene, createPendulumReference, createSpringScene } from './examples'
import { createSimulationRuntime } from './runtime'
import { normalizeScene, validateScientificScene } from './validation'
import { applyParameter, mergeUserParameters, readParameterValue } from './parameters'
const clone = <T>(v: T): T => structuredClone(v)
const close = (a: number, b: number, tolerance = 1e-6) =>
  assert.ok(Math.abs(a - b) < tolerance, `${a} differs from ${b}`)

test('legacy scenes migrate as copies and preserve supported authored geometry, colors, IDs and units', () => {
  const old = createPendulumScene(true),
    saved = JSON.stringify(old),
    scene = normalizeScene(old)
  assert.equal(scene.version, 2)
  assert.equal(scene.family, 'pendulum')
  assert.equal(scene.id, old.id)
  assert.deepEqual(
    scene.objects.map((o) => o.id),
    old.objects.map((o) => o.id)
  )
  for (const oldObject of old.objects) {
    const o = scene.objects.find((o) => o.id === oldObject.id)!
    oldObject.position.forEach((p, i) => close(p, o.position[i]))
    if (oldObject.kind === 'bob') assert.equal(o.kind === 'bob' && o.color, oldObject.color)
  }
  assert.equal(JSON.stringify(old), saved)
  assert.ok(scene.parameters.every((p) => p.value === readParameterValue(scene, p)))
  const older = clone(old)
  older.connections[0].length = 1.8
  const migrated = normalizeScene(older)
  const a = migrated.objects.find((o) => o.id === 'anchor')!,
    b = migrated.objects.find((o) => o.id === 'bob-1')!
  close(Math.hypot(b.position[0] - a.position[0], b.position[1] - a.position[1]), 1.8)
})
test('malformed, executable, wrong-unit, unsupported or contradictory parameter bindings are rejected', () => {
  const base = createPendulumReference()
  for (const patch of [
    { property: 'eval' },
    { property: 'mass', targetId: 'anchor' },
    { unit: 'seconds' },
    { control: 'toggle', value: true },
    { min: -100 },
    { max: Infinity },
    { step: 0 },
    { value: NaN },
    { value: 1000 },
    { min: 15, max: 10 },
    { onChange: 'alert(1)' },
    { id: 'constructor' },
  ]) {
    const scene = clone(base)
    Object.assign(scene.parameters[0], patch)
    assert.throws(() => validateScientificScene(scene), /Invalid/)
  }
  const scene = createGearScene()
  scene.parameters.push({
    id: 'direction',
    targetId: 'driver',
    property: 'direction',
    control: 'select',
    label: 'Direction',
    value: 'execute()',
    options: [{ label: 'Bad', value: 'execute()' }],
  })
  assert.throws(() => validateScientificScene(scene), /select/)
  const duplicate = clone(base)
  duplicate.parameters.push({ ...duplicate.parameters[0], id: 'duplicate' })
  assert.throws(() => validateScientificScene(duplicate), /duplicate property/)
  const readOnly = clone(base)
  readOnly.parameters.push({
    id: 'energy-control',
    property: 'totalEnergy',
    label: 'Energy',
    control: 'number',
    unit: 'J',
    value: 1,
  })
  assert.throws(() => validateScientificScene(readOnly), /unsupported/)
})
test('rounded initial-angle coordinates are canonicalized without accepting contradictory angles or other quantities', () => {
  const source = createPendulumReference(),
    anchor = source.objects.find((o) => o.kind === 'anchor')!,
    bob = source.objects.find((o) => o.kind === 'bob')!,
    link = source.connections[0]
  anchor.position = [0, 0, 0]
  bob.position = [0.388, -1.449, 0]
  assert.ok(link.kind === 'rod' || link.kind === 'rope')
  link.length = 1.5
  source.parameters = [
    {
      id: 'angle',
      label: 'Initial angle',
      targetId: bob.id,
      property: 'initialAngle',
      control: 'slider',
      unit: '°',
      value: 15,
      min: -90,
      max: 90,
      step: 1,
    },
  ]
  const validated = validateScientificScene(source),
    angle = validated.parameters[0]
  assert.equal(angle.value, readParameterValue(validated, angle))
  close(angle.value as number, 15, 0.1)
  assert.equal(source.parameters[0].value, 15, 'validation must not mutate its input')
  const mismatch = clone(source)
  mismatch.parameters[0].value = 15.2
  assert.throws(() => validateScientificScene(mismatch), /physical binding/)
  const mass = createPendulumReference()
  mass.parameters.find((p) => p.property === 'mass')!.value = 1.001
  assert.throws(() => validateScientificScene(mass), /physical binding/)
})
test('gear mesh validation rejects unrelated centres, mismatched teeth modules, independent speeds, branches with two drivers and loops', () => {
  const unrelated = createGearScene()
  unrelated.objects[1].position[0] = 3
  assert.throws(() => validateScientificScene(unrelated), /pitch circles/)
  const module = createGearScene()
  if (module.objects[1].kind === 'gear') module.objects[1].teeth = 31
  assert.throws(() => validateScientificScene(module), /module/)
  const speed = createGearScene()
  if (speed.objects[1].kind === 'gear') speed.objects[1].rpm = 8
  assert.throws(() => validateScientificScene(speed), /computed/)
  const drivers = createGearScene()
  if (drivers.objects[1].kind === 'gear') drivers.objects[1].driver = true
  assert.throws(() => validateScientificScene(drivers), /exactly one driver/)
  const duplicate = createGearScene()
  duplicate.connections.push({ ...duplicate.connections[0], id: 'same-mesh' })
  assert.throws(() => validateScientificScene(duplicate), /duplicate mesh/)
  const planes = createGearScene()
  planes.objects[1].position[2] = 0.2
  assert.throws(() => validateScientificScene(planes), /coplanar/)
  const cycle = createGearScene(3)
  cycle.connections.push({ id: 'closed-loop', kind: 'mesh', from: 'idler-output', to: 'driver' })
  assert.throws(() => validateScientificScene(cycle), /pitch circles|closed gear/)
})
test('gear speed is deterministic, ideal tooth ratios reverse adjacent directions and an idler restores input direction', () => {
  const scene = createGearScene(3)
  scene.measurements.push({
    id: 'third-rpm',
    targetId: 'idler-output',
    label: 'Third gear',
    property: 'rpm',
    unit: 'rpm',
  })
  const runtime = createSimulationRuntime(scene)
  const initial = runtime.snapshot()
  for (let i = 0; i < 120; i++) runtime.step(1 / 120)
  const snap = runtime.snapshot()
  close(snap.time, 1)
  close(snap.measurements['driver-speed'], 30)
  close(snap.measurements['output-speed'], -15)
  close(snap.measurements['third-rpm'], 30)
  close(snap.measurements.ratio, -2)
  close(snap.rotations.driver - initial.rotations.driver, Math.PI)
  close(snap.rotations.driven - initial.rotations.driven, -Math.PI / 2)
  close(snap.rotations['idler-output'] - initial.rotations['idler-output'], Math.PI)
  runtime.setParameter('drive-enabled', false)
  const held = runtime.snapshot().rotations.driver
  runtime.step(0.2)
  close(runtime.snapshot().rotations.driver, held)
  close(runtime.snapshot().measurements['output-speed'], 0)
  runtime.setParameter('drive-enabled', true)
  runtime.setParameter('input-rpm', -60)
  runtime.step(0.1)
  assert.ok(runtime.snapshot().rotations.driver < held)
})
test('two-to-three gear reconciliation preserves retained angles and IDs; removal and colour/property changes are incremental', () => {
  const runtime = createSimulationRuntime(createGearScene())
  runtime.step(0.2)
  const before = runtime.snapshot()
  const three = createGearScene(3)
  runtime.reconcile(three)
  const after = runtime.snapshot()
  close(after.time, before.time)
  close(after.rotations.driver, before.rotations.driver)
  close(after.rotations.driven, before.rotations.driven)
  assert.ok(Number.isFinite(after.rotations['idler-output']))
  const two = createGearScene()
  if (two.objects[1].kind === 'gear') two.objects[1].color = '#ff0000'
  runtime.reconcile(two)
  assert.equal(runtime.snapshot().positions['idler-output'], undefined)
  close(runtime.snapshot().rotations.driven, before.rotations.driven)
  assert.equal(
    runtime.scene.objects[1].kind === 'gear' && runtime.scene.objects[1].color,
    '#ff0000'
  )
})
test('gear manipulation captures the pointer without jumping, constrains all meshed rotations and releases cleanly', () => {
  const runtime = createSimulationRuntime(createGearScene())
  runtime.step(0.1)
  const before = runtime.snapshot(),
    g = runtime.scene.objects[0]
  runtime.dragObject(g.id, [g.position[0] + 0.5, g.position[1], 0])
  close(runtime.snapshot().rotations.driver, before.rotations.driver)
  runtime.dragObject(g.id, [g.position[0], g.position[1] + 0.5, 0])
  close(runtime.snapshot().rotations.driver - before.rotations.driver, Math.PI / 2)
  close(runtime.snapshot().rotations.driven - before.rotations.driven, -Math.PI / 4)
  const held = runtime.snapshot().rotations.driver
  runtime.step(0.1)
  close(runtime.snapshot().rotations.driver, held)
  runtime.releaseObject(g.id)
  runtime.step(0.1)
  assert.ok(runtime.snapshot().rotations.driver > held)
})
test('gear teeth controls change compatible pitch geometry and ratio; invalid values are atomic', () => {
  const runtime = createSimulationRuntime(createGearScene())
  runtime.setParameter('driver-teeth', 40)
  const scene = runtime.scene,
    driver = scene.objects[0],
    driven = scene.objects[1]
  assert.equal(driver.kind === 'gear' && driver.radius, 1)
  close(
    Math.hypot(driven.position[0] - driver.position[0], driven.position[1] - driver.position[1]),
    2
  )
  close(runtime.snapshot().measurements['output-speed'], -30)
  const saved = JSON.stringify(runtime.scene)
  assert.throws(() => runtime.setParameter('driver-teeth', 12.5))
  assert.equal(JSON.stringify(runtime.scene), saved)
})
test('manual parameters survive unchanged source updates and renamed descriptors, but changed source labels win', () => {
  const source = createGearScene(),
    runtime = createSimulationRuntime(source)
  runtime.setParameter('input-rpm', 75)
  const added = createGearScene(3)
  runtime.reconcile(added)
  close(runtime.snapshot().measurements['driver-speed'], 75)
  const renamed = clone(added)
  renamed.parameters[0].id = 'renamed-speed'
  const merged = mergeUserParameters(renamed, source, { 'input-rpm': 75 })
  close(merged.objects[0].kind === 'gear' ? merged.objects[0].rpm : 0, 75)
  const labelled = clone(added)
  if (labelled.objects[0].kind === 'gear') labelled.objects[0].rpm = 50
  labelled.parameters[0].value = 50
  runtime.reconcile(labelled)
  close(runtime.snapshot().measurements['driver-speed'], 50)
})
test('pendulum adapter reuses accurate RK4, preserves the retained joint on single-to-double changes and applies controls', () => {
  const runtime = createSimulationRuntime(createPendulumReference())
  for (let i = 0; i < 240; i++) runtime.step(1 / 240)
  const before = runtime.snapshot()
  runtime.reconcile(createPendulumReference(true))
  const after = runtime.snapshot()
  close(after.time, before.time)
  close(after.angles!['bob-1'], before.angles!['bob-1'])
  close(after.velocities!['bob-1'], before.velocities!['bob-1'])
  assert.ok(after.positions['bob-2'])
  runtime.setParameter('gravity', 3.71)
  close(runtime.scene.gravity, 3.71)
  runtime.setPaused(true)
  const time = runtime.snapshot().time
  runtime.step(0.2)
  close(runtime.snapshot().time, time)
})
test('spring runtime follows the undamped analytical period and damped energy decays without decorative motion', () => {
  const scene = createSpringScene()
  if (scene.connections[0].kind === 'spring') scene.connections[0].damping = 0
  scene.parameters.find((p) => p.id === 'damping')!.value = 0
  const runtime = createSimulationRuntime(scene),
    initial = runtime.snapshot(),
    period = initial.measurements.period
  const steps = 2400
  for (let i = 0; i < steps; i++) runtime.step(period / steps)
  close(runtime.snapshot().measurements.displacement, initial.measurements.displacement, 1e-5)
  close(runtime.snapshot().measurements.energy, initial.measurements.energy, 1e-6)
  const damped = createSimulationRuntime(createSpringScene()),
    energy = damped.snapshot().measurements.energy
  for (let i = 0; i < 2400; i++) damped.step(1 / 240)
  assert.ok(damped.snapshot().measurements.energy < energy * 0.2)
  assert.ok(Object.values(damped.snapshot().positions).flat().every(Number.isFinite))
})

test('direction selection remains well-defined at zero RPM and an explicit signed speed updates direction', () => {
  const scene = createGearScene()
  scene.parameters.push({
    id: 'direction',
    label: 'Direction',
    targetId: 'driver',
    property: 'direction',
    control: 'select',
    value: 'counterclockwise',
    options: [
      { label: 'Clockwise', value: 'clockwise' },
      { label: 'Counterclockwise', value: 'counterclockwise' },
    ],
  })
  const runtime = createSimulationRuntime(scene)
  runtime.setParameter('input-rpm', 0)
  runtime.setParameter('direction', 'clockwise')
  assert.equal(runtime.scene.parameters.find((p) => p.id === 'direction')!.value, 'clockwise')
  close(runtime.snapshot().measurements['driver-speed'], 0)
  runtime.setParameter('input-rpm', 30)
  assert.equal(
    runtime.scene.parameters.find((p) => p.id === 'direction')!.value,
    'counterclockwise'
  )
})
test('length changes preserve authored distal angles and measurement descriptors cannot mislabel unsupported per-body energy', () => {
  const scene = createPendulumReference(true)
  const before = scene.objects.find((o) => o.id === 'bob-2')!,
    parent = scene.objects.find((o) => o.id === 'bob-1')!
  const angle = Math.atan2(
    before.position[0] - parent.position[0],
    -(before.position[1] - parent.position[1])
  )
  const changed = applyParameter(scene, scene.parameters.find((p) => p.property === 'length')!, 2)
  const next = changed.objects.find((o) => o.id === 'bob-2')!,
    nextParent = changed.objects.find((o) => o.id === 'bob-1')!
  close(
    Math.atan2(
      next.position[0] - nextParent.position[0],
      -(next.position[1] - nextParent.position[1])
    ),
    angle
  )
  const invalid = clone(scene)
  invalid.measurements[0].targetId = 'bob-1'
  assert.throws(() => validateScientificScene(invalid), /global measurement/)
})
