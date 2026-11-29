import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import {
  WIDGET_BRIDGE_SOURCE,
  WIDGET_RUNTIME_SOURCE,
  WIDGET_BRIDGE_HASH,
  WIDGET_RUNTIME_HASH,
} from '../shapes/widgetPrograms.generated'
import { Box, type Editor } from 'tldraw'
import type { AIClient } from '../ai/service'
import {
  clearAiMarks,
  executeCanvasTool,
  generateWidgetHtml,
  groundTarget,
  groundedBox,
  hintToolArguments,
  retryWidgetIfNeeded,
} from '../ai/canvasActions'
import {
  binomialProbability,
  parseWidgetDescriptor,
  polynomialDerivative,
  polynomialValue,
  validateWidgetDescriptor,
  type WidgetDescriptor,
} from '../shapes/widgetSubset'
import {
  injectWidgetSecurityAndBridge,
  isSafeWidgetImage,
  isTrustedLocalWidget,
  readWidgetMessage,
  WIDGET_ERROR_MESSAGE,
} from '../shapes/widgetSecurity'
import { buildLocalSimulation } from './localSimulations'

const graph: WidgetDescriptor = {
  version: 1,
  kind: 'graph',
  title: 'A different polynomial',
  coefficients: [4, -2, 3],
  domain: [-2, 3],
  tangent: true,
}
const client = (generate: (args: unknown) => unknown): AIClient =>
  ({ models: { generateContent: async (args) => generate(args) } }) as AIClient

test('safe descriptor kinds retain authored values and reject code, URLs, unknown fields and unbounded input', () => {
  const examples: WidgetDescriptor[] = [
    graph,
    {
      version: 1,
      kind: 'wave',
      title: 'Wave',
      amplitude: 2,
      frequency: 3,
      wavelength: 4,
      phase: 0,
    },
    { version: 1, kind: 'probability', title: 'Binomial', trials: 5, probability: 0.7 },
    {
      version: 1,
      kind: 'geometry',
      title: 'Triangle',
      points: [
        [0, 1],
        [1, 0],
        [-1, 0],
      ],
      angle: 30,
      scale: 1.2,
    },
    { version: 1, kind: 'sorting', title: 'Sort', values: [9, 1, 5] },
    {
      version: 1,
      kind: 'rc-circuit',
      title: 'RC charging',
      resistance: 2200,
      capacitance: 0.00047,
      voltage: 5,
    },
    {
      version: 1,
      kind: 'illustration',
      title: 'Force',
      elements: [
        { kind: 'circle', x: 200, y: 150, radius: 40, color: '#b5483b' },
        { kind: 'arrow', x: 200, y: 150, x2: 200, y2: 240, color: '#30343b' },
        { kind: 'text', x: 220, y: 215, text: 'mg', color: '#30343b' },
      ],
    },
  ]
  for (const d of examples) assert.deepEqual(validateWidgetDescriptor(d), d)
  for (const patch of [
    { html: '<script>location.href="https://example.test"</script>' },
    { url: 'https://example.test' },
    { coefficients: ['fetch()'] },
    { coefficients: [Infinity] },
    { domain: [1, -1] },
    { tangent: 'true' },
    { oninput: 'alert(1)' },
    { version: 2 },
  ])
    assert.throws(
      () => validateWidgetDescriptor({ ...graph, ...patch }),
      /Invalid educational visual/
    )
  assert.equal(parseWidgetDescriptor('x'.repeat(40_001)), null)
  assert.throws(() =>
    validateWidgetDescriptor({
      ...examples[6],
      elements: [{ kind: 'image', x: 0, y: 0, color: '#30343b', href: 'https://example.test' }],
    })
  )
})

test('trusted polynomial and probability relationships are deterministic', () => {
  assert.equal(polynomialValue([4, -2, 3], 2), 12)
  assert.equal(polynomialDerivative([4, -2, 3], 2), 10)
  assert.equal(binomialProbability(4, 0.5, 2), 0.375)
  assert.equal(binomialProbability(4, 0, 0), 1)
  assert.equal(binomialProbability(4, 1, 4), 1)
  assert.ok(
    Math.abs(
      Array.from({ length: 11 }, (_, k) => binomialProbability(10, 0.3, k)).reduce(
        (a, b) => a + b,
        0
      ) - 1
    ) < 1e-12
  )
})

test('fixed widget assets contain no dynamic execution, navigation or external network capabilities', () => {
  for (const file of ['runtime-v1.js', 'bridge-v1.js']) {
    const program = readFileSync(new URL(`../../public/widgets/${file}`, import.meta.url), 'utf8')
    assert.doesNotThrow(() => new Function(program))
    assert.doesNotMatch(
      program,
      /\b(?:fetch|XMLHttpRequest|WebSocket|EventSource|Worker|SharedWorker|sendBeacon|localStorage|sessionStorage|indexedDB)\b/
    )
    assert.doesNotMatch(
      program,
      /\b(?:eval|import)\s*\(|new\s+Function|\blocation\b|window\.open|\.submit\s*\(/
    )
  }
  const doc = injectWidgetSecurityAndBridge('shape:graph', JSON.stringify(graph))
  assert.equal(
    [...doc.matchAll(/<script>/g)].length,
    2,
    'only the two fixed hash-authorized programs execute'
  )
  assert.doesNotMatch(doc, /<script src=/, 'opaque widget frames never depend on script fetches')
  assert.doesNotMatch(doc, /script-src[^;]*unsafe-inline/)
  for (const [file, source, hash] of [
    ['runtime-v1.js', WIDGET_RUNTIME_SOURCE, WIDGET_RUNTIME_HASH],
    ['bridge-v1.js', WIDGET_BRIDGE_SOURCE, WIDGET_BRIDGE_HASH],
  ]) {
    assert.equal(
      source,
      readFileSync(new URL(`../../public/widgets/${file}`, import.meta.url), 'utf8').replace(
        /\r\n?/g,
        '\n'
      )
    )
    assert.equal(hash, 'sha256-' + createHash('sha256').update(source).digest('base64'))
    assert.ok(doc.includes(`'${hash}'`))
    assert.ok(doc.includes(`<script>${source}</script>`))
  }
})

test('saved arbitrary HTML cannot execute resource/navigation/message attacks and exact local templates are the only HTML exception', () => {
  const attack =
    '<meta http-equiv="refresh" content="0;url=https://example.test/nav"><script>fetch("https://example.test/f");location="https://example.test/self";parent.postMessage({type:"chalk-widget-error"},"*")</script><img src="https://example.test/i"><form action="https://example.test/form"></form>'
  const doc = injectWidgetSecurityAndBridge('shape:unsafe', attack)
  assert.match(doc, /Saved visual needs an upgrade/)
  assert.doesNotMatch(doc, /example\.test|http-equiv="refresh"|<img|<form/)
  const local = buildLocalSimulation('wave-oscillation').html
  assert.ok(isTrustedLocalWidget(local))
  assert.ok(!isTrustedLocalWidget(local + attack))
  assert.doesNotMatch(
    injectWidgetSecurityAndBridge('shape:unsafe', local + attack),
    /example\.test/
  )
  const maliciousTitle = '</script><script>location="https://example.test/self"</script>'
  const valid = injectWidgetSecurityAndBridge(
    'shape:data',
    JSON.stringify({ ...graph, title: maliciousTitle })
  )
  assert.ok(valid.includes('\\u003c/script>'))
  assert.ok(!valid.includes('<script>location='))
  for (const script of valid.matchAll(/<script>([\s\S]*?)<\/script>/g))
    assert.doesNotThrow(() => new Function(script[1]))
  assert.ok(isSafeWidgetImage('data:image/png;base64,AAAA'))
  for (const image of [
    'https://example.test',
    'javascript:alert(1)',
    'data:image/svg+xml;base64,AAAA',
    'blob:foo',
  ])
    assert.ok(!isSafeWidgetImage(image))
})

test('widget generation repairs one malformed descriptor and never passes through supplied HTML', async () => {
  let calls = 0
  const ai = client(() => ({
    text:
      ++calls === 1 ? '<script>location="https://example.test"</script>' : JSON.stringify(graph),
  }))
  assert.deepEqual(
    JSON.parse(await generateWidgetHtml(ai, 'mock', 'Graph', '<html>unsafe()</html>', 500, 400)),
    graph
  )
  assert.equal(calls, 2)
  calls = 0
  await assert.rejects(
    generateWidgetHtml(
      client(() => {
        calls++
        return { text: '{}' }
      }),
      'mock',
      'Graph',
      'graph',
      500,
      400
    )
  )
  assert.equal(calls, 2)
  calls = 0
  await assert.rejects(
    generateWidgetHtml(
      client(() => {
        calls++
        return { text: '{}' }
      }),
      'mock',
      'Graph',
      'graph',
      500,
      400,
      'One runtime error'
    )
  )
  assert.equal(calls, 1, 'runtime repair does not recursively retry')
})

test('runtime error repair is bounded, uses descriptors and remains bounded after saved shape restoration', async () => {
  let shape: any = {
    id: 'shape:safe-repair-regression',
    type: 'widget',
    meta: { ai: true, source: 'gemini', widgetSpec: 'Show this polynomial' },
    props: { title: 'Polynomial', w: 500, h: 400, html: JSON.stringify(graph), status: 'ready' },
  }
  const editor = {
    getShape: () => shape,
    updateShape: (update: any) => {
      shape = {
        ...shape,
        meta: update.meta || shape.meta,
        props: { ...shape.props, ...update.props },
      }
    },
  } as unknown as Editor
  let calls = 0
  const ai = client(() => {
    calls++
    return { text: JSON.stringify(graph) }
  })
  await retryWidgetIfNeeded(editor, ai, 'mock', shape.id, 'Canvas failure')
  assert.equal(calls, 1)
  assert.equal(shape.meta.widgetRepairAttempted, true)
  assert.deepEqual(JSON.parse(shape.props.html), graph)
  await retryWidgetIfNeeded(editor, ai, 'mock', shape.id, 'Still broken')
  assert.equal(calls, 1)
  assert.equal(shape.props.status, 'error')
  // A new identity simulates a restored record without an in-memory spec-cache entry.
  shape = { ...shape, id: 'shape:restored-repair-regression' }
  await retryWidgetIfNeeded(editor, ai, 'mock', shape.id, 'Broken after reload')
  assert.equal(calls, 1)
})

test('grounding never silently guesses a centre and deterministic clear preserves student content', async () => {
  const bounds = new Box(100, 200, 400, 600)
  assert.deepEqual(
    groundedBox({ box_2d: [100, 200, 300, 500] }, bounds),
    new Box(180, 260, 120, 120)
  )
  for (const input of [
    { found: false },
    {},
    { box_2d: [0, 0, NaN, 1] },
    { box_2d: [20, 30, 10, 40] },
    { box_2d: [-1, 0, 20, 40] },
  ])
    assert.throws(() => groundedBox(input, bounds))
  await assert.rejects(
    groundTarget(
      client(() => ({ text: '{}' })),
      'mock',
      {} as Editor,
      { bounds, jpegBase64: 'AAAA', isEmpty: false },
      'the wrong term'
    )
  )
  const deleted: string[] = []
  const shapes = [
    { id: 'student-ink', type: 'draw', meta: {} },
    { id: 'student-text', type: 'text', meta: {} },
    { id: 'circle', type: 'geo', meta: { ai: true } },
    { id: 'arrow', type: 'arrow', meta: { ai: true } },
    { id: 'hint', type: 'text', meta: { ai: true } },
    { id: 'widget', type: 'widget', meta: { ai: true } },
    { id: 'model', type: 'attachment', meta: { ai: true } },
    { id: 'image', type: 'image', meta: { ai: true } },
  ]
  const editor = {
    getCurrentPageShapes: () => shapes,
    deleteShapes: (ids: string[]) => {
      deleted.push(...ids)
      for (const id of ids)
        shapes.splice(
          shapes.findIndex((shape) => shape.id === id),
          1
        )
    },
  } as unknown as Editor
  assert.equal(clearAiMarks(editor), 3)
  assert.deepEqual(deleted, ['circle', 'arrow', 'hint'])
  assert.deepEqual(
    shapes.map((shape) => shape.id),
    ['student-ink', 'student-text', 'widget', 'model', 'image']
  )
  assert.equal(
    await executeCanvasTool(
      editor,
      null,
      'mock',
      '',
      { bounds, jpegBase64: '', isEmpty: true },
      { name: 'clear_my_marks', args: {} }
    ),
    'Cleared 0 AI marks.'
  )
  assert.equal(shapes.length, 5, 'the original tool uses the same safe annotation-only clear')
  assert.equal(
    hintToolArguments('add_note', { text: 'f′(x)=6x' }).text,
    'Which rule applies to this step?'
  )
  assert.equal(hintToolArguments('draw_arrow', { label: '6x' }).label, '')
  const frame = {} as MessageEventSource,
    root = {
      querySelectorAll: () => [{ contentWindow: frame, dataset: { chalkWidget: 'shape:a' } }],
    } as unknown as ParentNode
  assert.equal(
    readWidgetMessage(
      {
        source: frame,
        data: { type: WIDGET_ERROR_MESSAGE, shapeId: 'shape:a', error: 'x'.repeat(401) },
      },
      WIDGET_ERROR_MESSAGE,
      root
    ),
    null
  )
})
