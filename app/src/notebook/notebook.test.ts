import assert from 'node:assert/strict'
import { test } from 'node:test'
import { placeAttachment, overlaps, PAPER } from './placement'
import { SilenceDetector, captionCues } from './voice'
import { parseInterpretation } from '../worlds/interpretation'
import { getTextSwipeBounds } from '../worlds/selection'

test('attachment placement prefers right, below, left, above and respects page boundaries', () => {
  const source = { x: 300, y: 300, w: 150, h: 180 },
    size = { w: 100, h: 100 }
  assert.deepEqual(placeAttachment(source, [source], size), { x: 482, y: 300, ...size })
  const right = { x: 482, y: 300, ...size }
  assert.deepEqual(placeAttachment(source, [source, right], size), { x: 300, y: 512, ...size })
  const below = { x: 300, y: 512, ...size }
  assert.deepEqual(placeAttachment(source, [source, right, below], size), {
    x: 168,
    y: 300,
    ...size,
  })
  const p = placeAttachment({ x: 830, y: 1160, w: 90, h: 100 }, [], size)!
  assert.ok(p.x + p.w <= PAPER.w - 40 && p.y + p.h <= PAPER.h - 40)
})
test('crowded page returns an honest placement failure, and scans remaining whitespace', () => {
  assert.equal(placeAttachment({ x: 0, y: 0, w: 100, h: 100 }, [PAPER]), null)
  const occupied = [{ x: 40, y: 150, w: 500, h: 1100 }]
  const p = placeAttachment({ x: 100, y: 200, w: 150, h: 150 }, occupied)!
  assert.ok(p && occupied.every((o) => !overlaps(p, o)))
})
test('silence detector permits natural pauses, times out silence, and bounds recording duration', () => {
  let ended = 0
  const d = new SilenceDetector(() => ended++, 0.015, 1800, 0)
  d.sample(0.03, 500)
  d.sample(0, 2000)
  assert.equal(ended, 0)
  d.sample(0.04, 2100)
  d.sample(0, 3899)
  assert.equal(ended, 0)
  assert.equal(d.sample(0, 3901), true)
  assert.equal(ended, 1)
  const quiet = new SilenceDetector(() => ended++, 0.015, 1800, 0)
  quiet.sample(0, 9999)
  assert.equal(ended, 1)
  quiet.sample(0, 10001)
  assert.equal(ended, 2)
  const long = new SilenceDetector(() => ended++, 0.015, 1800, 0)
  long.sample(0.1, 30001)
  assert.equal(ended, 3)
})
test('captions use provider sentence timestamps and retain every character', () => {
  const text = 'Gravity restores the pendulum. Energy is conserved.'
  const characters = [...text]
  const cues = captionCues({
    characters,
    character_start_times_seconds: characters.map((_, i) => i * 0.05),
    character_end_times_seconds: characters.map((_, i) => (i + 1) * 0.05),
  })
  assert.equal(cues.length, 2)
  assert.equal(cues[0].text, 'Gravity restores the pendulum.')
  assert.equal(cues[1].text, 'Energy is conserved.')
  assert.equal(cues[1].start, 30 * 0.05)
  assert.equal(cues[1].end, text.length * 0.05)
})
test('inspection, hints, annotations and unsupported merging route semantically without a fake simulation', () => {
  for (const intent of ['inspect', 'advise', 'annotate', 'modify_attachment']) {
    const result = parseInterpretation({
      intent,
      confidence: 0.9,
      message: 'An honest contextual answer.',
      scene: null,
    })
    assert.equal(result.intent, intent)
    assert.equal(result.scene, null)
  }
})
test('narrow horizontal Explore swipe selects a padded text region; a tap or diagonal is rejected', () => {
  const p = getTextSwipeBounds(
    [
      { x: 50, y: 30 },
      { x: 100, y: 32 },
      { x: 180, y: 31 },
    ],
    1
  )!
  assert.deepEqual(p, { x: 40, y: 20, w: 150, h: 22 })
  assert.equal(
    getTextSwipeBounds(
      [
        { x: 0, y: 0 },
        { x: 1, y: 1 },
        { x: 2, y: 0 },
      ],
      1
    ),
    null
  )
  assert.equal(
    getTextSwipeBounds(
      [
        { x: 0, y: 0 },
        { x: 50, y: 50 },
        { x: 100, y: 100 },
      ],
      1
    ),
    null
  )
})

test('canceling a pending microphone permission releases a late stream without starting capture', async () => {
  const { AudioEngine } = await import('../ai/audioEngine')
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  let resolveStream!: (stream: unknown) => void,
    stops = 0
  const stream = { getTracks: () => [{ stop: () => stops++ }] }
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      mediaDevices: {
        getUserMedia: () =>
          new Promise((resolve) => {
            resolveStream = resolve
          }),
      },
    },
  })
  const engine = new AudioEngine()
  engine.unlockSync = () => {}
  ;(engine as unknown as { ctx: unknown }).ctx = { audioWorklet: { addModule: async () => {} } }
  try {
    const pending = engine.initMic()
    engine.releaseMic()
    resolveStream(stream)
    assert.equal(await pending, false)
    assert.equal(engine.micReady, false)
    assert.equal(stops, 1)
  } finally {
    if (previous) Object.defineProperty(globalThis, 'navigator', previous)
    else Reflect.deleteProperty(globalThis, 'navigator')
  }
})

test('vertical notebook layout keeps paper centred, fits its width and maps scroll to real pages', async () => {
  const { notebookLayout, pageAtScroll, PAGE_PADDING, PAGE_HEIGHT, PAGE_GAP } = await import(
    './scroll-layout'
  )
  for (const [w, h] of [
    [1000, 652],
    [646, 1012],
    [1440, 900],
  ]) {
    const layout = notebookLayout(w, h, 3)
    assert.ok(layout.left >= 24)
    assert.equal(layout.left * 2 + 960 * layout.zoom, w)
    assert.equal(layout.pitch, PAGE_HEIGHT * layout.zoom + PAGE_GAP)
    assert.equal(pageAtScroll(0, h, layout.pitch, 3), 0)
    assert.equal(pageAtScroll(layout.pitch, h, layout.pitch, 3), 1)
    assert.equal(pageAtScroll(layout.totalHeight - h, h, layout.pitch, 3), 2)
    assert.ok(layout.totalHeight >= PAGE_PADDING * 2 + 3 * PAGE_HEIGHT * layout.zoom)
  }
})
test('paper bounds reject gutter points and clamp exiting ink within the sheet', async () => {
  const { isOnPaper, clampToPaper } = await import('./scroll-layout')
  assert.equal(isOnPaper({ x: -1, y: 100 }), false)
  assert.equal(isOnPaper({ x: 400, y: 1321 }), false)
  assert.equal(isOnPaper({ x: 400, y: 200 }, 4), true)
  assert.deepEqual(clampToPaper({ x: 1300, y: -100 }), { x: 956, y: 4 })
  assert.deepEqual(clampToPaper({ x: 200, y: 1700 }), { x: 200, y: 1316 })
})
