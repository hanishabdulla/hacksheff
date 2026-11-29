import { ENGLISH_ONLY } from './language'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  AI_MODELS,
  AIServiceError,
  authenticatedFetch,
  createAIClient,
  ensureDemoSession,
  getDemoSession,
  subscribeDemoSession,
} from './service'

const unlocked = {
  authenticated: true,
  configured: true,
  requiresCode: false,
  csrfToken: 'session-specific-csrf',
  gemini: true,
  live: true,
}
async function unlock() {
  const original = globalThis.fetch
  globalThis.fetch = async () => Response.json(unlocked)
  try {
    await getDemoSession()
  } finally {
    globalThis.fetch = original
  }
}
test('shared client obtains a loopback session, sends CSRF without any provider key, and exposes SDK text/function getters', async () => {
  const original = globalThis.fetch,
    requests: Array<{ path: string; init: RequestInit }> = []
  globalThis.fetch = async (path, init = {}) => {
    requests.push({ path: String(path), init })
    if (path === '/api/session' && init.method === 'GET')
      return Response.json({ ...unlocked, authenticated: false, csrfToken: undefined })
    if (path === '/api/session') return Response.json(unlocked)
    return Response.json({
      candidates: [
        {
          content: {
            role: 'model',
            parts: [
              { text: 'Grounded answer.' },
              { functionCall: { name: 'highlight', args: { target: '5x' } } },
            ],
          },
        },
      ],
    })
  }
  try {
    // A fresh server status prevents global session cache from hiding the handshake.
    await getDemoSession()
    const session = await ensureDemoSession()
    assert.equal(session.authenticated, true)
    const response = await createAIClient().models.generateContent({
      model: AI_MODELS.flash,
      contents: 'Explain this.',
      config: {
        systemInstruction: 'You are Chalk.',
        tools: [{ functionDeclarations: [{ name: 'highlight' }] }],
        responseMimeType: 'application/json',
      },
    })
    const body = JSON.parse(requests.at(-1)!.init.body as string)
    assert.deepEqual(body.contents, [{ role: 'user', parts: [{ text: 'Explain this.' }] }])
    assert.deepEqual(body.systemInstruction, { parts: [{ text: 'You are Chalk.' }, { text: ENGLISH_ONLY }] })
    assert.equal(body.tools[0].functionDeclarations[0].name, 'highlight')
    const headers = new Headers(requests.at(-1)!.init.headers)
    assert.equal(headers.get('X-Chalk-CSRF'), unlocked.csrfToken)
    assert.equal(headers.has('x-goog-api-key'), false)
    assert.equal(requests.at(-1)!.init.credentials, 'same-origin')
    assert.equal(response.functionCalls?.[0].name, 'highlight')
    assert.equal(response.candidates?.[0].content?.parts?.[0].text, 'Grounded answer.')
    const textOnly = Object.assign(Object.create(Object.getPrototypeOf(response)), {
      candidates: [{ content: { parts: [{ text: 'Grounded ' }, { text: 'answer.' }] } }],
    })
    assert.equal(textOnly.text, 'Grounded answer.')
    assert.ok(requests.every((r) => r.path.startsWith('/api/')))
  } finally {
    globalThis.fetch = original
  }
})
test('session unlock requires a remote code and never persists that code to another AI request', async () => {
  const original = globalThis.fetch,
    bodies: unknown[] = []
  globalThis.fetch = async (_path, init = {}) => {
    if (init.method === 'GET')
      return Response.json({
        ...unlocked,
        authenticated: false,
        requiresCode: true,
        csrfToken: undefined,
      })
    bodies.push(JSON.parse(init.body as string))
    return Response.json(unlocked)
  }
  try {
    await getDemoSession()
    assert.equal((await ensureDemoSession()).authenticated, false)
    assert.equal(bodies.length, 0)
    assert.equal((await ensureDemoSession('private-demo-code')).authenticated, true)
    assert.deepEqual(bodies, [{ code: 'private-demo-code' }])
  } finally {
    globalThis.fetch = original
  }
})
test('cancellation and deadlines race a fetch that ignores its AbortSignal, including body reads', async () => {
  await unlock()
  const controller = new AbortController()
  let passed!: AbortSignal
  const hanging = createAIClient({
    fetch: async (_path, init) => {
      passed = init!.signal!
      return new Promise<Response>(() => {})
    },
  })
  const promise = hanging.models.generateContent({
    model: AI_MODELS.flash,
    contents: 'x',
    config: { abortSignal: controller.signal },
  })
  controller.abort()
  await assert.rejects(promise, { name: 'AbortError' })
  assert.equal(passed.aborted, true)
  const deadline = createAIClient({
    timeoutMs: 5,
    fetch: async () => new Promise<Response>(() => {}),
  })
  await assert.rejects(
    deadline.models.generateContent({ model: AI_MODELS.flash, contents: 'x' }),
    (error) => error instanceof AIServiceError && error.status === 504
  )
  const bodyDeadline = createAIClient({
    timeoutMs: 5,
    fetch: async () => ({ ok: true, json: () => new Promise(() => {}) }) as Response,
  })
  await assert.rejects(
    bodyDeadline.models.generateContent({ model: AI_MODELS.flash, contents: 'x' }),
    (error) => error instanceof AIServiceError && error.status === 504
  )
})
test('provider details stay private, error statuses remain actionable, and external endpoints receive no credentials', async () => {
  await unlock()
  for (const status of [400, 404, 413, 429, 503]) {
    const client = createAIClient({
      fetch: async () => Response.json({ error: 'private-provider-secret' }, { status }),
    })
    await assert.rejects(
      client.models.generateContent({ model: AI_MODELS.flash, contents: 'x' }),
      (error) =>
        error instanceof AIServiceError &&
        error.status === status &&
        !error.message.includes('private')
    )
  }
  assert.throws(
    () => createAIClient({ baseUrl: 'https://untrusted.example/api/gemini' }),
    /same-origin/
  )
  await assert.rejects(authenticatedFetch('//untrusted.example/api/live-token'), /same-origin/)
})

test('shared authenticated response keeps cancellation active after headers while its body is read', async () => {
  await unlock()
  const original = globalThis.fetch,
    controller = new AbortController()
  let canceled = false
  globalThis.fetch = async () =>
    new Response(
      new ReadableStream({
        cancel() {
          canceled = true
        },
      })
    )
  try {
    const response = await authenticatedFetch('/api/live-token', { signal: controller.signal })
    const body = response.json()
    controller.abort()
    await assert.rejects(body, { name: 'AbortError' })
    assert.equal(canceled, true)
  } finally {
    globalThis.fetch = original
  }
})

test('shared authenticated response retains its deadline through a stalled body', async (t) => {
  await unlock()
  const original = globalThis.fetch
  globalThis.fetch = async () => new Response(new ReadableStream({ start() {} }))
  t.mock.timers.enable({ apis: ['setTimeout'] })
  try {
    const response = await authenticatedFetch('/api/live-token')
    const body = response.json()
    t.mock.timers.tick(60_001)
    await assert.rejects(body, (error) => error instanceof AIServiceError && error.status === 504)
  } finally {
    globalThis.fetch = original
    t.mock.timers.reset()
  }
})

test('an expired signed session notifies the UI so remote access can be unlocked again', async () => {
  await unlock()
  const original = globalThis.fetch,
    states: Array<{ authenticated: boolean } | null> = []
  const unsubscribe = subscribeDemoSession((value) => states.push(value))
  globalThis.fetch = async () => Response.json({ error: 'expired' }, { status: 401 })
  try {
    const response = await authenticatedFetch('/api/live-token')
    await response.json()
    assert.equal(states.at(-1)?.authenticated, false)
  } finally {
    unsubscribe()
    globalThis.fetch = original
  }
})

test('a stale unauthorized reply cannot invalidate a newly unlocked session', async () => {
  await unlock()
  const original = globalThis.fetch,
    states: Array<{ authenticated: boolean } | null> = []
  const unsubscribe = subscribeDemoSession((value) => states.push(value))
  let finish!: (response: Response) => void
  globalThis.fetch = async (path) =>
    path === '/api/session'
      ? Response.json({ ...unlocked, csrfToken: 'newly-unlocked-token' })
      : new Promise<Response>((resolve) => {
          finish = resolve
        })
  try {
    const old = authenticatedFetch('/api/live-token')
    await ensureDemoSession('private-code')
    finish(Response.json({ error: 'expired previous session' }, { status: 401 }))
    await (await old).json()
    assert.equal(states.length, 1)
    assert.equal(states[0]?.authenticated, true)
  } finally {
    unsubscribe()
    globalThis.fetch = original
  }
})

test('English policy survives custom prompts and retries clearly non-English generated prose once', async () => {
  await unlock()
  const bodies: any[] = []
  const client = createAIClient({ fetch: async (_path, init) => {
    bodies.push(JSON.parse(String(init?.body)))
    return Response.json({candidates:[{content:{parts:[{text:bodies.length===1?'これは日本語の長い説明であり英語ではありません。':'The force points towards equilibrium.'}]}}]})
  } })
  const response = await client.models.generateContent({model:AI_MODELS.flash,contents:'Explain',config:{systemInstruction:'Custom workspace role.'}})
  assert.equal(bodies.length,2)
  assert(bodies[0].systemInstruction.parts.some((p:any)=>p.text===ENGLISH_ONLY))
  assert.equal(response.text,'The force points towards equilibrium.')
})
