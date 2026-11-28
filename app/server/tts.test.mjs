import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createServer } from 'node:http'
import { handleTts } from './tts.mjs'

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
  const server = createServer((req, res) =>
    handleTts(req, res, {
      ELEVENLABS_API_KEY: 'secret-test-key',
      ELEVENLABS_VOICE_ID: 'voice-id',
      ELEVENLABS_MODEL_ID: 'eleven_flash_v2_5',
    })
  )
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${server.address().port}`
  const post = (text) =>
    clientFetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
    })
  try {
    assert.equal((await clientFetch(url)).status, 405)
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
