import assert from 'node:assert/strict'
import test from 'node:test'
import { getDemoSession } from '../ai/service'
import { refineSpecWithGemini } from './parametricAi'

const spec = {
  version: 1,
  title: 'Red sphere',
  parts: [{ id: 'sphere', name: 'Sphere', kind: 'sphere', appearance: 'red', position: [0, 0, 0], radius: 0.3 }],
}
const options = {
  cropDataUrl: 'data:image/png;base64,aW1hZ2U=',
  records: [],
  draft: null,
  prompt: 'Preserve the red sphere.',
  apiKey: 'must-not-leak-to-browser-requests',
  useProxy: true,
  model: 'gemini-flash-latest',
}

test('parametric AI uses the authenticated shared service, preserves source input and validates output', async () => {
  const original = globalThis.fetch
  const requests: Array<{ path: string; init: RequestInit }> = []
  let output: unknown = spec
  globalThis.fetch = async (path, init = {}) => {
    requests.push({ path: String(path), init })
    if (path === '/api/session') return Response.json({
      authenticated: true, configured: true, requiresCode: false,
      csrfToken: 'parametric-csrf', gemini: true, live: true,
    })
    return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(output) }] } }] })
  }
  try {
    await getDemoSession()
    const result = await refineSpecWithGemini(options)
    assert.equal(result.source, 'gemini')
    assert.equal(result.spec.parts[0].id, 'sphere')
    assert.equal(result.spec.parts[0].appearance, 'red')
    const request = requests.at(-1)!
    assert.equal(request.path, '/api/gemini')
    assert.equal(request.init.credentials, 'same-origin')
    assert.equal(new Headers(request.init.headers).get('X-Chalk-CSRF'), 'parametric-csrf')
    assert.ok(!JSON.stringify(request).includes(options.apiKey))
    const body = JSON.parse(request.init.body as string)
    assert.equal(body.generationConfig.responseMimeType, 'application/json')
    assert.equal(body.contents[0].parts[1].inlineData.data, 'aW1hZ2U=')
    assert.match(body.contents[0].parts[0].text, /Preserve the red sphere/)
    assert.ok(requests.every((entry) => entry.path.startsWith('/api/')))

    output = { ...spec, parts: [{ ...spec.parts[0], kind: 'javascript', code: 'run()' }] }
    await assert.rejects(refineSpecWithGemini(options))

    const controller = new AbortController()
    controller.abort()
    const count = requests.length
    await assert.rejects(refineSpecWithGemini({ ...options, signal: controller.signal }), { name: 'AbortError' })
    assert.equal(requests.length, count, 'Canceled generation must not start a cloud request')
  } finally {
    globalThis.fetch = original
  }
})
