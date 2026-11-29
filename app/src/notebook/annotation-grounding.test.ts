import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Box, type Editor } from 'tldraw'
import type { AIClient } from '../ai/service'
import {
  ANNOTATION_TIMEOUT_MS,
  annotateSelection,
  annotationTargets,
  groundTarget,
  groundTargets,
  type CanvasSnapshot,
  type ToolCallInput,
} from '../ai/canvasActions'

const calls: ToolCallInput[] = [
  { name: 'highlight', args: { target: 'the wrong term', style: 'circle' } },
  {
    name: 'draw_arrow',
    args: { from_target: 'the original function', to_target: 'the wrong term', label: '8x' },
  },
  { name: 'add_note', args: { near_target: 'the wrong term', text: 'f′(x)=8x' } },
]
const snap: CanvasSnapshot = {
  bounds: new Box(100, 200, 400, 600),
  jpegBase64: 'AAAA',
  isEmpty: false,
}
const client = (fn: (input: any) => any): AIClient =>
  ({ models: { generateContent: async (input) => fn(input) } }) as AIClient
const result = {
  targets: [
    { id: 'target-0', found: true, box_2d: [100, 200, 300, 500] },
    { id: 'target-1', found: true, box_2d: [400, 100, 600, 900] },
  ],
}
const editor = { getCurrentPageShapes: () => [] } as unknown as Editor

test('annotation anchors are deduplicated and grounded once, then cached only on the current snapshot', async () => {
  const targets = annotationTargets(calls)
  assert.deepEqual(targets, ['the wrong term', 'the original function'])
  let requests = 0
  const ai = client((input) => {
    requests++
    assert.equal(input.contents[0].parts.filter((p: any) => p.inlineData).length, 1)
    return { text: JSON.stringify(result) }
  })
  const boxes = await groundTargets(ai, 'mock', editor, snap, [...targets, targets[0]])
  assert.equal(requests, 1)
  assert.equal(boxes.size, 2)
  const grounded = { ...snap, groundedTargets: boxes }
  const first = await groundTarget(ai, 'mock', editor, grounded, targets[0])
  first.x = -999
  assert.notEqual((await groundTarget(ai, 'mock', editor, grounded, targets[0])).x, -999)
  await assert.rejects(
    groundTarget(ai, 'mock', editor, grounded, 'unvalidated target'),
    /not validated/
  )
  assert.equal(requests, 1, 'executing each planned mark must not make another image request')
  assert.equal(snap.groundedTargets, undefined)
  assert.throws(
    () => annotationTargets([{ name: 'highlight', args: { target: 'center' } }]),
    /reliable target/
  )
})

test('batch grounding rejects missing, duplicate, unknown, uncertain and malformed boxes before applying any marks', async () => {
  for (const malformed of [
    {},
    { targets: [] },
    { targets: [result.targets[0], result.targets[0]] },
    { targets: [result.targets[0], { ...result.targets[1], id: 'unknown' }] },
    { targets: [result.targets[0], { ...result.targets[1], found: false }] },
    { targets: [result.targets[0], { ...result.targets[1], box_2d: [200, 500, 100, 900] }] },
    { targets: [result.targets[0], { ...result.targets[1], box_2d: [0, -1, 30, 40] }] },
  ])
    await assert.rejects(
      groundTargets(
        client(() => ({ text: JSON.stringify(malformed) })),
        'mock',
        editor,
        snap,
        annotationTargets(calls)
      )
    )
})

test('a complete tutor annotation turn uses exactly two requests and never writes an answer-bearing note', async () => {
  let requests = 0
  const shapes: any[] = []
  const ai = client(() =>
    ++requests === 1 ? { functionCalls: calls } : { text: JSON.stringify(result) }
  )
  const e = {
    getCurrentPageShapes: () => [],
    getViewportPageBounds: () => snap.bounds,
    createShape: (shape: any) => shapes.push(shape),
    animateShape: () => {},
  } as unknown as Editor
  const count = await annotateSelection({
    editor: e,
    ai,
    model: 'mock',
    selection: { bounds: snap.bounds, shapeIds: [], imageDataUrl: 'data:image/png;base64,AAAA' },
    prompt: 'Help me find my mistake',
    message: 'The answer is 8x',
    intent: 'annotate',
    tutorStyle: 'tutor',
  })
  assert.equal(count, 3)
  assert.equal(requests, 2, 'one planning request plus one grounding request')
  assert.equal(shapes.length, 3)
  assert.ok(JSON.stringify(shapes).includes('Which rule applies to this step?'))
  assert.ok(!JSON.stringify(shapes).includes('8x'))
})

test('malformed batch results leave the notebook untouched and cancellation interrupts a non-cooperative provider', async () => {
  let requests = 0,
    edits = 0
  const e = {
    getCurrentPageShapes: () => [],
    createShape: () => {
      edits++
    },
  } as unknown as Editor
  await assert.rejects(
    annotateSelection({
      editor: e,
      ai: client(() => (++requests === 1 ? { functionCalls: calls } : { text: '{}' })),
      model: 'mock',
      selection: { bounds: snap.bounds, shapeIds: [], imageDataUrl: 'data:image/png;base64,AAAA' },
      prompt: 'Help',
      message: 'Hint',
      intent: 'annotate',
    }),
    /could not all be located/
  )
  assert.equal(edits, 0)
  const controller = new AbortController()
  const pending = groundTargets(
    client(() => new Promise(() => {})),
    'mock',
    editor,
    snap,
    ['the wrong term'],
    controller.signal
  )
  controller.abort(new Error('Cancelled test'))
  await assert.rejects(pending, /Cancelled test/)
  const turnController = new AbortController()
  const turn = annotateSelection({
    editor: e,
    ai: client(() => new Promise(() => {})),
    model: 'mock',
    selection: { bounds: snap.bounds, shapeIds: [], imageDataUrl: 'data:image/png;base64,AAAA' },
    prompt: 'Help',
    message: 'Hint',
    intent: 'annotate',
    signal: turnController.signal,
  })
  turnController.abort(new Error('Cancelled turn'))
  await assert.rejects(turn, /Cancelled turn/)
  assert.equal(ANNOTATION_TIMEOUT_MS, 45_000)
  assert.equal(edits, 0)
})
