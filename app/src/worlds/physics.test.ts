import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createPendulumScene } from './examples'
import { PendulumRuntime, reconcileScenes } from './physics'

function near(value: number, reference: number, tolerance: number) {
  assert.ok(Math.abs(value - reference) <= tolerance, `${value} differs from ${reference} by more than ${tolerance}`)
}

const dt = 1 / 240

test('small-angle single pendulum returns to its release point after the analytical period', () => {
  const scene = createPendulumScene()
  const anchor = scene.objects[0].position
  const length = scene.connections[0].length
  const theta = 0.01
  scene.objects[1].position = [anchor[0] + Math.sin(theta) * length, anchor[1] - Math.cos(theta) * length, anchor[2]]
  const runtime = new PendulumRuntime(scene)
  const period = 2 * Math.PI * Math.sqrt(length / scene.gravity)
  for (let i = 0; i < Math.round(period / dt); i++) runtime.step(dt)
  near(runtime.snapshot().angles['bob-1'], theta, 1e-6)
  near(runtime.snapshot().velocities['bob-1'], 0, 2e-4)
})

test('coupled second bob accelerates from vertical due to first bob motion', () => {
  // With equal unit masses/lengths at angles (pi/3, 0), the mass-matrix
  // solution is (-(8/7) g sin(pi/3), (4/7) g sin(pi/3)).
  const scene = createPendulumScene(true)
  const x = Math.sin(Math.PI / 3)
  scene.objects[0].position = [0, 0, 0]
  scene.objects[1].position = [x, -0.5, 0]
  scene.objects[2].position = [x, -1.5, 0]
  for (const link of scene.connections) link.length = 1
  const runtime = new PendulumRuntime(scene)
  runtime.step(dt)
  const { velocities } = runtime.snapshot()
  near(velocities['bob-1'] / dt, -8 / 7 * scene.gravity * x, 0.001)
  near(velocities['bob-2'] / dt, 4 / 7 * scene.gravity * x, 0.001)
})

for (const double of [false, true]) {
  test(`${double ? 'double' : 'single'} pendulum stays finite, conserves energy and obeys constraints over 20 s`, () => {
    const scene = createPendulumScene(double)
    const runtime = new PendulumRuntime(scene)
    const initialEnergy = runtime.snapshot().totalEnergy
    let maxRelativeDrift = 0
    for (let frame = 0; frame < 20 * 60; frame++) {
      runtime.step(1 / 60)
      const s = runtime.snapshot()
      maxRelativeDrift = Math.max(maxRelativeDrift, Math.abs(s.totalEnergy - initialEnergy) / initialEnergy)
      for (const link of scene.connections) {
        const [a, b] = [s.positions[link.from], s.positions[link.to]]
        near(Math.hypot(a[0] - b[0], a[1] - b[1]), link.length, 1e-12)
        assert.equal(a[2], b[2])
        assert.ok(Number.isFinite(s.angles[link.to]) && Number.isFinite(s.velocities[link.to]))
      }
    }
    assert.ok(maxRelativeDrift < 1e-6, `peak energy drift: ${maxRelativeDrift}`)
    near(runtime.snapshot().time, 20, 1e-10)
  })
}

test('reconciliation retains moving joint state, seeds new joints at rest and accepts shuffled arrays', () => {
  const single = createPendulumScene()
  const runtime = new PendulumRuntime(single)
  runtime.step(0.2)
  const moving = runtime.snapshot()
  const double = createPendulumScene(true)
  double.title = 'Updated description'
  double.connections[0].length = 2
  double.objects.reverse()
  double.connections.reverse()
  const diff = reconcileScenes(single, double)
  assert.deepEqual(diff.connections.added, ['rod-2'])
  assert.deepEqual(diff.connections.updated, ['rod-1'])
  assert.deepEqual(diff.objects.retained.sort(), ['anchor', 'bob-1'])
  runtime.reconcile(double)
  const added = runtime.snapshot()
  assert.equal(added.time, moving.time)
  assert.equal(added.angles['bob-1'], moving.angles['bob-1'])
  assert.equal(added.velocities['bob-1'], moving.velocities['bob-1'])
  assert.equal(added.velocities['bob-2'], 0)
  near(added.angles['bob-2'], -Math.PI / 6, 1e-12)
  runtime.step(0.1)
  const coupled = runtime.snapshot()
  runtime.reconcile(single)
  const removed = runtime.snapshot()
  assert.equal(removed.time, coupled.time)
  assert.equal(removed.angles['bob-1'], coupled.angles['bob-1'])
  assert.equal(removed.velocities['bob-1'], coupled.velocities['bob-1'])
  assert.equal(removed.positions['bob-2'], undefined)
  assert.deepEqual(reconcileScenes(double, single).objects.removed, ['bob-2'])
})

test('new joint ID restarts only its joint, a new world ID resets time, invalid edits are atomic', () => {
  const scene = createPendulumScene(true)
  const runtime = new PendulumRuntime(scene)
  runtime.step(0.1)
  const before = runtime.snapshot()
  assert.throws(() => runtime.reconcile({ ...scene, gravity: NaN }), /gravity/)
  assert.deepEqual(runtime.snapshot(), before)
  scene.connections[1].id = 'new-rod'
  runtime.reconcile(scene)
  assert.equal(runtime.snapshot().velocities['bob-1'], before.velocities['bob-1'])
  assert.equal(runtime.snapshot().velocities['bob-2'], 0)
  runtime.reconcile({ ...scene, id: 'another-world' })
  assert.equal(runtime.snapshot().time, 0)
  assert.equal(runtime.snapshot().velocities['bob-1'], 0)
})

test('drags use the moving parent and its plane, constrain length, hold until release and impart no velocity', () => {
  const scene = createPendulumScene(true)
  scene.objects[0].position[2] = 5
  const runtime = new PendulumRuntime(scene)
  runtime.step(0.1)
  const parent = runtime.snapshot().positions['bob-1']
  runtime.dragBob('bob-2', [parent[0] + 20, parent[1], 100])
  const held = runtime.snapshot()
  near(held.positions['bob-2'][0], parent[0] + 1, 1e-12)
  near(held.positions['bob-2'][1], parent[1], 1e-12)
  assert.equal(held.positions['bob-2'][2], 5)
  assert.deepEqual(Object.values(held.velocities), [0, 0])
  runtime.releaseBob('bob-1')
  runtime.step(0.2)
  assert.deepEqual(runtime.snapshot(), held)
  runtime.dragBob('bob-2', parent)
  runtime.dragBob('bob-2', [NaN, 0, 0])
  assert.deepEqual(runtime.snapshot(), held)
  runtime.releaseBob('bob-2')
  runtime.step(dt)
  assert.ok(runtime.snapshot().time > held.time)
})

test('fixed stepping, control changes, bounded background gaps and reset', () => {
  const scene = createPendulumScene(true)
  const a = new PendulumRuntime(scene)
  const b = new PendulumRuntime(scene)
  a.step(0.125)
  b.setSpeed(2)
  for (let i = 0; i < 15; i++) b.step(dt)
  assert.deepEqual(a.snapshot(), b.snapshot())
  const before = b.snapshot()
  b.setPaused(true)
  b.step(10)
  b.setPaused(false)
  b.step(Infinity)
  assert.deepEqual(b.snapshot(), before)
  b.setGravity(0)
  assert.equal(b.snapshot().potential, 0)
  assert.equal(b.scene.gravity, 0)
  assert.throws(() => b.setGravity(NaN), /gravity/i)
  assert.throws(() => b.setSpeed(-1), /speed/i)
  b.step(30)
  near(b.snapshot().time, before.time + 0.5, 1e-10)
  b.reset()
  assert.deepEqual(b.snapshot().angles, new PendulumRuntime(scene).snapshot().angles)
  assert.equal(b.snapshot().time, 0)
  assert.equal(b.snapshot().kinetic, 0)
})

test('strongly unequal masses and short links pass through near alignment with finite energy', () => {
  const scene = createPendulumScene(true)
  const bobs = scene.objects.filter(obj => obj.kind === 'bob')
  bobs[0].mass = 0.05
  bobs[1].mass = 20
  scene.connections.forEach(link => { link.length = 0.1 })
  scene.gravity = 100
  const runtime = new PendulumRuntime(scene)
  const initial = runtime.snapshot().totalEnergy
  for (let i = 0; i < 60; i++) runtime.step(1 / 60)
  const state = runtime.snapshot()
  near(state.time, 1, 1e-12)
  near(state.totalEnergy / initial, 1, 1e-4)
})

test('telemetry observes at 30 Hz without altering RK4 state', () => {
  const reference = new PendulumRuntime(createPendulumScene(true))
  const instrumented = new PendulumRuntime(createPendulumScene(true))
  const times: number[] = []
  instrumented.onSample = state => times.push(state.time)
  for (let frame = 0; frame < 60; frame++) {
    reference.step(1 / 60)
    instrumented.step(1 / 60)
  }
  assert.equal(times.length, 30)
  times.forEach((time, i) => near(time, (i + 1) / 30, 1e-12))
  assert.deepEqual(instrumented.snapshot(), reference.snapshot())
})
