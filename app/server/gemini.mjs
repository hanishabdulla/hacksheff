/**
 * Optional same-origin Gemini proxy shared by Vite and the production Node server.
 * The key lives only in server env (GEMINI_API_KEY, never VITE_-prefixed) and is sent upstream
 * in the x-goog-api-key header; it never appears in a URL, a response body or a log line.
 */
const MAX_BODY_BYTES = 8 * 1024 * 1024 // Cropped PNG + short WAV, base64-encoded.
const MAX_CONTENTS = 16
const MAX_PARTS = 16
const MODEL_PATTERN = /^gemini-[a-z0-9][a-z0-9.-]{0,63}$/i
const UPSTREAM = 'https://generativelanguage.googleapis.com/v1beta/models'

function isPart(part) {
  if (!part || typeof part !== 'object' || Array.isArray(part)) return false
  if (typeof part.text === 'string') return true
  const data = part.inlineData
  return Boolean(
    data &&
      typeof data === 'object' &&
      typeof data.mimeType === 'string' &&
      /^(image|audio)\/[a-z0-9.+-]+$/i.test(data.mimeType) &&
      typeof data.data === 'string'
  )
}

function isContent(content) {
  return Boolean(
    content &&
      typeof content === 'object' &&
      (content.role === undefined || content.role === 'user' || content.role === 'model') &&
      Array.isArray(content.parts) &&
      content.parts.length > 0 &&
      content.parts.length <= MAX_PARTS &&
      content.parts.every(isPart)
  )
}

function plainObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : undefined
}

export async function handleGemini(req, res, env = process.env) {
  res.setHeader('Cache-Control', 'no-store')
  const fail = (status, error) => {
    if (res.headersSent || res.writableEnded) return
    res.statusCode = status
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ error }))
  }
  if (req.headers.origin) {
    try {
      if (new URL(req.headers.origin).host !== req.headers.host)
        return fail(403, 'Same-origin requests only.')
    } catch {
      return fail(403, 'Invalid request origin.')
    }
  }
  if (req.method === 'GET') {
    res.statusCode = 200
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ configured: Boolean(env.GEMINI_API_KEY) }))
    return
  }
  if (req.method !== 'POST') return fail(405, 'Use GET or POST.')
  if (!env.GEMINI_API_KEY)
    return fail(503, 'Server-side Gemini is not configured. Add a browser key in Settings.')

  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 25_000)
  res.on('close', () => {
    if (!res.writableEnded) controller.abort()
  })
  try {
    const chunks = []
    let size = 0
    for await (const chunk of req) {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
      size += buf.length
      if (size > MAX_BODY_BYTES) return fail(413, 'Request is too large.')
      chunks.push(buf)
    }
    let input
    try {
      input = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    } catch {
      return fail(400, 'Invalid request.')
    }
    if (!plainObject(input)) return fail(400, 'Invalid request.')
    if (typeof input.model !== 'string' || !MODEL_PATTERN.test(input.model) || input.model.includes('..'))
      return fail(400, 'Unsupported Gemini model.')
    if (
      !Array.isArray(input.contents) ||
      !input.contents.length ||
      input.contents.length > MAX_CONTENTS ||
      !input.contents.every(isContent)
    )
      return fail(400, 'Request contents are invalid.')

    // Forward only the fields Chalk uses; tools, safety overrides and URLs are never relayed.
    const payload = { contents: input.contents }
    const system = plainObject(input.systemInstruction)
    if (system && Array.isArray(system.parts) && system.parts.every(isPart))
      payload.systemInstruction = { parts: system.parts }
    const config = plainObject(input.generationConfig)
    if (config) payload.generationConfig = config

    const upstream = await fetch(`${UPSTREAM}/${encodeURIComponent(input.model)}:generateContent`, {
      method: 'POST',
      signal: controller.signal,
      headers: { 'x-goog-api-key': env.GEMINI_API_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
    if (!upstream.ok) {
      if (upstream.status === 429)
        return fail(429, 'Gemini reached a rate or quota limit. Wait a moment and try again.')
      if (upstream.status === 404)
        return fail(404, 'The selected Gemini model is unavailable on the server.')
      if (upstream.status === 400)
        return fail(400, 'Gemini could not accept this request. Try selecting the diagram again.')
      return fail(502, 'Server-side Gemini is unavailable. Try again shortly.')
    }
    let result
    try {
      result = await upstream.json()
    } catch {
      return fail(502, 'Gemini returned an unreadable response.')
    }
    res.statusCode = 200
    res.setHeader('Content-Type', 'application/json')
    res.end(
      JSON.stringify({
        candidates: Array.isArray(result?.candidates) ? result.candidates : [],
        ...(result?.promptFeedback ? { promptFeedback: result.promptFeedback } : {}),
        ...(result?.usageMetadata ? { usageMetadata: result.usageMetadata } : {}),
      })
    )
  } catch {
    if (!res.destroyed)
      fail(
        controller.signal.aborted ? 504 : 502,
        controller.signal.aborted
          ? 'Gemini took too long to respond. Try again.'
          : 'Server-side Gemini could not connect. Local tools still work.'
      )
  } finally {
    clearTimeout(timeout)
  }
}
