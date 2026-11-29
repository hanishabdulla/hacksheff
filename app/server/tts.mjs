import {
  authenticate,
  boundedEnv,
  failure,
  HttpError,
  json,
  readJson,
  requestDeadline,
  withSignal,
} from './security.mjs'
import { reservePaidUsage } from './limits.mjs'
/** ElevenLabs credentials and voice identity remain server-only; the shared demo session protects billing. */
export async function handleTts(req, res, env = process.env) {
  res.setHeader('Cache-Control', 'no-store')
  let deadline, release
  try {
    if (req.method !== 'POST') throw new HttpError(405, 'Use POST.')
    const session = authenticate(req, env)
    if (!env.ELEVENLABS_API_KEY)
      throw new HttpError(503, 'Tutor voice is not configured. Text is still available.')
    deadline = requestDeadline(req, res, boundedEnv(env, 'CHALK_TTS_TIMEOUT_MS', 25000, 25000))
    const input = await readJson(req, 10000, deadline.signal)
    if (
      !input ||
      typeof input !== 'object' ||
      Array.isArray(input) ||
      Object.keys(input).some((k) => k !== 'text') ||
      typeof input.text !== 'string' ||
      !input.text.trim() ||
      input.text.length > 1600
    )
      throw new HttpError(400, 'Speech must contain 1–1600 characters.')
    release = await reservePaidUsage(req, env, session.id, Math.max(64, input.text.length))
    const voice = env.ELEVENLABS_VOICE_ID || 'JBFqnCBsd6RMkjVDRZzb'
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(voice))
      throw new HttpError(503, 'Tutor voice configuration is invalid.')
    deadline.signal.throwIfAborted()
    const upstream = await withSignal(
      fetch(
        `https://api.elevenlabs.io/v1/text-to-speech/${voice}/with-timestamps?output_format=mp3_44100_128`,
        {
          method: 'POST',
          signal: deadline.signal,
          headers: { 'xi-api-key': env.ELEVENLABS_API_KEY, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            text: input.text,
            model_id: env.ELEVENLABS_MODEL_ID || 'eleven_flash_v2_5',
            voice_settings: { stability: 0.55, similarity_boost: 0.75 },
          }),
        }
      ),
      deadline.signal
    )
    if (!upstream.ok) {
      void upstream.body?.cancel().catch(() => {})
      throw new HttpError(
        upstream.status === 429 ? 429 : 502,
        'Tutor voice unavailable. Your answer is shown as text.'
      )
    }
    const result = await withSignal(upstream.json(), deadline.signal)
    if (
      typeof result?.audio_base64 !== 'string' ||
      !result.audio_base64 ||
      result.audio_base64.length > 8000000
    )
      throw new HttpError(502, 'Tutor voice returned no usable audio.')
    json(res, 200, {
      audio_base64: result.audio_base64,
      alignment: result.normalized_alignment || result.alignment || null,
    })
  } catch (error) {
    failure(
      res,
      deadline?.signal.aborted
        ? new HttpError(504, 'Tutor voice took too long. Your answer is still available.')
        : error
    )
  } finally {
    deadline?.dispose()
    if (release) await release().catch(() => {})
  }
}
