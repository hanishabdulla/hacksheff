import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createServer } from 'node:http'
import { generateKeyPairSync, sign as cryptoSign } from 'node:crypto'
import { clearAuth0JwksCache, normalizeAuth0Domain, verifyAuth0IdToken } from './auth0.mjs'
import { handleSession } from './session.mjs'

const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const publicJwk = { ...publicKey.export({ format: 'jwk' }), kid: 'kid-test-1', use: 'sig', alg: 'RS256' }

function makeJwt(payload, headerOverrides = {}, key = privateKey) {
  const header = { alg: 'RS256', typ: 'JWT', kid: 'kid-test-1', ...headerOverrides }
  const h = Buffer.from(JSON.stringify(header)).toString('base64url')
  const p = Buffer.from(JSON.stringify(payload)).toString('base64url')
  const sig = cryptoSign('RSA-SHA256', Buffer.from(`${h}.${p}`), key).toString('base64url')
  return `${h}.${p}.${sig}`
}

test('normalizeAuth0Domain strips protocol/trailing slashes and rejects invalid hosts', () => {
  assert.equal(normalizeAuth0Domain('https://My-Tenant.uk.auth0.com/'), 'my-tenant.uk.auth0.com')
  assert.equal(normalizeAuth0Domain('not a domain'), '')
  assert.equal(normalizeAuth0Domain(''), '')
})

test('verifyAuth0IdToken verifies RS256 JWKS signatures and rejects tampered/invalid claims', async () => {
  clearAuth0JwksCache()
  const now = Math.floor(Date.now() / 1000)
  const env = { AUTH0_DOMAIN: 'markr-test.uk.auth0.com', AUTH0_CLIENT_ID: 'client-xyz-123' }
  const transport = async (url) => {
    assert.equal(url, 'https://markr-test.uk.auth0.com/.well-known/jwks.json')
    return Response.json({ keys: [publicJwk] })
  }

  const validToken = makeJwt({
    iss: 'https://markr-test.uk.auth0.com/',
    aud: 'client-xyz-123',
    sub: 'auth0|user-42',
    email: 'ada@markr.test',
    name: 'Ada Lovelace',
    exp: now + 3600,
  })
  const user = await verifyAuth0IdToken(validToken, env, { transport, nowSeconds: now })
  assert.equal(user.sub, 'auth0|user-42')
  assert.equal(user.email, 'ada@markr.test')
  assert.equal(user.name, 'Ada Lovelace')

  const wrongAud = makeJwt({
    iss: 'https://markr-test.uk.auth0.com/',
    aud: 'other-client',
    sub: 'auth0|user-42',
    exp: now + 3600,
  })
  await assert.rejects(() => verifyAuth0IdToken(wrongAud, env, { transport, nowSeconds: now }), /audience/i)

  const wrongIss = makeJwt({
    iss: 'https://evil.example.com/',
    aud: 'client-xyz-123',
    sub: 'auth0|user-42',
    exp: now + 3600,
  })
  await assert.rejects(() => verifyAuth0IdToken(wrongIss, env, { transport, nowSeconds: now }), /issuer/i)

  const expired = makeJwt({
    iss: 'https://markr-test.uk.auth0.com/',
    aud: 'client-xyz-123',
    sub: 'auth0|user-42',
    exp: now - 120,
  })
  await assert.rejects(() => verifyAuth0IdToken(expired, env, { transport, nowSeconds: now }), /expired/i)

  const parts = validToken.split('.')
  const tampered = `${parts[0]}.${Buffer.from(JSON.stringify({ iss: 'https://markr-test.uk.auth0.com/', aud: 'client-xyz-123', sub: 'auth0|admin', exp: now + 3600 })).toString('base64url')}.${parts[2]}`
  await assert.rejects(() => verifyAuth0IdToken(tampered, env, { transport, nowSeconds: now }), /signature/i)
})

test('POST /api/session exchanges a verified Auth0 ID token for a signed HttpOnly session cookie', async () => {
  clearAuth0JwksCache()
  const now = Math.floor(Date.now() / 1000)
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    if (String(url) === 'https://markr-session.uk.auth0.com/.well-known/jwks.json') {
      return Response.json({ keys: [publicJwk] })
    }
    return originalFetch(url, init)
  }

  const env = {
    NODE_ENV: 'production',
    AUTH0_DOMAIN: 'markr-session.uk.auth0.com',
    AUTH0_CLIENT_ID: 'client-session-1',
    CHALK_SESSION_SECRET: 's'.repeat(40),
    CHALK_PUBLIC_ORIGIN: 'https://markr.cydev.cfd',
    CHALK_LIMIT_STORE: 'memory',
    CHALK_SINGLE_INSTANCE: 'true',
    CHALK_LIMIT_NAMESPACE: 'auth0-test-' + Math.random().toString(36).slice(2),
    GEMINI_API_KEY: 'private-key',
  }
  const server = createServer((req, res) => handleSession(req, res, env))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${server.address().port}`
  try {
    const getRes = await originalFetch(url + '/api/session')
    const getBody = await getRes.json()
    assert.equal(getBody.configured, true)
    assert.equal(getBody.auth0, true)
    assert.equal(getBody.requiresCode, false)
    assert.equal(getBody.authenticated, false)

    const token = makeJwt({
      iss: 'https://markr-session.uk.auth0.com/',
      aud: 'client-session-1',
      sub: 'auth0|student-1',
      exp: now + 3600,
    })
    const postRes = await originalFetch(url + '/api/session', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://markr.cydev.cfd',
      },
      body: JSON.stringify({ idToken: token }),
    })
    assert.equal(postRes.status, 200)
    const postBody = await postRes.json()
    assert.equal(postBody.authenticated, true)
    assert.ok(typeof postBody.csrfToken === 'string' && postBody.csrfToken.length > 10)
    assert.match(postRes.headers.get('set-cookie') || '', /HttpOnly; SameSite=Strict/)
  } finally {
    globalThis.fetch = originalFetch
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
  }
})
