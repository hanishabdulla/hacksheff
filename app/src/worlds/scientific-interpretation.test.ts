import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseInterpretation, interpretDiagram } from './interpretation'
import { createPendulumScene } from './examples'
import { normalizeScene } from '../simulation/validation'
import {
  reconcileScientificIds,
  identifyScene,
} from '../simulation/scene-reconciliation'
import type { ScientificScene } from '../simulation/contracts'
function gears(): ScientificScene {
  return {
    version: 2,
    family: 'gears',
    id: 'gears',
    title: 'Student gear pair',
    gravity: 9.81,
    objects: [
      {
        id: 'driver',
        kind: 'gear',
        position: [0, 0, 0],
        radius: 0.4,
        teeth: 20,
        thickness: 0.12,
        color: '#777777',
        driver: true,
        rpm: 60,
      },
      {
        id: 'driven',
        kind: 'gear',
        position: [1.2, 0, 0],
        radius: 0.8,
        teeth: 40,
        thickness: 0.12,
        color: '#777777',
        driver: false,
        rpm: 0,
      },
    ],
    connections: [{ id: 'mesh', kind: 'mesh', from: 'driver', to: 'driven' }],
    parameters: [
      {
        id: 'speed',
        label: 'Input speed',
        targetId: 'driver',
        property: 'rpm',
        control: 'slider',
        unit: 'rpm',
        value: 60,
        min: -180,
        max: 180,
        step: 1,
      },
    ],
    measurements: [
      {
        id: 'ratio',
        label: 'Ratio',
        targetId: 'driven',
        property: 'ratio',
        unit: '',
      },
    ],
    annotations: [
      {
        id: 'driver-note',
        targetId: 'driver',
        title: 'Driver',
        text: 'The driver transfers rotation to the driven gear.',
        offset: [-0.5, 0.8, 0],
        priority: 3,
      },
    ],
    assumptions: ['Ideal external spur gears, no slip.'],
  }
}
test('scientific interpretation accepts diagram-specific gear parameters and rejects invented bindings', () => {
  const result = parseInterpretation({
    intent: 'simulate',
    confidence: 0.95,
    message: 'These gears turn in opposite directions.',
    scene: gears(),
  })
  assert.equal(result.scene?.version, 2)
  assert.equal(result.scene?.objects.length, 2)
  const malformed = gears()
  malformed.parameters[0].property = 'executeJavaScript'
  assert.throws(
    () =>
      parseInterpretation({
        intent: 'simulate',
        confidence: 0.95,
        message: 'Run.',
        scene: malformed,
      }),
    /invalid .*scene/,
  )
})
test('v2 pendulum reconciliation preserves IDs and parameter/annotation references through renamed AI output', () => {
  const before = normalizeScene(createPendulumScene(false)),
    after = normalizeScene(createPendulumScene(true))
  after.id = 'new-name'
  const remap = new Map(
    [...after.objects, ...after.connections].map((x, i) => [
      x.id,
      `generated-${i}`,
    ]),
  )
  after.objects = after.objects.map((o) => ({ ...o, id: remap.get(o.id)! }))
  after.connections = after.connections.map((c) => ({
    ...c,
    id: remap.get(c.id)!,
    from: remap.get(c.from)!,
    to: remap.get(c.to)!,
  }))
  after.parameters = after.parameters.map((p) => ({
    ...p,
    id: `new-${p.id}`,
    ...(p.targetId ? { targetId: remap.get(p.targetId) || p.targetId } : {}),
  }))
  after.measurements = after.measurements.map((m) => ({
    ...m,
    ...(m.targetId ? { targetId: remap.get(m.targetId) || m.targetId } : {}),
  }))
  after.annotations = after.annotations.map((a) => ({
    ...a,
    ...(a.targetId ? { targetId: remap.get(a.targetId) || a.targetId } : {}),
  }))
  const reconciled = reconcileScientificIds(after, before)
  assert.equal(reconciled.id, before.id)
  assert.equal(
    reconciled.objects.find((o) => o.kind === 'anchor')?.id,
    before.objects.find((o) => o.kind === 'anchor')?.id,
  )
  assert.equal(
    reconciled.parameters.find((p) => p.property === 'mass')?.id,
    before.parameters.find((p) => p.property === 'mass')?.id,
  )
  assert.equal(
    reconciled.parameters.find((p) => p.property === 'mass')?.targetId,
    before.parameters.find((p) => p.property === 'mass')?.targetId,
  )
})
test('Gemini receives the crop, previous v2 scene and runtime capability descriptions rather than keyword demos', async (t) => {
  const input = gears()
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(
      new URL(url).pathname,
      '/v1beta/models/test-model:generateContent',
    )
    const body = JSON.parse(String(init.body)),
      context = JSON.parse(body.contents[0].parts[0].text)
    assert.equal(context.previousScene.family, 'gears')
    assert.ok(
      context.runtimeCapabilities.some(
        (c: { family: string }) => c.family === 'gears',
      ),
    )
    assert.equal(body.contents[0].parts[1].inlineData.mimeType, 'image/png')
    assert.ok(
      JSON.stringify(body.generationConfig.responseJsonSchema).includes(
        'annotations',
      ),
    )
    return Response.json({
      candidates: [
        {
          content: {
            parts: [
              {
                text: JSON.stringify({
                  intent: 'simulate',
                  confidence: 0.99,
                  message: 'The tooth counts determine the ratio.',
                  scene: input,
                }),
              },
            ],
          },
        },
      ],
    })
  })
  const result = await interpretDiagram({
    apiKey: 'test-only',
    model: 'test-model',
    prompt: 'Show how this mechanism works.',
    previousScene: input,
    selection: {
      shapeIds: ['shape:gear'],
      bounds: { x: 0, y: 0, w: 100, h: 100 },
      imageDataUrl: 'data:image/png;base64,aW1hZ2U=',
    },
  })
  assert.equal(result.scene?.objects.length, 2)
  assert.ok(result.scene?.version === 2)
  assert.equal(result.scene.parameters[0].property, 'rpm')
})
test('identity reconciliation reserves old connection IDs and does not attach overrides to distant replacement gears', () => {
  const before = gears(),
    after = gears()
  after.objects[1].id = 'mesh'
  after.objects[1].position = [11.2, 0, 0]
  after.objects[0].position = [10, 0, 0]
  after.objects[0].id = 'replacement-driver'
  after.connections[0] = {
    ...after.connections[0],
    id: 'new-mesh',
    from: 'replacement-driver',
    to: 'mesh',
  }
  after.parameters[0].targetId = 'replacement-driver'
  after.measurements[0].targetId = 'mesh'
  after.annotations[0].targetId = 'replacement-driver'
  const result = reconcileScientificIds(after, before)
  assert.ok(
    !result.objects.some(
      (o) => o.id === 'driver' || o.id === 'driven' || o.id === 'mesh',
    ),
  )
  assert.ok(result.objects.some((o) => o.id === 'mesh-new'))
})

test('attachment identity preserves scene-level gravity bindings', () => {
  const scene = normalizeScene(createPendulumScene(false))
  scene.parameters.find((p) => p.property === 'gravity')!.targetId = scene.id
  const changed = identifyScene(scene, 'saved-attachment')
  assert.equal(
    changed.parameters.find((p) => p.property === 'gravity')!.targetId,
    'saved-attachment',
  )
})
