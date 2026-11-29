import {
  authConfiguration,
  sameOrigin,
  readSession,
  readJson,
  checkAccessCode,
  issueSession,
  clientIdentity,
  json,
  failure,
  HttpError,
  requestDeadline,
} from './security.mjs'
import { limiterConfigured, reserveUsage } from './limits.mjs'
export async function handleSession(req, res, env = process.env) {
  res.setHeader('Cache-Control', 'no-store')
  let deadline
  try {
    sameOrigin(req, env)
    if (!['GET', 'POST'].includes(req.method)) throw new HttpError(405, 'Use GET or POST.')
    const auth = authConfiguration(req, env)
    const configured = auth.configured && limiterConfigured(req, env)
    let session = readSession(req, env)
    if (req.method === 'POST') {
      if (!configured)
        throw new HttpError(
          503,
          'Demo access and shared quota protection are not configured on this server.'
        )
      deadline = requestDeadline(req, res, 8000)
      const release = await reserveUsage(req, env, clientIdentity(req, env), 1, 'login')
      try {
        const input = await readJson(req, 2048, deadline.signal)
        if (
          !input ||
          typeof input !== 'object' ||
          Array.isArray(input) ||
          Object.keys(input).some((k) => k !== 'code')
        )
          throw new HttpError(400, 'Invalid session request.')
        checkAccessCode(req, env, input.code)
        session = issueSession(req, res, env)
      } finally {
        await release()
      }
    }
    json(res, 200, {
      authenticated: Boolean(session),
      configured,
      requiresCode: !auth.local,
      ...(session ? { csrfToken: session.csrfToken } : {}),
      gemini: Boolean(env.GEMINI_API_KEY),
      tts: Boolean(env.ELEVENLABS_API_KEY),
    })
  } catch (error) {
    failure(res, error)
  } finally {
    deadline?.dispose()
  }
}
