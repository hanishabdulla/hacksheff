import { WIDGET_SCRIPT_HASHES } from './widget-hashes.generated.mjs'

// Only reviewed, fixed local programs are authorized; model-authored executable code is never hashed.
if (
  !Array.isArray(WIDGET_SCRIPT_HASHES) ||
  WIDGET_SCRIPT_HASHES.length !== 2 ||
  new Set(WIDGET_SCRIPT_HASHES).size !== 2 ||
  WIDGET_SCRIPT_HASHES.some((hash) => !/^sha256-[A-Za-z0-9+/]{43}=$/.test(hash))
)
  throw new Error('Build the trusted widget script hashes before starting the server.')
const widgetScriptSources = WIDGET_SCRIPT_HASHES.map((hash) => `'${hash}'`).join(' ')
export const CONTENT_SECURITY_POLICY = `default-src 'self'; script-src 'self' 'wasm-unsafe-eval' ${widgetScriptSources}; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; media-src 'self' blob:; font-src 'self' data:; connect-src 'self' wss://generativelanguage.googleapis.com https://*.auth0.com; worker-src 'self' blob:; frame-src 'self' blob: https://*.auth0.com; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'self'`
// OCCT's bundled Emscripten loader uses new Function inside its dedicated worker.
// Never relax the parent application or arbitrary worker/document responses.
export const OCCT_WORKER_CONTENT_SECURITY_POLICY =
  "default-src 'self'; script-src 'self' 'unsafe-eval' 'wasm-unsafe-eval'; connect-src 'self'; worker-src 'self' blob:; object-src 'none'; base-uri 'none'"
export function setSecurityHeaders(res, pathname = '') {
  res.setHeader(
    'Content-Security-Policy',
    pathname === '/occt/worker.js' ? OCCT_WORKER_CONTENT_SECURITY_POLICY : CONTENT_SECURITY_POLICY
  )
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Referrer-Policy', 'same-origin')
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(self), geolocation=()')
}
