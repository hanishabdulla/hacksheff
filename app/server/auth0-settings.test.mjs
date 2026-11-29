import assert from 'node:assert/strict'
import test from 'node:test'
import { mergeApplicationOrigins, MARKR_ORIGINS } from '../scripts/configure-auth0.mjs'

test('Auth0 configuration merges all callback/logout/web origins without dropping existing entries', () => {
  const original = { app_type: 'spa', callbacks: ['https://preview.example/callback', MARKR_ORIGINS[0]], allowed_logout_urls: ['https://old.example'], web_origins: ['https://preview.example'], name: 'Preserve me' }
  const patch = mergeApplicationOrigins(original)
  assert.deepEqual(Object.keys(patch).sort(), ['allowed_logout_urls', 'callbacks', 'web_origins'])
  for (const key of Object.keys(patch)) {
    for (const url of [...original[key], ...MARKR_ORIGINS]) assert.ok(patch[key].includes(url))
    assert.equal(new Set(patch[key]).size, patch[key].length)
  }
  assert.equal(original.callbacks.length, 2)
  assert.throws(() => mergeApplicationOrigins({ app_type: 'regular_web' }))
  assert.throws(() => mergeApplicationOrigins({ app_type: 'spa', callbacks: 'bad' }))
})
