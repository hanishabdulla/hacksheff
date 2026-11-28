/** Same-origin proxy shared by Vite and the production Node server. No credentials reach Vite's client env. */
export async function handleTts(req, res, env = process.env) {
  res.setHeader('Cache-Control', 'no-store')
  const fail = (status, error) => {
    res.statusCode = status
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ error }))
  }
  if (req.method !== 'POST') return fail(405, 'Use POST.')
  if (req.headers.origin) {
    try {
      if (new URL(req.headers.origin).host !== req.headers.host)
        return fail(403, 'Same-origin requests only.')
    } catch {
      return fail(403, 'Invalid request origin.')
    }
  }
  if (!env.ELEVENLABS_API_KEY)
    return fail(503, 'Tutor voice is not configured. Text is still available.')
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 25_000)
  res.on('close', () => {
    if (!res.writableEnded) controller.abort()
  })
  try {
    let body = ''
    for await (const chunk of req) {
      body += chunk
      if (Buffer.byteLength(body) > 10_000) return fail(413, 'Question is too long.')
    }
    let input
    try {
      input = JSON.parse(body)
    } catch {
      return fail(400, 'Invalid request.')
    }
    if (typeof input.text !== 'string' || !input.text.trim() || input.text.length > 1600)
      return fail(400, 'Speech must contain 1–1600 characters.')
    const voice = encodeURIComponent(env.ELEVENLABS_VOICE_ID || 'JBFqnCBsd6RMkjVDRZzb')
    const upstream = await fetch(
      `https://api.elevenlabs.io/v1/text-to-speech/${voice}/with-timestamps?output_format=mp3_44100_128`,
      {
        method: 'POST',
        signal: controller.signal,
        headers: { 'xi-api-key': env.ELEVENLABS_API_KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: input.text,
          model_id: env.ELEVENLABS_MODEL_ID || 'eleven_flash_v2_5',
          voice_settings: { stability: 0.55, similarity_boost: 0.75 },
        }),
      }
    )
    if (!upstream.ok)
      return fail(
        upstream.status === 429 ? 429 : 502,
        upstream.status === 429
          ? 'Tutor voice is busy. Please retry shortly.'
          : 'Tutor voice unavailable. Your answer is shown as text.'
      )
    const result = await upstream.json()
    if (!result.audio_base64) return fail(502, 'Tutor voice returned no audio.')
    res.setHeader('Content-Type', 'application/json')
    res.end(
      JSON.stringify({
        audio_base64: result.audio_base64,
        alignment: result.normalized_alignment || result.alignment || null,
      })
    )
  } catch {
    if (!res.destroyed)
      fail(
        controller.signal.aborted ? 504 : 502,
        'Tutor voice could not connect. Your answer is still available.'
      )
  } finally {
    clearTimeout(timeout)
  }
}
