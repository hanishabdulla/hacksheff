import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createServer } from 'node:http'
import { handleGemini } from './gemini.mjs'
import { handleSession } from './session.mjs'

const SECRET = 'secret-gemini-test-key'
const validBody = {
  model: 'gemini-flash-latest',
  contents: [
    {
      role: 'user',
      parts: [
        { text: '{"studentRequest":"Explain this"}' },
        { inlineData: { mimeType: 'image/png', data: 'aW1hZ2U=' } },
        { inlineData: { mimeType: 'audio/wav', data: 'd2F2' } },
      ],
    },
  ],
  systemInstruction: { parts: [{ text: 'You are Chalk.' }] },
  generationConfig: { responseMimeType: 'application/json', temperature: 0.2 },
}

async function withServer(env, run) {
  env = {
    CHALK_DEV: 'true',
    CHALK_LIMIT_NAMESPACE: 'test-' + Math.random().toString(36).slice(2),
    ...env,
  }
  const clientFetch = globalThis.fetch
  const upstream = []
  const state = { status: 200, body: null, hang: false }
  globalThis.fetch = async (url, options) => {
    upstream.push({ url: String(url), options })
    if (state.hang)
      return new Promise((_resolve, reject) =>
        options.signal.addEventListener('abort', () => reject(new Error('aborted')))
      )
    return new Response(
      JSON.stringify(
        state.body ??
          (state.status === 200
            ? {
                candidates: [{ content: { role: 'model', parts: [{ text: '{"ok":true}' }] } }],
                usageMetadata: { totalTokenCount: 12 },
                modelVersion: 'internal-detail',
              }
            : { error: { message: `API key ${SECRET} not valid. Raw provider detail.` } })
      ),
      { status: state.status, headers: { 'Content-Type': 'application/json' } }
    )
  }
  const server = createServer((req, res) =>
    req.url === '/api/session' ? handleSession(req, res, env) : handleGemini(req, res, env)
  )
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${server.address().port}`
  const login = await clientFetch(url + '/api/session', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  })
  const session = await login.json()
  const authHeaders = {
    Cookie: login.headers.get('set-cookie')?.split(';')[0] || '',
    'X-Chalk-CSRF': session.csrfToken || '',
  }
  const post = (body, headers = {}) =>
    clientFetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders, ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    })
  try {
    await run({ url, post, upstream, state, clientFetch, authHeaders })
  } finally {
    globalThis.fetch = clientFetch
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
  }
}

test('GET reports configuration without ever exposing the key', async () => {
  await withServer({ GEMINI_API_KEY: SECRET }, async ({ url, clientFetch, upstream }) => {
    const response = await clientFetch(url)
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    const text = await response.text()
    assert.deepEqual(JSON.parse(text), { configured: true })
    assert.ok(!text.includes(SECRET))
    assert.equal(upstream.length, 0)
  })
  await withServer({}, async ({ url, clientFetch, post }) => {
    assert.deepEqual(await (await clientFetch(url)).json(), { configured: false })
    const unconfigured = await post(validBody)
    assert.equal(unconfigured.status, 503)
  })
})

test('POST validates authentication, method, origin, exact model allowlist and body', async () => {
  await withServer({ GEMINI_API_KEY: SECRET }, async ({ url, post, upstream, clientFetch }) => {
    assert.equal(
      (
        await clientFetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(validBody),
        })
      ).status,
      401
    )
    assert.equal((await post(validBody, { 'X-Chalk-CSRF': '' })).status, 403)
    assert.equal((await post({ ...validBody, tools: [{ googleSearch: {} }] })).status, 400)
    assert.equal(
      (await post({ ...validBody, generationConfig: { maxOutputTokens: 1000000 } })).status,
      400
    )
    assert.equal((await clientFetch(url, { method: 'PUT', body: '{}' })).status, 405)
    assert.equal((await clientFetch(url, { method: 'DELETE' })).status, 405)
    assert.equal((await post(validBody, { Origin: 'https://unrelated.example' })).status, 403)
    assert.equal(
      (await clientFetch(url, { headers: { Origin: 'https://unrelated.example' } })).status,
      403
    )
    assert.equal((await post(validBody, { Origin: 'not a url' })).status, 403)
    assert.equal((await post('not json')).status, 400)
    assert.equal((await post('[]')).status, 400)
    for (const model of [
      'gpt-4',
      'gemini-unknown-paid-model',
      '../../v1/files',
      'gemini-flash?key=x',
      'gemini-flash/../x',
      'gemini flash',
      '',
      42,
    ])
      assert.equal((await post({ ...validBody, model })).status, 400, String(model))
    for (const contents of [
      undefined,
      [],
      'text',
      [{ parts: [] }],
      [{ role: 'system', parts: [{ text: 'x' }] }],
      [{ parts: [{ inlineData: { mimeType: 'text/html', data: 'x' } }] }],
      [{ parts: [{ fileData: { fileUri: 'https://example.com' } }] }],
      Array.from({ length: 17 }, () => ({ parts: [{ text: 'x' }] })),
    ])
      assert.equal((await post({ ...validBody, contents })).status, 400, JSON.stringify(contents))
    const huge = await post({
      ...validBody,
      contents: [{ parts: [{ text: 'a'.repeat(8 * 1024 * 1024 + 1) }] }],
    })
    assert.equal(huge.status, 413)
    assert.equal(upstream.length, 0)
  })
})

test('forwards only allowed fields with the key in a header, never the URL or response', async () => {
  await withServer({ GEMINI_API_KEY: SECRET }, async ({ post, upstream }) => {
    const ok = await post(validBody)
    assert.equal(ok.status, 200)
    assert.equal(ok.headers.get('cache-control'), 'no-store')
    const text = await ok.text()
    assert.ok(!text.includes(SECRET))
    const body = JSON.parse(text)
    assert.equal(body.candidates[0].content.parts[0].text, '{"ok":true}')
    assert.equal(body.modelVersion, 'gemini-flash-latest')

    assert.equal(upstream.length, 1)
    const { url, options } = upstream[0]
    assert.equal(
      url,
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-flash-latest:generateContent'
    )
    assert.ok(!url.includes(SECRET))
    assert.ok(!url.includes('key='))
    assert.equal(options.headers['x-goog-api-key'], SECRET)
    assert.ok(options.signal instanceof AbortSignal)
    const forwarded = JSON.parse(options.body)
    assert.deepEqual(Object.keys(forwarded).sort(), [
      'contents',
      'generationConfig',
      'systemInstruction',
    ])
    assert.equal(forwarded.tools, undefined)
    assert.deepEqual(forwarded.contents, validBody.contents)
  })
})

test('sanitizes upstream failures without leaking provider text or secrets', async () => {
  await withServer({ GEMINI_API_KEY: SECRET }, async ({ post, state }) => {
    for (const [upstreamStatus, expected] of [
      [401, 502],
      [403, 502],
      [500, 502],
      [429, 429],
      [404, 404],
      [400, 400],
    ]) {
      state.status = upstreamStatus
      const response = await post(validBody)
      assert.equal(response.status, expected, `upstream ${upstreamStatus}`)
      const text = await response.text()
      assert.ok(!text.includes(SECRET))
      assert.ok(!text.includes('Raw provider detail'))
      assert.equal(typeof JSON.parse(text).error, 'string')
    }
    state.status = 200
    state.body = 'not-an-object'
    const odd = await post(validBody)
    assert.equal(odd.status, 200)
    assert.deepEqual((await odd.json()).candidates, [])
  })
})

test('aborts the upstream request when the client disconnects', async () => {
  await withServer(
    { GEMINI_API_KEY: SECRET },
    async ({ url, upstream, state, clientFetch, authHeaders }) => {
      state.hang = true
      const client = new AbortController()
      const pending = clientFetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders },
        body: JSON.stringify(validBody),
        signal: client.signal,
      }).catch((error) => error)
      while (!upstream.length) await new Promise((resolve) => setTimeout(resolve, 5))
      const signal = upstream[0].options.signal
      assert.equal(signal.aborted, false)
      client.abort()
      await pending
      for (let i = 0; i < 100 && !signal.aborted; i++)
        await new Promise((resolve) => setTimeout(resolve, 5))
      assert.equal(signal.aborted, true)
    }
  )
})
