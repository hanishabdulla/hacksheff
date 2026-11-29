import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import {
  WIDGET_CSP_META,
  WIDGET_CSP,
  WIDGET_ERROR_MESSAGE,
  injectErrorBridge,
  injectWidgetSecurityAndBridge,
  readWidgetMessage,
} from '../shapes/widgetSecurity'
import {
  LOCAL_SIMULATION_IDS,
  buildLocalSimulation,
  calculusModel,
  findDerivativeMistake,
  gearRatios,
  isVisualRequest,
  matchLocalSimulation,
  waveState,
} from './localSimulations'
import { PAPER, clampRectToPaper, overlaps, placeWidgetOnPaper, type Rect } from './placement'
import { DERIVATIVE_DEMO_LINES } from '../ai/canvasActions'

const REQUIRED_CSP = `<meta http-equiv="Content-Security-Policy" content="${WIDGET_CSP}">`

const EXTERNAL = [
  /https?:\/\//i,
  /\bsrc\s*=\s*["']?\/\//i,
  /<link\b/i,
  /@import/i,
  /\bfetch\s*\(/,
  /XMLHttpRequest/,
  /WebSocket/,
  /\beval\s*\(/,
  /new Function/,
  /\bimport\s*\(/,
  /localStorage/,
]

const insidePaper = (r: Rect) =>
  r.x >= PAPER.x &&
  r.y >= PAPER.y &&
  r.x + r.w <= PAPER.x + PAPER.w &&
  r.y + r.h <= PAPER.y + PAPER.h

test('untrusted widget documents are discarded before the trusted error bridge is loaded', () => {
  assert.equal(WIDGET_CSP_META, REQUIRED_CSP)
  const generated =
    '<!DOCTYPE html><script>early()</script><html lang="en"><head><title>x</title></head><body><canvas></canvas><script>boom()</script></body></html>'
  const out = injectWidgetSecurityAndBridge('shape:abc', generated)
  assert.ok(out.startsWith('<!doctype html>'), 'exactly one doctype stays first (no quirks mode)')
  assert.equal(out.match(/<!doctype/gi)?.length, 1)
  const csp = out.indexOf(REQUIRED_CSP)
  assert.ok(csp > 0, 'CSP meta is injected verbatim')
  assert.ok(csp < out.indexOf('<script'), 'CSP precedes every script, including the bridge')
  assert.ok(out.includes('chalk-widget-error'))
  assert.ok(!out.includes('early()') && !out.includes('boom()'))
  assert.match(out, /"shapeId":"shape:abc"/)
  const bridge = readFileSync(new URL('../../public/widgets/bridge-v1.js', import.meta.url), 'utf8')
  assert.match(bridge, /window\.onerror/)
  assert.match(bridge, /unhandledrejection/)
  assert.match(bridge, /chalk-widget-scroll-intent/)
  assert.match(out, /Saved visual needs an upgrade/)
})

test('saved untrusted fragments get an inert upgrade state; empty html renders nothing', () => {
  const out = injectWidgetSecurityAndBridge('shape:frag', '<svg width="10"></svg>')
  assert.match(out, /^<!doctype html><html><head><meta charset="utf-8">/)
  assert.ok(out.includes(REQUIRED_CSP))
  assert.ok(!out.includes('<svg width="10">'))
  assert.match(out, /Saved visual needs an upgrade/)
  assert.match(out, /background:#fffefa/)
  assert.equal(injectWidgetSecurityAndBridge('shape:x', '   '), '')
  assert.equal(injectErrorBridge, injectWidgetSecurityAndBridge, 'legacy name also injects the CSP')
  const hostile = injectWidgetSecurityAndBridge('shape:"</script>', '<p>x</p>')
  assert.ok(!hostile.includes('</script>"'), 'shape IDs are escaped inside the bridge')
  assert.ok(hostile.includes('shape:\\"\\u003c/script>'))
})

test('widget messages are only accepted from the iframe rendered for that shape', () => {
  const win = {} as MessageEventSource
  const other = {} as MessageEventSource
  const root = {
    querySelectorAll: () => [{ contentWindow: win, dataset: { chalkWidget: 'shape:a' } }],
  } as unknown as ParentNode
  const data = { type: WIDGET_ERROR_MESSAGE, shapeId: 'shape:a', error: 'x is not defined' }
  assert.equal(
    readWidgetMessage({ data, source: win }, WIDGET_ERROR_MESSAGE, root)?.shapeId,
    'shape:a'
  )
  assert.equal(readWidgetMessage({ data, source: other }, WIDGET_ERROR_MESSAGE, root), null)
  assert.equal(
    readWidgetMessage(
      { data: { ...data, shapeId: 'shape:b' }, source: win },
      WIDGET_ERROR_MESSAGE,
      root
    ),
    null,
    'one widget cannot request repairs for another'
  )
  assert.equal(
    readWidgetMessage({ data: 'chalk-widget-error', source: win }, WIDGET_ERROR_MESSAGE, root),
    null
  )
})

test('local STEM widgets are self-contained, offline and parse as valid JavaScript', () => {
  assert.deepEqual(LOCAL_SIMULATION_IDS, ['calculus-derivative', 'spur-gears', 'wave-oscillation'])
  for (const id of LOCAL_SIMULATION_IDS) {
    const sim = buildLocalSimulation(id)
    assert.ok(sim.html.startsWith('<!doctype html>'), id)
    for (const pattern of EXTERNAL)
      assert.doesNotMatch(sim.html, pattern, `${id} leaks via ${pattern}`)
    const injected = injectWidgetSecurityAndBridge(`shape:${id}`, sim.html)
    for (const pattern of EXTERNAL)
      assert.doesNotMatch(injected, pattern, `${id} (injected) ${pattern}`)
    assert.match(sim.html, /touch-action:none/)
    assert.match(sim.html, /pointerdown/)
    assert.match(sim.html, /requestAnimationFrame/)
    assert.match(sim.html, /devicePixelRatio/)
    assert.match(sim.html, /#fffefa/, 'warm-paper palette')
    const scripts = [...sim.html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1])
    assert.equal(scripts.length, 1)
    assert.doesNotThrow(() => new Function(scripts[0]), `${id} script must parse`)
  }
})

test('matchLocalSimulation routes calculus, gears and waves from prompts or page text', () => {
  const id = (prompt: string, text?: string) => matchLocalSimulation(prompt, text)?.id ?? null
  assert.equal(id('Visualise the derivative of my function'), 'calculus-derivative')
  assert.equal(id('graph the tangent line and slope'), 'calculus-derivative')
  assert.equal(id('Find the critical points of this cubic'), 'calculus-derivative')
  assert.equal(
    id(
      'Create an interactive simulation faithful to the selected diagram.',
      "f(x) = x³ − 3x² + 2x\nf'(x) = 3x² − 3x + 2"
    ),
    'calculus-derivative'
  )
  assert.equal(id('Simulate this gear train'), 'spur-gears')
  assert.equal(id('Show me how torque changes'), 'spur-gears')
  assert.equal(
    id(
      'Create an interactive simulation faithful to the selected diagram.',
      'Driver: 20 teeth\nDriven: 40 teeth'
    ),
    'spur-gears'
  )
  assert.equal(id('animate a travelling wave'), 'wave-oscillation')
  assert.equal(id('let me play with amplitude and frequency'), 'wave-oscillation')
  assert.equal(id('Simulate it', 'y(x,t) = A sin(kx − ωt + φ)'), 'wave-oscillation')
  // The prompt outweighs unrelated page text.
  assert.equal(id('plot the derivative', 'Driver: 20 teeth'), 'calculus-derivative')
  // Pendulums stay with Chalk's validated 3D world; unknown topics fall back to Gemini.
  assert.equal(id('simulate the pendulum'), null)
  assert.equal(
    id(
      'Create an interactive simulation faithful to the selected diagram.',
      'The simple pendulum: one complete oscillation'
    ),
    null
  )
  assert.equal(id('Create an interactive simulation faithful to the selected diagram.'), null)
  assert.equal(id('Explain photosynthesis'), null)
  // Weak evidence (e.g. a single keyword in Gemini's reply) can be required to be stronger.
  const button = 'Create an interactive simulation faithful to the selected diagram.'
  assert.equal(id(button, 'The AC source frequency sets the reactance.'), 'wave-oscillation')
  assert.equal(
    matchLocalSimulation(button, 'The AC source frequency sets the reactance.', { minScore: 2 }),
    null
  )
  assert.equal(
    matchLocalSimulation(button, 'The derivative of −3x² is −6x, which moves the turning points.', {
      minScore: 2,
    })?.id,
    'calculus-derivative'
  )
})

test('visual requests are recognised without hijacking explanations or 3D inspection', () => {
  assert.ok(isVisualRequest('Create an interactive simulation faithful to the selected diagram.'))
  assert.ok(isVisualRequest('can you visualise this?'))
  assert.ok(isVisualRequest('Graph it'))
  assert.ok(isVisualRequest('animate the wave'))
  assert.ok(!isVisualRequest('show me where I went wrong'))
  assert.ok(!isVisualRequest('Explain this selection briefly.'))
  assert.ok(!isVisualRequest('Is my derivative right?'))
  assert.ok(
    !isVisualRequest('Open this selection for 3D inspection and component exploration in Pearce.')
  )
})

test('widget placement stays inside the 960×1320 paper', () => {
  const size = { w: 560, h: 420 }
  // Plenty of room: directly to the right of the source notes, full size.
  const source = { x: 80, y: 160, w: 200, h: 140 }
  assert.deepEqual(placeWidgetOnPaper(source, [source], size), { x: 312, y: 160, ...size })
  // Too wide for the right-hand side: directly below instead of off the page.
  const wide = { x: 80, y: 160, w: 360, h: 140 }
  assert.deepEqual(placeWidgetOnPaper(wide, [wide], size), { x: 80, y: 332, ...size })
  // Near the right edge and bottom of the page: never in the gutter.
  for (const s of [
    { x: 700, y: 1150, w: 220, h: 120 },
    { x: 900, y: 40, w: 50, h: 50 },
    { x: 0, y: 0, w: 960, h: 1320 },
    { x: -200, y: 1500, w: 80, h: 80 },
  ]) {
    const p = placeWidgetOnPaper(s, [s], size)
    assert.ok(insidePaper(p), JSON.stringify(p))
    assert.ok(p.x >= 40 && p.y >= 40 && p.x + p.w <= 920 && p.y + p.h <= 1280)
  }
  // Oversized requests shrink to the printable area.
  assert.ok(insidePaper(placeWidgetOnPaper(source, [source], { w: 2000, h: 3000 })))
  // Whitespace is preferred over ink; a smaller card is used before overlapping notes.
  const crowded = [source, { x: 40, y: 560, w: 880, h: 700 }]
  const tight = placeWidgetOnPaper(source, crowded, size)
  assert.ok(insidePaper(tight))
  assert.ok(
    crowded.every((o) => !overlaps(tight, o)),
    JSON.stringify(tight)
  )
  assert.ok(tight.w < size.w && tight.w >= 360)
  assert.deepEqual(tight, { x: 312, y: 160, w: 482, h: 362 })
  // A full page still yields an on-paper card beside the source.
  const full = placeWidgetOnPaper(source, [PAPER], size)
  assert.ok(insidePaper(full))
  assert.deepEqual(clampRectToPaper({ x: 900, y: 1300, w: 300, h: 200 }), {
    x: 620,
    y: 1080,
    w: 300,
    h: 200,
  })
})

test('local simulations encode verified maths', () => {
  const { f, derivative, mistakenDerivative, criticalPoints } = calculusModel
  for (const x of [-0.5, 0, 0.3, 1, 1.7, 2.4]) {
    const h = 1e-5
    assert.ok(Math.abs((f(x + h) - f(x - h)) / (2 * h) - derivative(x)) < 1e-6)
  }
  for (const x of criticalPoints) assert.ok(Math.abs(derivative(x)) < 1e-12)
  assert.ok(3 * 3 - 4 * 3 * 2 < 0 && mistakenDerivative(1) === 2, 'student f′ has no real roots')
  const g = gearRatios(20, 40, 60, 10)
  assert.equal(g.ratio, 2)
  assert.equal(g.outputRpm, 30)
  assert.equal(g.outputTorque, 20)
  assert.ok(Math.abs(g.outputTorque * ((g.outputRpm * 2 * Math.PI) / 60) - g.inputPowerW) < 1e-9)
  const t = 0.37,
    dt = 1e-6
  const a = waveState(0.6, 1.2, 0.4, 2, 1.1, t)
  const b = waveState(0.6, 1.2, 0.4, 2, 1.1, t + dt)
  assert.ok(Math.abs((b.y - a.y) / dt - a.velocity) < 1e-4)
  assert.ok(Math.abs(a.waveSpeed - 2.4) < 1e-12)
})

test('derivative demo working has a detectable, correctly explained slip', () => {
  const demo = DERIVATIVE_DEMO_LINES.map((l) => l.text).join('\n')
  assert.ok(demo.includes('f(x) = x³ − 3x² + 2x'))
  assert.ok(demo.includes("f'(x) = 3x² − 3x + 2"))
  const mistake = findDerivativeMistake(demo)!
  assert.equal(mistake.studentLine, "f'(x) = 3x² − 3x + 2")
  assert.equal(mistake.sourceTerm, '−3x²')
  assert.equal(mistake.wrongTerm, '−3x')
  assert.equal(mistake.correctTerm, '−6x')
  assert.equal(mistake.correctText, '3x² − 6x + 2')
  assert.deepEqual(
    mistake.turningPoints.map((x) => x.toFixed(4)),
    ['0.4226', '1.5774']
  )
  assert.equal(findDerivativeMistake("f(x) = x^3 - 3x^2 + 2x\nf'(x) = 3x^2 - 6x + 2"), null)
  assert.equal(findDerivativeMistake('y = 2x^2 + 5\ndy/dx = 2x')?.correctText, '4x')
  assert.equal(findDerivativeMistake('Spur gears transfer rotation'), null)
})
