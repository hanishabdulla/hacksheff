import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createPendulumScene } from './examples'
import { validateScene } from './validation'

test('both examples validate as independent copies and share the original mechanism IDs', () => {
  const single = createPendulumScene()
  const double = createPendulumScene(true)
  const copy = validateScene(single)
  assert.deepEqual(copy, single)
  assert.deepEqual(validateScene(double), double)
  assert.deepEqual(double.objects.slice(0, 2), single.objects)
  assert.deepEqual(double.connections.slice(0, 1), single.connections)
  copy.objects[0].position[0] = 8
  assert.equal(single.objects[0].position[0], 0)
})

test('rejects malformed scalar and array values with a field name', () => {
  const base = createPendulumScene()
  const bob = base.objects[1]
  const rod = base.connections[0]
  const cases: [unknown, RegExp][] = [
    [null, /scene/], [[], /scene/], [{ ...base, version: 2 }, /version/],
    [{ ...base, id: '__proto__' }, /id/], [{ ...base, title: '' }, /title/],
    ...[NaN, Infinity, -1, '9.8', 101].map((gravity): [unknown, RegExp] => [{ ...base, gravity }, /gravity/]),
    [{ ...base, assumptions: [null] }, /assumptions/],
    [{ ...base, objects: new Array(2) }, /objects/],
    [{ ...base, objects: [base.objects[0], { ...bob, position: [0, Infinity, 0] }] }, /position/],
    [{ ...base, objects: [base.objects[0], { ...bob, position: [0, 1] }] }, /position/],
    [{ ...base, objects: [base.objects[0], { ...bob, kind: 'wheel' }] }, /kind/],
    [{ ...base, objects: [base.objects[0], { ...bob, mass: 0 }] }, /mass/],
    [{ ...base, objects: [base.objects[0], { ...bob, mass: 1000 }] }, /mass/],
    [{ ...base, objects: [base.objects[0], { ...bob, position: [1e4, 0, 0] }] }, /position/],
    [{ ...base, objects: [base.objects[0], { ...bob, color: 10 }] }, /color/],
    [{ ...base, objects: [base.objects[0], { ...bob, radius: -0.1 }] }, /radius/],
    [{ ...base, objects: [base.objects[0], { ...bob, radius: 100 }] }, /radius/],
    [{ ...base, connections: [{ ...rod, length: NaN }] }, /length/],
    [{ ...base, connections: [{ ...rod, length: 0 }] }, /length/],
    [{ ...base, connections: [{ ...rod, length: 100 }] }, /length/],
    [{ ...base, connections: [{ ...rod, kind: 'spring' }] }, /kind/],
  ]
  for (const [value, message] of cases) assert.throws(() => validateScene(value), message)
})

test('rejects ambiguous identifiers, missing references, cycles, forks and disconnected bobs', () => {
  const base = createPendulumScene(true)
  const [anchor, first, second] = base.objects
  const [a, b] = base.connections
  for (const [connections, reason] of [
    [[a, { ...b, id: a.id }], /duplicate/],
    [[a, { ...b, id: first.id }], /duplicate/],
    [[a, { ...b, to: 'missing' }], /reference/],
    [[a, { ...b, from: 'missing' }], /reference/],
    [[a, { ...b, from: anchor.id }], /branch/],
    [[a, { ...b, to: anchor.id }], /cycle|anchor/],
    [[a, { ...b, from: second.id }], /cycle/],
    [[{ ...a, from: second.id }, b], /disconnected|cycle/],
    [[a], /disconnected/],
  ] as const) {
    assert.throws(() => validateScene({ ...base, connections }), reason)
  }
  assert.throws(() => validateScene({ ...base, objects: [first, second] }), /anchor/)
  assert.throws(() => validateScene({ ...base, objects: [anchor, { ...first, kind: 'anchor' }, second] }), /anchor/)
  assert.throws(() => validateScene({ ...base, objects: [anchor, first, second, { ...second, id: 'extra' }] }), /objects/)
})
