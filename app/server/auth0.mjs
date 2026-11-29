import { createPublicKey, verify as cryptoVerify } from 'node:crypto'
import { HttpError, withSignal } from './security.mjs'

const JWKS_TTL_MS = 10 * 60 * 1000
const jwksCache = new Map()

export function normalizeAuth0Domain(raw) {
  const cleaned = String(raw || '')
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/+$/, '')
    .toLowerCase()
  return /^[a-z0-9][a-z0-9.-]*\.[a-z]{2,}$/.test(cleaned) ? cleaned : ''
}

export function auth0ServerConfig(env = process.env) {
  const domain = normalizeAuth0Domain(env.AUTH0_DOMAIN || env.VITE_AUTH0_DOMAIN)
  const clientId = String(env.AUTH0_CLIENT_ID || env.VITE_AUTH0_CLIENT_ID || '').trim()
  return {
    enabled: Boolean(domain && clientId),
    domain,
    clientId,
  }
}

function decodeBase64UrlJson(segment) {
  try {
    return JSON.parse(Buffer.from(segment, 'base64url').toString('utf8'))
  } catch {
    throw new HttpError(401, 'Invalid Auth0 token.')
  }
}

async function fetchJwks(domain, transport, signal, forceRefresh = false) {
  const now = Date.now()
  const cached = jwksCache.get(domain)
  if (!forceRefresh && cached && cached.expiresAt > now) return cached.keys
  const response = await withSignal(
    transport(`https://${domain}/.well-known/jwks.json`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal,
    }),
    signal
  )
  if (!response.ok) throw new HttpError(503, 'Could not verify Auth0 signing keys.')
  const body = await withSignal(response.json(), signal)
  if (!body || !Array.isArray(body.keys)) {
    throw new HttpError(503, 'Invalid Auth0 JWKS response.')
  }
  jwksCache.set(domain, { keys: body.keys, expiresAt: now + JWKS_TTL_MS })
  return body.keys
}

export function clearAuth0JwksCache() {
  jwksCache.clear()
}

export async function verifyAuth0IdToken(
  idToken,
  env = process.env,
  { transport = globalThis.fetch, signal = AbortSignal.timeout(5000), nowSeconds = Math.floor(Date.now() / 1000) } = {}
) {
  const config = auth0ServerConfig(env)
  if (!config.enabled) throw new HttpError(503, 'Auth0 is not configured on this server.')
  if (typeof idToken !== 'string' || idToken.length < 20 || idToken.length > 8192) {
    throw new HttpError(401, 'Invalid Auth0 token.')
  }
  const parts = idToken.split('.')
  if (parts.length !== 3) throw new HttpError(401, 'Invalid Auth0 token.')
  const [headerPart, payloadPart, signaturePart] = parts
  const header = decodeBase64UrlJson(headerPart)
  const payload = decodeBase64UrlJson(payloadPart)
  if (header?.alg !== 'RS256' || typeof header?.kid !== 'string' || !header.kid) {
    throw new HttpError(401, 'Unsupported Auth0 token signature.')
  }

  let keys = await fetchJwks(config.domain, transport, signal, false)
  let jwk = keys.find((k) => k?.kid === header.kid && k?.kty === 'RSA')
  if (!jwk) {
    keys = await fetchJwks(config.domain, transport, signal, true)
    jwk = keys.find((k) => k?.kid === header.kid && k?.kty === 'RSA')
  }
  if (!jwk) throw new HttpError(401, 'Unknown Auth0 signing key.')

  let valid = false
  try {
    const publicKey = createPublicKey({ key: jwk, format: 'jwk' })
    valid = cryptoVerify(
      'RSA-SHA256',
      Buffer.from(`${headerPart}.${payloadPart}`),
      publicKey,
      Buffer.from(signaturePart, 'base64url')
    )
  } catch {
    valid = false
  }
  if (!valid) throw new HttpError(401, 'Auth0 token signature verification failed.')

  const expectedIssuer = `https://${config.domain}/`
  if (payload?.iss !== expectedIssuer) {
    throw new HttpError(401, 'Auth0 token issuer mismatch.')
  }
  const aud = payload?.aud
  const audOk =
    aud === config.clientId || (Array.isArray(aud) && aud.includes(config.clientId))
  if (!audOk) {
    throw new HttpError(401, 'Auth0 token audience mismatch.')
  }
  if (typeof payload?.exp !== 'number' || payload.exp <= nowSeconds - 30) {
    throw new HttpError(401, 'Auth0 session expired. Please sign in again.')
  }
  if (typeof payload?.nbf === 'number' && payload.nbf > nowSeconds + 60) {
    throw new HttpError(401, 'Auth0 token is not yet valid.')
  }
  if (typeof payload?.sub !== 'string' || !payload.sub.trim()) {
    throw new HttpError(401, 'Auth0 token missing subject.')
  }
  return {
    sub: payload.sub,
    email: typeof payload.email === 'string' ? payload.email : undefined,
    name: typeof payload.name === 'string' ? payload.name : undefined,
    picture: typeof payload.picture === 'string' ? payload.picture : undefined,
  }
}
