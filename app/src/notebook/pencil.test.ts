import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  MultiFingerTapRecognizer,
  hoverDotDiameter,
  isPalmContact,
  withinPenGrace,
  PEN_LIFT_GRACE_MS,
} from './pencil'

const pt = (id: number, x = 100, y = 100) => ({ id, x, y })

test('two-finger tap → 2 (undo), three-finger tap → 3 (redo)', () => {
  const r = new MultiFingerTapRecognizer()
  r.start([pt(1), pt(2, 160)], 0)
  assert.equal(r.end(1, 90), null, 'still one finger down')
  assert.equal(r.end(0, 120), 2)

  r.start([pt(3)], 1000)
  r.start([pt(4, 150), pt(5, 200)], 1060) // fingers land slightly apart in time
  assert.equal(r.end(0, 1250), 3)
})

test('scrolls, pinches, slow presses and single taps are not undo/redo', () => {
  const r = new MultiFingerTapRecognizer()
  r.start([pt(1), pt(2, 160)], 0)
  r.move([pt(1, 100, 140), pt(2, 160, 140)]) // two-finger scroll
  assert.equal(r.end(0, 150), null)

  r.start([pt(3), pt(4, 160)], 500)
  assert.equal(r.end(0, 1200), null, 'held too long')

  r.start([pt(5)], 2000)
  assert.equal(r.end(0, 2050), null, 'single finger tap')

  r.start([pt(6)], 3000)
  r.start([pt(7, 150)], 3400) // second finger arrives late: separate intent
  assert.equal(r.end(0, 3450), null)

  r.start([pt(8), pt(9, 150)], 4000)
  r.cancel() // Pencil touched down mid-gesture
  assert.equal(r.end(0, 4100), null)

  r.start([pt(10), pt(11, 150)], 5000)
  assert.equal(r.end(0, 5080, true), null, 'browser cancelled the touches')
})

test('palm and post-Pencil hand contacts are recognised', () => {
  assert.equal(isPalmContact({ radiusX: 8, radiusY: 9 }), false)
  assert.equal(isPalmContact({ radiusX: 31, radiusY: 26 }), true)
  assert.equal(isPalmContact({}), false)
  assert.equal(withinPenGrace(1000, 1000 + PEN_LIFT_GRACE_MS - 1), true)
  assert.equal(withinPenGrace(1000, 1000 + PEN_LIFT_GRACE_MS + 1), false)
  assert.equal(withinPenGrace(Number.NEGATIVE_INFINITY, 5), false)
})

test('hover preview scales with stroke size and zoom', () => {
  assert.ok(hoverDotDiameter('draw', 'l', 1) > hoverDotDiameter('draw', 's', 1))
  assert.ok(hoverDotDiameter('draw', 'm', 2) > hoverDotDiameter('draw', 'm', 0.5))
  assert.ok(hoverDotDiameter('highlight', 'm', 1) > hoverDotDiameter('draw', 'm', 1))
  assert.equal(hoverDotDiameter('eraser', 'm', 1), 14)
  assert.ok(hoverDotDiameter('draw', 's', 0.1) >= 3, 'never vanishes at low zoom')
})

import { notebookLayout, PAGE_WIDTH, SIDE_MARGIN } from './scroll-layout'

test('phones can zoom past the page width and the notebook then scrolls sideways', () => {
  const phone = notebookLayout(393, 600, 3)
  assert.ok(phone.fitZoom < 0.4, 'fits the page on screen by default')
  assert.ok(phone.maxZoom >= 2, 'can zoom in to write comfortably')
  assert.equal(phone.contentWidth, 393, 'no sideways scroll at fit zoom')
  const zoomed = notebookLayout(393, 600, 3, 1.5)
  assert.equal(zoomed.zoom, 1.5)
  assert.equal(zoomed.left, SIDE_MARGIN)
  assert.equal(zoomed.contentWidth, PAGE_WIDTH * 1.5 + 2 * SIDE_MARGIN)
  const desktop = notebookLayout(1400, 900, 3)
  assert.ok(desktop.left > SIDE_MARGIN && desktop.contentWidth === 1400, 'desktop stays centred')
})
