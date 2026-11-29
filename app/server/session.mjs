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
import { auth0ServerConfig, verifyAuth0IdToken } from './auth0.mjs'
import { limiterConfigured, reserveUsage } from './limits.mjs'

export async function handleSession(req, res, env = process.env) {
  res.setHeader('Cache-Control', 'no-store')
  let deadline
  try {
    sameOrigin(req, env)
    if (!['GET', 'POST'].includes(req.method)) throw new HttpError(405, 'Use GET or POST.')
    const auth = authConfiguration(req, env)
    const auth0 = auth0ServerConfig(env)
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
        const input = await readJson(req, 12288, deadline.signal)
        if (
          !input ||
          typeof input !== 'object' ||
          Array.isArray(input) ||
          Object.keys(input).some((k) => k !== 'code' && k !== 'idToken')
        )
          throw new HttpError(400, 'Invalid session request.')
        if (typeof input.idToken === 'string' && input.idToken.trim()) {
          if (!auth0.enabled) throw new HttpError(400, 'Auth0 sign-in is not configured.')
          await verifyAuth0IdToken(input.idToken.trim(), env, { signal: deadline.signal })
        } else {
          checkAccessCode(req, env, input.code)
        }
        session = issueSession(req, res, env)
      } finally {
        await release()
      }
    }
    json(res, 200, {
      authenticated: Boolean(session),
      configured,
      requiresCode: !auth.local && !auth0.enabled,
      auth0: auth0.enabled,
      ...(session ? { csrfToken: session.csrfToken } : {}),
      gemini: Boolean(env.GEMINI_API_KEY),
      live: Boolean(env.GEMINI_API_KEY),
    })
  } catch (error) {
    failure(res, error)
  } finally {
    deadline?.dispose()
  }
}
