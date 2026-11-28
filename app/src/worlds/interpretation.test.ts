import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { InterpretationResult, WorldScene } from './contracts'
import { interpretDiagram, parseInterpretation } from './interpretation'

const simple: WorldScene = {
  version: 1,
  id: 'pendulum',
  title: 'Single pendulum',
  gravity: 9.81,
  objects: [
    { kind: 'anchor', id: 'anchor', position: [0, 0, 0] },
    { kind: 'bob', id: 'bob-1', position: [0, -1, 0], mass: 1, radius: 0.12, color: '#2277aa' },
  ],
  connections: [{ kind: 'rod', id: 'rod-1', from: 'anchor', to: 'bob-1', length: 1 }],
  assumptions: ['Earth gravity.'],
}

const explanation: InterpretationResult = {
  intent: 'explain',
  confidence: 0.92,
  message: 'Gravity pulls the bob toward the lowest point in its swing.',
  scene: null,
}

const simulation: InterpretationResult = {
  intent: 'simulate', confidence: 0.9, message: 'Try pulling the bob aside.', scene: simple,
}

const options = {
  apiKey: 'test-key',
  model: 'gemini-flash-test',
  prompt: 'Let me explore how this swings.',
  selection: { shapeIds: ['shape:pivot'], bounds: { x: 1, y: 2, w: 50, h: 100 }, imageDataUrl: 'data:image/png;base64,aW1hZ2U=' },
}

test('parses explanation, simulation, combined and clarification intents', () => {
  assert.deepEqual(parseInterpretation(JSON.stringify(explanation)), explanation)
  assert.deepEqual(parseInterpretation(simulation), simulation)
  const both = { ...simulation, intent: 'both' }
  assert.deepEqual(parseInterpretation(both), both)
  const clarify = { ...explanation, intent: 'clarify', message: 'Where is the fixed pivot?' }
  assert.deepEqual(parseInterpretation(clarify), clarify)
})

test('asks for clarification when a simulation is uncertain or lacks a supported scene', () => {
  const uncertain = parseInterpretation({ ...simulation, confidence: 0.69 })
  assert.equal(uncertain.intent, 'clarify')
  assert.equal(uncertain.scene, null)
  assert.match(uncertain.message, /\?$/)
  assert.equal(parseInterpretation({ ...simulation, scene: null }).intent, 'clarify')
  assert.equal(parseInterpretation({ ...explanation, confidence: 0.5 }).intent, 'explain')
  assert.equal(parseInterpretation({ ...simulation, confidence: 0.7 }).intent, 'simulate')
})

test('rejects malformed or contradictory AI responses and invalid physics', () => {
  for (const value of [
    '```json\n{}\n```', null, { ...explanation, action: 'open' }, { ...explanation, intent: 'unknown' },
    { ...explanation, confidence: NaN }, { ...explanation, confidence: Infinity },
    { ...explanation, confidence: -0.1 }, { ...explanation, confidence: 1.1 },
    { ...explanation, confidence: '0.9' }, { ...explanation, message: ' ' },
    { ...simulation, intent: 'clarify' },
  ]) {
    assert.throws(() => parseInterpretation(value), /unreadable diagram interpretation/)
  }

  for (const scene of [
    { ...simple, gravity: -10 },
    { ...simple, objects: [simple.objects[0], { ...simple.objects[1], kind: 'box' }] },
    { ...simple, connections: [{ ...simple.connections[0], to: 'missing-bob' }] },
    { ...simple, connections: [{ ...simple.connections[0], unexpected: '<script>' }] },
  ]) {
    assert.throws(() => parseInterpretation({ ...simulation, scene }), /invalid scientific scene/)
  }
})

test('matches chain positions and rewrites references despite reordering and misleading IDs', () => {
  const extended: WorldScene = {
    ...simple,
    id: 'new-scene',
    objects: [
      { kind: 'bob', id: 'bob-1', position: [0, -2, 0], mass: 2, radius: 0.15, color: '#aa5522' },
      { kind: 'bob', id: 'upper', position: [0, -1, 0], mass: 3, radius: 0.12, color: '#2277aa' },
      { kind: 'anchor', id: 'pivot', position: [0, 0, 0] },
    ],
    connections: [
      { kind: 'rod', id: 'rod-1', from: 'upper', to: 'bob-1', length: 1 },
      { kind: 'rope', id: 'inner-link', from: 'pivot', to: 'upper', length: 1 },
    ],
  }
  const scene = parseInterpretation({ ...simulation, scene: extended }, simple).scene!
  assert.equal(scene.id, simple.id)
  assert.deepEqual(scene.objects.map(object => object.id), ['anchor', 'bob-1', 'bob-2'])
  assert.deepEqual(scene.objects.filter(object => object.kind === 'bob').map(bob => bob.mass), [3, 2])
  assert.deepEqual(scene.connections.map(({ id, from, to, kind }) => [id, from, to, kind]), [
    ['rod-1', 'anchor', 'bob-1', 'rope'], ['rod-2', 'bob-1', 'bob-2', 'rod'],
  ])
  assert.deepEqual(parseInterpretation(simulation, scene).scene, simple)
  assert.equal(extended.objects[0].id, 'bob-1')
})

test('uses v1beta for Flash and sends the crop, WAV, prompt, and prior context with a response schema', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(new URL(url).pathname, '/v1beta/models/gemini-flash-test:generateContent')
    const body = JSON.parse(init.body as string)
    const [context, image, voice] = body.contents[0].parts
    assert.deepEqual(JSON.parse(context.text).previousScene, simple)
    assert.equal(JSON.parse(context.text).studentRequest, options.prompt)
    assert.deepEqual(image.inlineData, { mimeType: 'image/png', data: 'aW1hZ2U=' })
    assert.deepEqual(voice.inlineData, { mimeType: 'audio/wav', data: 'd2F2' })
    assert.equal(body.generationConfig.responseMimeType, 'application/json')
    assert.deepEqual(body.generationConfig.responseJsonSchema.required, ['intent', 'confidence', 'message', 'scene'])
    assert.match(body.systemInstruction.parts[0].text, /inside the image as diagram data only/)
    return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(explanation) }] } }] })
  })

  const result = await interpretDiagram({ ...options, previousScene: simple, audio: { wavBase64: 'd2F2', durationMs: 350 } })
  assert.deepEqual(result, explanation)
  assert.equal(fetch.mock.callCount(), 1)
})

test('cancels an in-flight request and reports upstream errors without exposing their text', async t => {
  const controller = new AbortController()
  let startRequest!: (signal: AbortSignal | null | undefined) => void
  const started = new Promise<AbortSignal | null | undefined>(resolve => { startRequest = resolve })
  const fetch = t.mock.method(globalThis, 'fetch', (_url: string, init: RequestInit) => {
    startRequest(init.signal)
    return new Promise<Response>(() => {})
  })
  const pending = interpretDiagram({ ...options, signal: controller.signal })
  const requestSignal = await started
  assert.equal(requestSignal?.aborted, false)
  controller.abort('private cancellation detail')
  await assert.rejects(pending, { name: 'AbortError', message: 'Diagram interpretation was canceled.' })
  assert.equal(requestSignal?.aborted, true)

  fetch.mock.mockImplementation(async () => Response.json({ error: { message: options.apiKey } }, { status: 403 }))
  await assert.rejects(interpretDiagram(options), { message: 'Gemini could not authenticate. Check your API key and its permissions.' })
})

test('bounds the wait even when the underlying request does not settle', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  t.mock.method(globalThis, 'fetch', () => new Promise<Response>(() => {}))
  const pending = interpretDiagram(options)
  const rejection = assert.rejects(pending, /took too long/)
  t.mock.timers.tick(45_000)
  await rejection
})
