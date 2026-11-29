import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { setSecurityHeaders } from './headers.mjs'

const developmentSecret = randomBytes(32).toString('hex')
const COOKIE = 'chalk_session'
export class HttpError extends Error {
  constructor(status, message, retryAfter) {
    super(message)
    this.status = status
    this.retryAfter = retryAfter
  }
}
export function json(res, status, value) {
  if (res.headersSent || res.writableEnded || res.destroyed) return
  res.statusCode = status
  setSecurityHeaders(res)
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('Content-Type', 'application/json')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.end(JSON.stringify(value))
}
export function failure(res, error) {
  if (error?.retryAfter) res.setHeader('Retry-After', String(error.retryAfter))
  json(res, error instanceof HttpError ? error.status : 503, {
    error:
      error instanceof HttpError ? error.message : 'The AI service is temporarily unavailable.',
  })
}
const equal = (a, b) => {
  const x = Buffer.from(String(a || '')),
    y = Buffer.from(String(b || ''))
  return x.length === y.length && timingSafeEqual(x, y)
}
export function loopbackDevelopment(req, env) {
  const address = req.socket?.remoteAddress || ''
  const local = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(address)
  let host = ''
  try {
    host = new URL('http://' + req.headers.host).hostname
  } catch {
    /* Invalid host is not local. */
  }
  return (
    env.CHALK_DEV === 'true' &&
    env.NODE_ENV !== 'production' &&
    local &&
    ['localhost', '127.0.0.1', '[::1]'].includes(host)
  )
}
export function authConfiguration(req, env) {
  const local = loopbackDevelopment(req, env)
  const secret = env.CHALK_SESSION_SECRET || (local ? developmentSecret : '')
  const code = env.CHALK_DEMO_ACCESS_CODE || ''
  const auth0Configured = Boolean(
    String(env.AUTH0_DOMAIN || env.VITE_AUTH0_DOMAIN || '').trim() &&
      String(env.AUTH0_CLIENT_ID || env.VITE_AUTH0_CLIENT_ID || '').trim()
  )
  let publicOrigin = ''
  try {
    publicOrigin = new URL(env.CHALK_PUBLIC_ORIGIN).origin
  } catch {
    /* Required remotely. */
  }
  return {
    local,
    secret,
    code,
    auth0Configured,
    configured:
      local ||
      Boolean(
        secret.length >= 32 &&
          (code.length >= 8 || auth0Configured) &&
          publicOrigin.startsWith('https://')
      ),
    publicOrigin,
  }
}
export function sameOrigin(req, env) {
  const origin = req.headers.origin
  if (!origin) return // Authenticated mutations still require an unguessable CSRF header.
  const config = authConfiguration(req, env)
  const expected = config.local ? `http://${req.headers.host}` : config.publicOrigin
  if (typeof origin !== 'string' || origin !== expected)
    throw new HttpError(403, 'Same-origin requests only.')
}
const signature = (secret, value) => createHmac('sha256', secret).update(value).digest('base64url')
export function issueSession(req, res, env) {
  const config = authConfiguration(req, env)
  if (!config.configured) throw new HttpError(503, 'Demo access is not configured on this server.')
  const payload = {
    id: randomBytes(18).toString('base64url'),
    exp: Date.now() + 8 * 60 * 60 * 1000,
  }
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url')
  const token = encoded + '.' + signature(config.secret, encoded)
  res.setHeader(
    'Set-Cookie',
    `${COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/api; Max-Age=28800${config.local ? '' : '; Secure'}`
  )
  return { ...payload, csrfToken: signature(config.secret, 'csrf.' + token) }
}
export function readSession(req, env) {
  const config = authConfiguration(req, env)
  if (!config.configured) return null
  const token = String(req.headers.cookie || '')
    .split(';')
    .map((s) => s.trim())
    .find((s) => s.startsWith(COOKIE + '='))
    ?.slice(COOKIE.length + 1)
  if (!token || token.length > 1024) return null
  const [payload, sig, extra] = token.split('.')
  if (extra || !sig || !equal(sig, signature(config.secret, payload))) return null
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString())
    if (
      typeof data.id !== 'string' ||
      !/^[a-zA-Z0-9_-]{24}$/.test(data.id) ||
      !Number.isFinite(data.exp) ||
      data.exp <= Date.now() ||
      data.exp > Date.now() + 8 * 60 * 60 * 1000 + 1000
    )
      return null
    return { ...data, csrfToken: signature(config.secret, 'csrf.' + token) }
  } catch {
    return null
  }
}
export function authenticate(req, env) {
  sameOrigin(req, env)
  const session = readSession(req, env)
  if (!session) throw new HttpError(401, 'Unlock demo access before using cloud AI.')
  if (!equal(req.headers['x-chalk-csrf'], session.csrfToken))
    throw new HttpError(403, 'Refresh demo access and try again.')
  return session
}
export function checkAccessCode(req, env, code) {
  const config = authConfiguration(req, env)
  if (!config.configured) throw new HttpError(503, 'Demo access is not configured on this server.')
  if (!config.local && !equal(code, config.code))
    throw new HttpError(401, 'The demo access code is incorrect.')
}
export async function readJson(req, maxBytes, signal) {
  if (req.headers['content-encoding'] && req.headers['content-encoding'] !== 'identity')
    throw new HttpError(415, 'Compressed request bodies are not supported.')
  if (!/^application\/json(?:\s*;|$)/i.test(String(req.headers['content-type'] || '')))
    throw new HttpError(415, 'Send application/json.')
  const declared = Number(req.headers['content-length'])
  if (declared > maxBytes) throw new HttpError(413, 'Request is too large.')
  const chunks = []
  let size = 0
  const abort = () => req.destroy()
  signal?.addEventListener('abort', abort, { once: true })
  try {
    for await (const chunk of req) {
      signal?.throwIfAborted()
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      size += bytes.length
      if (size > maxBytes) throw new HttpError(413, 'Request is too large.')
      chunks.push(bytes)
    }
    try {
      return JSON.parse(Buffer.concat(chunks).toString())
    } catch {
      throw new HttpError(400, 'Invalid JSON request.')
    }
  } finally {
    signal?.removeEventListener('abort', abort)
  }
}
export function requestDeadline(req, res, ms) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), ms)
  const close = () => {
    if (!res.writableEnded) controller.abort()
  }
  res.on('close', close)
  req.on('aborted', close)
  return {
    signal: controller.signal,
    dispose() {
      clearTimeout(timer)
      res.off('close', close)
      req.off('aborted', close)
    },
  }
}
export function withSignal(promise, signal) {
  if (signal.aborted) {
    void promise.catch(() => {})
    return Promise.reject(signal.reason || new Error('Aborted'))
  }
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason || new Error('Aborted'))
    signal.addEventListener('abort', abort, { once: true })
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
  })
}
export function boundedEnv(env, key, fallback, max) {
  const n = Number(env[key])
  return Number.isFinite(n) && n > 0 ? Math.min(max, Math.floor(n)) : fallback
}
export function clientIdentity(req, env) {
  const ip =
    env.CHALK_TRUST_PROXY === 'true'
      ? String(req.headers['x-forwarded-for'] || '')
          .split(',')[0]
          .trim()
      : req.socket?.remoteAddress
  return createHmac('sha256', env.CHALK_SESSION_SECRET || developmentSecret)
    .update(ip || 'unknown')
    .digest('hex')
    .slice(0, 24)
}
