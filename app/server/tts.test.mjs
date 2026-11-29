import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createServer } from 'node:http'
import { handleTts } from './tts.mjs'
import { handleSession } from './session.mjs'

test('TTS proxy validates input, keeps secrets upstream, returns alignment and sanitizes errors', async () => {
  const clientFetch = globalThis.fetch
  const upstream = []
  let upstreamStatus = 200
  globalThis.fetch = async (url, options) => {
    upstream.push({ url, options })
    return new Response(
      JSON.stringify(
        upstreamStatus === 200
          ? {
              audio_base64: 'YXVkaW8=',
              normalized_alignment: {
                characters: ['H'],
                character_start_times_seconds: [0],
                character_end_times_seconds: [0.1],
              },
            }
          : { message: 'private provider error', secret: 'secret-test-key' }
      ),
      { status: upstreamStatus, headers: { 'Content-Type': 'application/json' } }
    )
  }
  const env = {
    CHALK_DEV: 'true',
    CHALK_LIMIT_NAMESPACE: 'tts-' + Math.random().toString(36).slice(2),
    ELEVENLABS_API_KEY: 'secret-test-key',
    ELEVENLABS_VOICE_ID: 'voice-id',
    ELEVENLABS_MODEL_ID: 'eleven_flash_v2_5',
  }
  const server = createServer((req, res) =>
    req.url === '/api/session' ? handleSession(req, res, env) : handleTts(req, res, env)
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
    Cookie: login.headers.get('set-cookie').split(';')[0],
    'X-Chalk-CSRF': session.csrfToken,
  }
  const post = (text) =>
    clientFetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders },
      body: JSON.stringify({ text }),
    })
  try {
    assert.equal((await clientFetch(url)).status, 405)
    assert.equal(
      (
        await clientFetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{"text":"Hello"}',
        })
      ).status,
      401
    )
    assert.equal((await post('')).status, 400)
    assert.equal((await post('a'.repeat(1601))).status, 400)
    assert.equal(
      (
        await clientFetch(url, {
          method: 'POST',
          headers: { Origin: 'https://unrelated.example' },
          body: '{}',
        })
      ).status,
      403
    )
    const response = await post('Hello')
    const body = await response.json()
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    assert.deepEqual(body.alignment.characters, ['H'])
    assert.equal(upstream[0].options.headers['xi-api-key'], 'secret-test-key')
    assert.ok(upstream[0].url.includes('/voice-id/with-timestamps'))
    assert.ok(!JSON.stringify(body).includes('secret-test-key'))
    upstreamStatus = 429
    assert.equal((await post('Try again')).status, 429)
    upstreamStatus = 401
    const failed = await post('Hello')
    assert.equal(failed.status, 502)
    assert.ok(!(await failed.text()).includes('secret'))
  } finally {
    globalThis.fetch = clientFetch
    await new Promise((resolve) => server.close(resolve))
  }
})
