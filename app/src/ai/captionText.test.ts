import test from 'node:test'
import assert from 'node:assert/strict'
import { plainCaptionText } from './captionText'

test('captions drop LaTeX delimiters and render common symbols', () => {
  assert.equal(plainCaptionText('$T$ represents the time'), 'T represents the time')
  assert.equal(plainCaptionText('so $T = 2\\pi \\sqrt{L/g}$ here'), 'so T = 2π √(L/g) here')
  assert.equal(plainCaptionText('It costs $5 and $10'), 'It costs $5 and $10')
  assert.equal(plainCaptionText('plain text'), 'plain text')
})
