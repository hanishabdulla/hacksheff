import assert from 'node:assert/strict'
import { test } from 'node:test'
import { placeAttachment, placeModelCard } from './placement'

// A column of notes ending at x=650 leaves a 270px strip on the right: just enough for a 240px card
// with gaps and margins. The old 40px grid (x = 56, 96, …) could never land at x=680.
const column = [
  { x: 60, y: 840, w: 590, h: 30 },
  { x: 60, y: 900, w: 590, h: 30 },
  { x: 60, y: 960, w: 590, h: 30 },
  { x: 60, y: 1020, w: 590, h: 200 },
  { x: 60, y: 830, w: 830, h: 0 }, // section divider
  { x: 60, y: 100, w: 830, h: 700 }, // everything above is full
]

test('a model card fits flush against the right margin beside a column of notes', () => {
  const spot = placeAttachment({ x: 60, y: 840, w: 590, h: 380 }, column)
  assert.ok(spot, 'found a spot')
  assert.ok(spot!.x >= 670 && spot!.x + spot!.w <= 920, `inside the free strip: ${JSON.stringify(spot)}`)
  assert.ok(spot!.y >= 850)
})

test('a crowded page gets a smaller model card instead of an error', () => {
  const crowded = [
    { x: 40, y: 40, w: 880, h: 960 },
    { x: 40, y: 1000, w: 600, h: 280 },
  ]
  assert.equal(placeAttachment({ x: 60, y: 100, w: 200, h: 200 }, crowded), null, 'no full-size card')
  const card = placeModelCard({ x: 60, y: 100, w: 200, h: 200 }, crowded)
  assert.ok(card && card.w < 240 && card.x >= 660, `smaller card on the right: ${JSON.stringify(card)}`)
})
