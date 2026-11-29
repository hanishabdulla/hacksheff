import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'

export const MARKR_ORIGINS = Object.freeze([
  'https://markr.cydev.cfd',
  'http://localhost:4173',
  'http://localhost:5173',
  'http://localhost:5175',
])
export function mergeApplicationOrigins(application) {
  if (application.app_type !== 'spa') throw new Error('The configured application must be an Auth0 Single Page Application.')
  return Object.fromEntries(['callbacks', 'allowed_logout_urls', 'web_origins'].map(key => {
    const existing = application[key] || []
    if (!Array.isArray(existing) || existing.some(value => typeof value !== 'string')) throw new Error('Unexpected application URL configuration.')
    return [key, [...new Set([...existing, ...MARKR_ORIGINS])]]
  }))
}

async function configure() {
  const tokenPath = process.argv[2]
  if (!tokenPath) throw new Error('Usage: node scripts/configure-auth0.mjs /absolute/path/to/management-token-file')
  try { process.loadEnvFile('.env.local') } catch { /* Environment may already be configured. */ }
  const domain = process.env.VITE_AUTH0_DOMAIN || ''
  const clientId = process.env.VITE_AUTH0_CLIENT_ID || ''
  if (!/^[a-z0-9][a-z0-9.-]*\.[a-z]{2,}$/i.test(domain) || !/^[A-Za-z0-9_-]{8,256}$/.test(clientId)) throw new Error('Configure VITE_AUTH0_DOMAIN and VITE_AUTH0_CLIENT_ID first.')
  const token = (await readFile(tokenPath, 'utf8')).trim()
  if (!token || /\s/.test(token)) throw new Error('Expected one Management API access token.')
  const url = `https://${domain}/api/v2/clients/${encodeURIComponent(clientId)}`
  async function request(method, body) {
    const requestUrl = new URL(url)
    if (method === 'GET') { requestUrl.searchParams.set('fields', 'app_type,callbacks,allowed_logout_urls,web_origins'); requestUrl.searchParams.set('include_fields', 'true') }
    const res = await fetch(requestUrl, {
      method, signal: AbortSignal.timeout(20000),
      headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    })
    if (!res.ok) throw new Error(`Auth0 application settings request returned HTTP ${res.status}. Check tenant and read:clients/update:clients scopes.`)
    return res.json()
  }
  const before = await request('GET')
  const patch = mergeApplicationOrigins(before)
  await request('PATCH', patch)
  const after = await request('GET')
  for (const key of Object.keys(patch)) {
    if (patch[key].some(value => !after[key]?.includes(value))) throw new Error('Auth0 URL readback did not match the requested update.')
  }
  console.log('Verified all four markr origins in callbacks, logout URLs, and web origins. Existing entries preserved.')
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  configure().catch(error => { console.error(error.message); process.exitCode = 1 })
}
