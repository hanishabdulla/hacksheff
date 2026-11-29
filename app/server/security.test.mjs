import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createServer } from 'node:http'
import { handleSession } from './session.mjs'
import { handleGemini, validateGeminiRequest, payloadForModel } from './gemini.mjs'
import { handleTts } from './tts.mjs'
import { reserveUsage } from './limits.mjs'
import { CONTENT_SECURITY_POLICY } from './headers.mjs'
import { setSecurityHeaders, OCCT_WORKER_CONTENT_SECURITY_POLICY } from './headers.mjs'
import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { WIDGET_SCRIPT_HASHES } from './widget-hashes.generated.mjs'

const request = {
  model: 'gemini-flash-latest',
  contents: [{ parts: [{ text: 'Explain this diagram.' }] }],
  generationConfig: { maxOutputTokens: 100 },
}
test('parent CSP authorizes only the two fixed local widget program digests with no inline wildcard', async () => {
  const expected = []
  for (const name of ['runtime-v1.js', 'bridge-v1.js']) {
    const source = (
      await readFile(new URL('../public/widgets/' + name, import.meta.url), 'utf8')
    ).replace(/\r\n?/g, '\n')
    assert.doesNotMatch(
      source,
      /<\/script/i,
      'Trusted inline program must not terminate its script element.'
    )
    expected.push('sha256-' + createHash('sha256').update(source).digest('base64'))
  }
  assert.deepEqual([...WIDGET_SCRIPT_HASHES].sort(), expected.sort())
  const manifest = JSON.parse(
    await readFile(new URL('../public/widgets/csp-hashes.json', import.meta.url), 'utf8')
  )
  assert.equal(manifest.version, 1)
  assert.deepEqual([...manifest.hashes].sort(), expected)
  const scriptDirective = CONTENT_SECURITY_POLICY.split(';').find((value) =>
    value.trim().startsWith('script-src ')
  )
  assert.equal(scriptDirective.includes("'unsafe-inline'"), false)
  assert.equal(scriptDirective.includes("'unsafe-eval'"), false)
  assert.deepEqual(
    [...scriptDirective.matchAll(/'sha256-([^']+)'/g)].map((match) => 'sha256-' + match[1]).sort(),
    expected
  )
  assert.equal(OCCT_WORKER_CONTENT_SECURITY_POLICY.includes('sha256-'), false)
})
test('only the dedicated local OCCT worker receives unsafe-eval, in Node and scoped Vercel headers', async () => {
  for (const path of [
    '/',
    '/index.html',
    '/api/gemini',
    '/occt/occt-import-js.js',
    '/occt/worker.js',
  ]) {
    const headers = new Map()
    setSecurityHeaders({ setHeader: (name, value) => headers.set(name, value) }, path)
    const policy = headers.get('Content-Security-Policy')
    assert.equal(
      policy,
      path === '/occt/worker.js' ? OCCT_WORKER_CONTENT_SECURITY_POLICY : CONTENT_SECURITY_POLICY
    )
    assert.equal(policy.includes("'unsafe-eval'"), path === '/occt/worker.js')
  }
  const deployment = JSON.parse(await readFile(new URL('../vercel.json', import.meta.url), 'utf8'))
  assert.equal(
    deployment.headers[0].headers.find((h) => h.key === 'Content-Security-Policy').value,
    CONTENT_SECURITY_POLICY
  )
  assert.equal(deployment.headers.at(-1).source, '/occt/worker.js')
  assert.equal(deployment.headers.at(-1).headers[0].value, OCCT_WORKER_CONTENT_SECURITY_POLICY)
  assert.ok(deployment.functions['api/gemini.mjs'].maxDuration >= 120)
})
async function harness(options, run) {
  const env = {
    CHALK_DEV: 'true',
    CHALK_LIMIT_NAMESPACE: Math.random().toString(36).slice(2),
    GEMINI_API_KEY: 'private-provider-key',
    ...options,
  }
  const transport = globalThis.fetch,
    upstream = []
  let provider = async () =>
    Response.json({ candidates: [{ content: { parts: [{ text: 'Response.' }] } }] })
  globalThis.fetch = async (...args) => {
    upstream.push(args)
    return provider(...args)
  }
  const server = createServer((req, res) =>
    req.url === '/api/session'
      ? handleSession(req, res, env)
      : req.url === '/api/tts'
        ? handleTts(req, res, env)
        : handleGemini(req, res, env)
  )
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${server.address().port}`
  let headers = { 'Content-Type': 'application/json' }
  const login = async (code, origin) => {
    const response = await transport(url + '/api/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(origin ? { Origin: origin } : {}) },
      body: JSON.stringify(code === undefined ? {} : { code }),
    })
    const body = await response.json()
    if (response.ok)
      headers = {
        ...headers,
        Cookie: response.headers.get('set-cookie').split(';')[0],
        'X-Chalk-CSRF': body.csrfToken,
      }
    return { response, body }
  }
  const post = (body = request, extra = {}) =>
    transport(url + '/api/gemini', {
      method: 'POST',
      headers: { ...headers, ...extra },
      body: JSON.stringify(body),
    })
  try {
    await run({
      env,
      url,
      headers: () => headers,
      login,
      post,
      upstream,
      transport,
      setProvider: (fn) => {
        provider = fn
      },
    })
  } finally {
    globalThis.fetch = transport
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
  }
}
test('remote production fails closed without demo credentials or durable serverless limits', async () => {
  for (const options of [
    { NODE_ENV: 'production' },
    {
      NODE_ENV: 'production',
      CHALK_DEMO_ACCESS_CODE: 'test-code',
      CHALK_SESSION_SECRET: 's'.repeat(40),
      CHALK_PUBLIC_ORIGIN: 'https://demo.example',
      CHALK_SERVERLESS: 'true',
      CHALK_LIMIT_STORE: 'memory',
      CHALK_SINGLE_INSTANCE: 'true',
    },
  ])
    await harness(options, async ({ login, post, transport, url, upstream }) => {
      const state = await (await transport(url + '/api/session')).json()
      assert.equal(state.configured, false)
      assert.equal((await login('test-code')).response.status, 503)
      assert.equal((await post()).status, 401)
      assert.equal(upstream.length, 0)
    })
})
test('remote demo access requires code, signed HttpOnly cookie, exact origin and CSRF', async () => {
  await harness(
    {
      NODE_ENV: 'production',
      CHALK_DEMO_ACCESS_CODE: 'test-code',
      CHALK_SESSION_SECRET: 's'.repeat(40),
      CHALK_PUBLIC_ORIGIN: 'https://demo.example',
      CHALK_LIMIT_STORE: 'memory',
      CHALK_SINGLE_INSTANCE: 'true',
    },
    async ({ login, post, headers, transport, url, upstream }) => {
      assert.equal((await login('wrong-code', 'https://demo.example')).response.status, 401)
      const authenticated = await login('test-code', 'https://demo.example')
      assert.equal(authenticated.response.status, 200)
      assert.match(
        authenticated.response.headers.get('set-cookie'),
        /HttpOnly; SameSite=Strict; Path=\/api; Max-Age=28800; Secure/
      )
      assert.equal(authenticated.body.authenticated, true)
      assert.equal((await post(request, { Origin: 'https://foreign.example' })).status, 403)
      assert.equal((await post(request, { 'X-Chalk-CSRF': 'forged' })).status, 403)
      assert.equal((await post(request, { Cookie: headers().Cookie + 'forged' })).status, 401)
      assert.equal((await post(request, { Origin: 'https://demo.example' })).status, 200)
      const state = await transport(url + '/api/session', { headers: { Cookie: headers().Cookie } })
      assert.equal((await state.json()).csrfToken, authenticated.body.csrfToken)
      assert.equal(state.headers.get('content-security-policy'), CONTENT_SECURITY_POLICY)
      assert.equal(upstream.length, 1)
    }
  )
})
test('failed access-code attempts have an independent limiter before provider access', async () => {
  await harness(
    {
      NODE_ENV: 'production',
      CHALK_DEMO_ACCESS_CODE: 'test-code',
      CHALK_SESSION_SECRET: 's'.repeat(40),
      CHALK_PUBLIC_ORIGIN: 'https://demo.example',
      CHALK_LIMIT_STORE: 'memory',
      CHALK_SINGLE_INSTANCE: 'true',
    },
    async ({ login, upstream }) => {
      for (let i = 0; i < 5; i++) assert.equal((await login('wrong-code')).response.status, 401)
      const limited = await login('test-code')
      assert.equal(limited.response.status, 429)
      assert.equal(limited.response.headers.get('retry-after'), '60')
      assert.equal(upstream.length, 0)
    }
  )
})
test('request rate and weighted daily budget refuse upstream work, including paid retries', async () => {
  for (const [limit, body] of [
    [{ CHALK_SESSION_REQUESTS_PER_MINUTE: '1' }, request],
    [{ CHALK_SESSION_DAILY_UNITS: '64' }, request],
  ]) {
    await harness(limit, async ({ login, post, upstream }) => {
      await login()
      assert.equal((await post(body)).status, 200)
      assert.equal((await post(body)).status, 429)
      assert.equal(upstream.length, 1)
    })
  }
  await harness(
    { CHALK_SESSION_REQUESTS_PER_MINUTE: '1' },
    async ({ login, post, upstream, setProvider }) => {
      await login()
      setProvider(async () => new Response('', { status: 503 }))
      assert.equal((await post()).status, 429)
      assert.equal(upstream.length, 1)
    }
  )
})
test('concurrency reservations release after successful requests and deadlines', async () => {
  await harness(
    { CHALK_SESSION_CONCURRENCY: '1', CHALK_AI_TIMEOUT_MS: '100' },
    async ({ login, post, upstream, setProvider }) => {
      await login()
      setProvider(
        (_url, options) =>
          new Promise((resolve, reject) =>
            options.signal.addEventListener(
              'abort',
              () => reject(new Error('private network detail')),
              { once: true }
            )
          )
      )
      const pending = post()
      while (!upstream.length) await new Promise((resolve) => setTimeout(resolve, 2))
      assert.equal((await post()).status, 429)
      assert.equal((await pending).status, 504)
      setProvider(async () => Response.json({ candidates: [] }))
      assert.equal((await post()).status, 200)
    }
  )
})
test('unavailable text alias falls back once, while quota and image failures never switch family', async () => {
  await harness({}, async ({ login, post, upstream, setProvider }) => {
    await login()
    setProvider(async (url) =>
      String(url).includes('gemini-flash-latest')
        ? new Response('', { status: 404 })
        : Response.json({ candidates: [] })
    )
    const fallback = await post()
    assert.equal(fallback.status, 200)
    assert.equal((await fallback.json()).modelVersion, 'gemini-3.5-flash-lite')
    assert.equal(upstream.length, 2)
    setProvider(async () => new Response('', { status: 429 }))
    assert.equal((await post()).status, 429)
    assert.equal(upstream.length, 3)
    setProvider(async () => new Response('', { status: 404 }))
    assert.equal(
      (
        await post({
          ...request,
          model: 'gemini-2.5-flash-image',
          generationConfig: { responseModalities: ['IMAGE', 'TEXT'] },
        })
      ).status,
      404
    )
    assert.equal(upstream.length, 4)
  })
})
test('real annotation function declarations, image output and scientific JSON schemas validate; privileged tools do not', () => {
  const body = {
    ...request,
    tools: [
      {
        functionDeclarations: [
          {
            name: 'highlight',
            parameters: { type: 'OBJECT', properties: { target: { type: 'STRING' } } },
          },
        ],
      },
    ],
    toolConfig: { functionCallingConfig: { mode: 'ANY', allowedFunctionNames: ['highlight'] } },
  }
  assert.deepEqual(validateGeminiRequest(body, {}).payload.tools, body.tools)
  const image = {
    ...request,
    model: 'gemini-2.5-flash-image',
    generationConfig: { responseModalities: ['IMAGE', 'TEXT'] },
  }
  assert.deepEqual(validateGeminiRequest(image, {}).payload.generationConfig.responseModalities, [
    'IMAGE',
    'TEXT',
  ])
  assert.throws(
    () => validateGeminiRequest({ ...request, tools: [{ codeExecution: {} }] }, {}),
    /Unsupported/
  )
  assert.throws(
    () =>
      validateGeminiRequest(
        {
          ...request,
          generationConfig: {
            responseMimeType: 'application/json',
            responseJsonSchema: { $ref: 'https://external.example/schema' },
          },
        },
        {}
      ),
    /reference/
  )
  assert.throws(
    () => validateGeminiRequest({ ...request, generationConfig: { candidateCount: 20 } }, {}),
    /limits/
  )
})
test('serverless quota uses one atomic Redis EVAL reservation with expiring leases; outages fail closed', async () => {
  const original = globalThis.fetch,
    calls = []
  const env = {
    CHALK_SERVERLESS: 'true',
    UPSTASH_REDIS_REST_URL: 'https://quota.example',
    UPSTASH_REDIS_REST_TOKEN: 'private-redis-key',
  }
  const req = { headers: {}, socket: { remoteAddress: '127.0.0.1' } }
  try {
    globalThis.fetch = async (url, init) => {
      calls.push(JSON.parse(init.body))
      return Response.json({ result: 1 })
    }
    const release = await reserveUsage(req, env, 'session', 64)
    assert.equal(calls[0][0], 'EVAL')
    assert.equal(calls[0][2], '6')
    assert.match(calls[0][1], /ZREMRANGEBYSCORE/)
    assert.match(calls[0][1], /INCRBY/)
    assert.equal(new Set(calls[0].slice(3, 9).map((k) => k.match(/\{[^}]+\}/)[0])).size, 1)
    await release()
    assert.equal(calls[1][2], '2')
    globalThis.fetch = async () => Response.json({ result: 0 })
    await assert.rejects(reserveUsage(req, env, 'session', 64), { status: 429 })
    globalThis.fetch = async () => {
      throw new Error('private Redis error')
    }
    await assert.rejects(
      reserveUsage(req, env, 'session', 64),
      (error) => error.status === 503 && !error.message.includes('private')
    )
  } finally {
    globalThis.fetch = original
  }
})

test('paid IP budgets persist across fresh sessions and compressed requests are rejected', async () => {
  for (const limit of [{ CHALK_IP_REQUESTS_PER_MINUTE: '1' }, { CHALK_IP_DAILY_UNITS: '64' }]) {
    await harness(limit, async ({ login, post, upstream }) => {
      await login()
      assert.equal((await post()).status, 200)
      await login()
      assert.equal((await post()).status, 429)
      assert.equal(upstream.length, 1)
    })
  }
  await harness({}, async ({ login, post, upstream }) => {
    await login()
    assert.equal((await post(request, { 'Content-Encoding': 'gzip' })).status, 415)
    assert.equal(upstream.length, 0)
  })
})
test('provider requests and body reads terminate even when the transport ignores AbortSignal', async () => {
  await harness(
    {
      CHALK_AI_TIMEOUT_MS: '20',
      CHALK_TTS_TIMEOUT_MS: '20',
      ELEVENLABS_API_KEY: 'private-voice-key',
    },
    async ({ login, post, setProvider, transport, url, headers }) => {
      await login()
      setProvider(async () => new Promise(() => {}))
      assert.equal((await post()).status, 504)
      setProvider(async () => new Response(new ReadableStream({ start() {} })))
      assert.equal((await post()).status, 504)
      setProvider(async () => ({ ok: true, json: () => new Promise(() => {}) }))
      const voice = await transport(url + '/api/tts', {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify({ text: 'Hello' }),
      })
      assert.equal(voice.status, 504)
    }
  )
})
test('modern fallback removes obsolete sampling settings and maps budget to minimal thinking', () => {
  const original = {
    contents: request.contents,
    generationConfig: {
      maxOutputTokens: 1024,
      candidateCount: 1,
      temperature: 0.1,
      topP: 0.9,
      topK: 20,
      thinkingConfig: { thinkingBudget: 0 },
      responseMimeType: 'application/json',
    },
  }
  const modern = payloadForModel(original, 'gemini-3.5-flash-lite')
  assert.deepEqual(modern.generationConfig, {
    maxOutputTokens: 1024,
    responseMimeType: 'application/json',
    thinkingConfig: { thinkingLevel: 'minimal' },
  })
  assert.equal(payloadForModel(original, 'gemini-flash-latest'), original)
  assert.equal(original.generationConfig.temperature, 0.1)
})

test('paid IP concurrency spans different valid sessions and releases after completion', async () => {
  await harness({ CHALK_IP_CONCURRENCY: '1' }, async ({ login, post, upstream, setProvider }) => {
    let finish
    await login()
    setProvider(
      async () =>
        new Promise((resolve) => {
          finish = resolve
        })
    )
    const first = post()
    while (!upstream.length) await new Promise((resolve) => setTimeout(resolve, 2))
    await login()
    assert.equal((await post()).status, 429)
    assert.equal(upstream.length, 1)
    finish(Response.json({ candidates: [] }))
    assert.equal((await first).status, 200)
    setProvider(async () => Response.json({ candidates: [] }))
    assert.equal((await post()).status, 200)
  })
})

test('discarding a failed provider body cannot block an error response or a bounded retry', async () => {
  await harness({}, async ({ login, post, setProvider, upstream }) => {
    await login()
    setProvider(async () => ({
      ok: false,
      status: 429,
      body: { cancel: () => new Promise(() => {}) },
    }))
    assert.equal((await post()).status, 429)
    assert.equal(upstream.length, 1)
    setProvider(async (url) =>
      String(url).includes('gemini-flash-latest')
        ? { ok: false, status: 404, body: { cancel: () => new Promise(() => {}) } }
        : Response.json({ candidates: [] })
    )
    assert.equal((await post()).status, 200)
    assert.equal(upstream.length, 3)
  })
})

test('an accidental image-model fallback configuration cannot change text billing families', async () => {
  await harness(
    { CHALK_GEMINI_FALLBACK: 'gemini-2.5-flash-image' },
    async ({ login, post, setProvider, upstream }) => {
      await login()
      setProvider(async () => new Response('', { status: 404 }))
      assert.equal((await post()).status, 404)
      assert.equal(upstream.length, 1)
    }
  )
})
