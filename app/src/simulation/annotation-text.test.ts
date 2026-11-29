import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createSpringScene } from './examples'
import { annotationText } from './annotation-text'
import { createSimulationRuntime } from './runtime'
import { applyParameter } from './parameters'
import { validateScientificScene } from './validation'
import { reconcileScientificIds } from './scene-reconciliation'

test('legacy spring numerical prose cannot contradict a changed local stiffness', () => {
  let scene = createSpringScene()
  const spring = scene.connections.find(c => c.kind === 'spring')!
  const p = scene.parameters.find(p => p.property === 'stiffness')!
  const a = { ...scene.annotations[0], targetId: spring.id, text: 'k = 24 N/m gives f = 1.01 Hz.' }
  scene = applyParameter(scene, p, 48)
  const runtime = createSimulationRuntime(scene)
  assert.match(annotationText(a, scene, runtime.snapshot()), /48 N\/m/)
  assert.doesNotMatch(annotationText(a, scene, runtime.snapshot()), /24|1\.01/)
})

test('runtime text bindings resolve exact supported IDs and reject unknown expressions', () => {
  const scene = createSpringScene(), runtime = createSimulationRuntime(scene)
  const p = scene.parameters[0], m = scene.measurements[0]
  const a = { ...scene.annotations[0], text: `Value {parameter:${p.id}}; live {measurement:${m.id}}.` }
  assert.doesNotMatch(annotationText(a, scene, runtime.snapshot()), /\{parameter:|\{measurement:/)
  scene.annotations = [{ ...a, text: '{parameter:executeJS}' }]
  assert.throws(() => validateScientificScene(scene), /unknown runtime value reference/)
})

test('scene identity reconciliation rewrites runtime text bindings together with descriptor IDs', () => {
  const previous = createSpringScene(), next = createSpringScene()
  next.parameters[0].id = 'new-stiffness'
  next.measurements[0].id = 'new-time'
  next.annotations = [{ ...next.annotations[0], text: '{parameter:new-stiffness} and {measurement:new-time}', measurementId: 'new-time' }]
  const reconciled = reconcileScientificIds(next, previous)
  assert.equal(reconciled.annotations[0].text, `{parameter:${previous.parameters[0].id}} and {measurement:${previous.measurements[0].id}}`)
  assert.doesNotThrow(() => validateScientificScene(reconciled))
})
