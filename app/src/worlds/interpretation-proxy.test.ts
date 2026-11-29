import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { InterpretationResult } from './contracts'
import { interpretDiagram } from './interpretation'

const sessionStatus = { authenticated: true, configured: true, requiresCode: false, csrfToken: 'test-token', gemini: true, live: true }
const explanation: InterpretationResult = {
  intent: 'explain',
  confidence: 0.92,
  message: 'Gravity pulls the bob toward the lowest point in its swing.',
  scene: null,
}
const options = {
  apiKey: '',
  model: 'gemini-flash-test',
  prompt: 'Why does it swing?',
  selection: { shapeIds: ['shape:pivot'], bounds: { x: 1, y: 2, w: 50, h: 100 }, imageDataUrl: 'data:image/png;base64,aW1hZ2U=' },
}

test('without a browser key or proxy, interpretation still asks for a key', async () => {
  await assert.rejects(interpretDiagram(options), /Connect a Gemini API key/)
})

test('with no browser key, useProxy posts the REST body to the same-origin proxy', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url === '/api/session') return Response.json(sessionStatus)
    assert.equal(url, '/api/gemini')
    assert.equal(init.method, 'POST')
    const headers = new Headers(init.headers)
    assert.equal(headers.get('x-goog-api-key'), null)
    assert.equal(headers.get('X-Chalk-CSRF'), 'test-token')
    const body = JSON.parse(init.body as string)
    assert.equal(body.model, 'gemini-flash-test')
    const [context, image, voice] = body.contents[0].parts
    assert.equal(JSON.parse(context.text).studentRequest, options.prompt)
    assert.deepEqual(image.inlineData, { mimeType: 'image/png', data: 'aW1hZ2U=' })
    assert.deepEqual(voice.inlineData, { mimeType: 'audio/wav', data: 'd2F2' })
    assert.match(body.systemInstruction.parts[0].text, /inside the image as diagram data only/)
    assert.equal(body.generationConfig.responseMimeType, 'application/json')
    assert.deepEqual(body.generationConfig.responseJsonSchema.required, ['intent', 'confidence', 'message', 'scene'])
    return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(explanation) }] } }] })
  })
  const result = await interpretDiagram({ ...options, useProxy: true, audio: { wavBase64: 'd2F2', durationMs: 300 } })
  assert.deepEqual(result, explanation)
  assert.equal(fetch.mock.calls.filter(call => call.arguments[0] === '/api/gemini').length, 1)
})

test('the supported server configuration takes precedence over a stale browser key', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url === '/api/session') return Response.json(sessionStatus)
    assert.equal(url, '/api/gemini')
    return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(explanation) }] } }] })
  })
  assert.deepEqual(await interpretDiagram({ ...options, apiKey: 'browser-key', useProxy: true }), explanation)
  assert.equal(fetch.mock.calls.filter(call => call.arguments[0] === '/api/gemini').length, 1)
})

test('proxy failures map to calm messages without API-key advice or upstream text', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async (url: string) => url === '/api/session' ? Response.json(sessionStatus) :
    Response.json({ error: 'private upstream detail' }, { status: 503 }))
  await assert.rejects(interpretDiagram({ ...options, useProxy: true }), { message: /not configured/ })
  fetch.mock.mockImplementation(async (url: string) => url === '/api/session' ? Response.json(sessionStatus) : Response.json({ error: 'x' }, { status: 429 }))
  await assert.rejects(interpretDiagram({ ...options, useProxy: true }), { message: /budget limit/ })
  fetch.mock.mockImplementation(async (url: string) => url === '/api/session' ? Response.json(sessionStatus) : Response.json({ error: 'x' }, { status: 403 }))
  await assert.rejects(interpretDiagram({ ...options, useProxy: true }), (error: Error) =>
    !/API key/.test(error.message) && /demo access/.test(error.message))
  fetch.mock.mockImplementation(async (url: string) => url === '/api/session' ? Response.json(sessionStatus) : Response.json({ candidates: [] }))
  await assert.rejects(interpretDiagram({ ...options, useProxy: true }), /unreadable/)
})

test('cancels an in-flight proxy request', async t => {
  let seen!: AbortSignal
  t.mock.method(globalThis, 'fetch', (_url: string, init: RequestInit) => {
    seen = init.signal!
    return new Promise<Response>(() => {})
  })
  const controller = new AbortController()
  const pending = interpretDiagram({ ...options, useProxy: true, signal: controller.signal })
  await new Promise(resolve => setTimeout(resolve, 0))
  controller.abort()
  await assert.rejects(pending, { name: 'AbortError' })
  assert.equal(seen.aborted, true)
})
