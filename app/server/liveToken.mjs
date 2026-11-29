import { GoogleGenAI } from '@google/genai'
import {
  authenticate,
  boundedEnv,
  failure,
  HttpError,
  json,
  requestDeadline,
  sameOrigin,
  withSignal,
} from './security.mjs'
import { reservePaidUsage } from './limits.mjs'

const LIVE_PRIORITY = [
  'gemini-3.8-live',
  'gemini-3.1-flash-live-preview',
  'gemini-2.5-flash-native-audio-latest',
  'gemini-2.5-flash-native-audio-preview-12-2025',
]

let cachedModel = { keyHash: '', model: '', expiresAt: 0 }

async function resolveBestLiveModel(apiKey, signal) {
  const now = Date.now()
  const keyTag = `${apiKey.length}:${apiKey.slice(-6)}`
  if (cachedModel.model && cachedModel.keyHash === keyTag && now < cachedModel.expiresAt) {
    return cachedModel.model
  }
  const fallback = 'gemini-2.5-flash-native-audio-latest'
  try {
    const res = await withSignal(
      fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=200', {
        headers: { 'x-goog-api-key': apiKey },
        signal,
      }),
      signal
    )
    if (!res.ok) return fallback
    const data = await res.json()
    const bidiNames = (data?.models || [])
      .filter((m) => m.supportedGenerationMethods?.includes('bidiGenerateContent'))
      .map((m) => String(m.name || '').replace(/^models\//, ''))
    const chosen =
      LIVE_PRIORITY.find((p) => bidiNames.includes(p)) ||
      bidiNames.find((n) => n.includes('live') || n.includes('native-audio')) ||
      bidiNames[0] ||
      fallback
    cachedModel = { keyHash: keyTag, model: chosen, expiresAt: now + 5 * 60 * 1000 }
    return chosen
  } catch {
    return fallback
  }
}

/**
 * Mints a single-use, short-lived Gemini Live ephemeral auth token on the server so
 * browser clients can open direct full-duplex WebSocket audio/vision sessions without
 * ever receiving the real GEMINI_API_KEY.
 */
export async function handleLiveToken(req, res, env = process.env) {
  res.setHeader('Cache-Control', 'no-store')
  let deadline
  let release = null
  try {
    sameOrigin(req, env)
    const apiKey = (
      env.GEMINI_API_KEY ||
      (env.CHALK_DEV === 'true' ? env.VITE_GEMINI_API_KEY : '') ||
      ''
    ).trim()

    if (req.method === 'GET') {
      return json(res, 200, { configured: Boolean(apiKey) })
    }
    if (req.method !== 'POST') throw new HttpError(405, 'Use GET or POST.')

    const session = authenticate(req, env)
    if (!apiKey) {
      throw new HttpError(503, 'Server-side Gemini is not configured for live 3D voice.')
    }

    deadline = requestDeadline(req, res, boundedEnv(env, 'CHALK_AI_TIMEOUT_MS', 15000, 30000))
    release = await reservePaidUsage(req, env, session.id, 400)
    deadline.signal.throwIfAborted()

    const ai = new GoogleGenAI({ apiKey, httpOptions: { apiVersion: 'v1alpha' } })
    const [token, model] = await Promise.all([
      withSignal(
        ai.authTokens.create({
          config: {
            uses: 1,
            expireTime: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
            newSessionExpireTime: new Date(Date.now() + 2 * 60 * 1000).toISOString(),
            httpOptions: { apiVersion: 'v1alpha' },
          },
        }),
        deadline.signal
      ),
      resolveBestLiveModel(apiKey, deadline.signal),
    ])

    if (!token?.name) {
      throw new HttpError(502, 'Could not mint a live voice session token.')
    }

    json(res, 200, {
      token: token.name,
      model,
      apiVersion: 'v1alpha',
    })
  } catch (error) {
    failure(res, error)
  } finally {
    if (release) await release()
    deadline?.dispose()
  }
}
