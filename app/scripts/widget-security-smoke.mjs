import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { chromium } from 'playwright'

// Run against a development server. Providers are mocked; egress uses a real controlled endpoint.
const base = process.env.CHALK_URL || process.env.BASE_URL || 'http://localhost:5173'
const production = process.env.PRODUCTION === '1'
const output = resolve(
  'artifacts/stabilisation-widget-security' + (production ? '-production' : '')
)
mkdirSync(output, { recursive: true })
const consoleErrors = [],
  failedRequests = []
const requests = [],
  browserRequests = [],
  widgetResourceRequests = [],
  errors = [],
  popups = [],
  downloads = []
const endpoint = createServer((req, res) => {
  requests.push(req.url)
  res.writeHead(200, { 'Access-Control-Allow-Origin': '*' })
  res.end('controlled endpoint')
})
await new Promise((done) => endpoint.listen(0, '127.0.0.1', done))
const origin = `http://127.0.0.1:${endpoint.address().port}`
const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROME_PATH || (existsSync(chrome) ? chrome : undefined),
})
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
const page = await context.newPage()
page.setDefaultTimeout(15000)
page.on('request', (r) => {
  if (r.url().startsWith(origin)) browserRequests.push({ url: r.url(), type: r.resourceType() })
  try {
    if (r.frame().parentFrame()) widgetResourceRequests.push({ url: r.url(), type: r.resourceType() })
  } catch { /* Service-worker/background requests do not have a frame. */ }
})
page.on('pageerror', (e) => errors.push(e.message))
page.on('console', (e) => {
  if (e.type() === 'error') consoleErrors.push(e.text())
})
page.on('requestfailed', (r) =>
  failedRequests.push({ url: r.url(), error: r.failure()?.errorText })
)
page.on('download', (d) => downloads.push(d.suggestedFilename()))
context.on('page', (p) => {
  if (p !== page) popups.push(p.url())
})
await page.route('**/api/session', (r) =>
  r.fulfill({
    json: {
      authenticated: true,
      configured: true,
      requiresCode: false,
      csrfToken: 'test-csrf',
      gemini: true,
      tts: true,
    },
  })
)
const graph = {
  version: 1,
  kind: 'graph',
  title: 'Safe derivative explorer',
  coefficients: [0, 2, -3, 1],
  domain: [-0.6, 2.6],
  tangent: true,
}
const illustration = {
  version: 1,
  kind: 'illustration',
  title: 'Labelled lever',
  elements: [
    { kind: 'line', x: 90, y: 160, x2: 500, y2: 160, color: '#30343b' },
    { kind: 'circle', x: 290, y: 190, radius: 25, color: '#465675' },
    { kind: 'text', x: 90, y: 120, text: 'Lever', color: '#30343b' },
  ],
}
let calls = 0,
  next = graph
await page.route('**/api/gemini', async (route) => {
  calls++
  await route.fulfill({
    json: { candidates: [{ content: { role: 'model', parts: [{ text: JSON.stringify(next) }] } }] },
  })
})
async function editor() {
  await page.waitForFunction(() => {
    let f = document.querySelector('.tl-container')
    if (!f) return false
    f = f[Object.keys(f).find((k) => k.startsWith('__reactFiber'))]
    for (; f; f = f.return)
      for (const candidate of [
        f.memoizedProps?.editor,
        f.memoizedProps?.value,
        f.memoizedProps?.value?.editor,
      ])
        if (candidate?.getCurrentPageShapes) {
          window.widgetTestEditor = candidate
          return true
        }
    return false
  })
}
async function seed(id, html, meta = {}) {
  await page.evaluate(
    ({ id, html, meta }) => {
      const e = window.widgetTestEditor
      if (e.getShape(id))
        e.updateShape({ id, type: 'widget', props: { html, status: 'ready', imageUrl: '' }, meta })
      else
        e.createShape({
          id,
          type: 'widget',
          x: 100,
          y: 160,
          meta,
          props: {
            w: 640,
            h: 450,
            title: 'Isolation test',
            html,
            imageUrl: '',
            status: 'ready',
            errorText: '',
          },
        })
    },
    { id, html, meta }
  )
}
const widgetFrame = (id) =>
  page.locator(`.tl-canvas iframe[data-chalk-widget="${id}"]`).filter({ visible: true }).first()
const frame = (id) => widgetFrame(id).contentFrame()
try {
  await page.goto(base, { waitUntil: 'networkidle' })
  await page.getByRole('button', { name: 'Open sample notebook', exact: true }).click()
  await editor()
  await page.evaluate(() => {
    const e = window.widgetTestEditor
    e.deleteShapes([...e.getCurrentPageShapeIds()])
    e.setCurrentTool('select')
  })
  const attacks = {
    selfNavigation: `<script>location.href='${origin}/self-navigation'</script>`,
    refresh: `<meta http-equiv="refresh" content="0;url=${origin}/refresh">`,
    fetchXhr: `<script>fetch('${origin}/fetch');var x=new XMLHttpRequest();x.open('GET','${origin}/xhr');x.send();navigator.sendBeacon('${origin}/beacon','x')</script>`,
    sockets: `<script>new WebSocket('ws://127.0.0.1:${endpoint.address().port}/socket');new EventSource('${origin}/events')</script>`,
    resources: `<script src="${origin}/script"></script><link rel="stylesheet" href="${origin}/style"><style>@font-face{font-family:bad;src:url(${origin}/font)}body{font-family:bad;background:url(${origin}/css)}</style><img src="${origin}/image"><video autoplay src="${origin}/video"></video><audio autoplay src="${origin}/audio"></audio><iframe src="${origin}/frame"></iframe><object data="${origin}/object"></object>`,
    forms: `<form action="${origin}/form" method="post"><input name="data" value="x"></form><script>document.forms[0].submit()</script>`,
    navigation: `<script>window.open('${origin}/popup');top.location='${origin}/top';parent.location='${origin}/parent';var a=document.createElement('a');a.href='${origin}/download';a.download='test';a.click()</script>`,
    worker: `<script>new Worker('${origin}/worker');import('${origin}/module')</script>`,
    messagingStorage: `<script>parent.postMessage({type:'chalk-widget-error',shapeId:'shape:legacy',error:'spoof'},'*');parent.document.body.dataset.escaped='yes';localStorage.setItem('escape','yes')</script>`,
  }
  for (const [name, html] of Object.entries(attacks)) {
    await seed('shape:legacy', html)
    await frame('shape:legacy')
      .getByText('Saved visual needs an upgrade', { exact: true })
      .waitFor()
    await page.waitForTimeout(180)
    assert.equal(requests.length, 0, `${name} reached the controlled HTTP endpoint`)
    assert.equal(browserRequests.length, 0, `${name} initiated a browser request`)
    assert.equal(new URL(page.url()).origin, new URL(base).origin)
  }
  assert.equal(calls, 0, 'saved payloads cannot spoof repair messages')
  assert.equal(
    await page.evaluate(() => document.body.dataset.escaped || localStorage.getItem('escape')),
    null
  )
  // External image URLs in saved widget props are also inert.
  await page.evaluate((url) => {
    window.widgetTestEditor.updateShape({
      id: 'shape:legacy',
      type: 'widget',
      props: { imageUrl: url },
    })
  }, `${origin}/saved-image`)
  await page.waitForTimeout(200)
  assert.equal(requests.length, 0)
  assert.deepEqual(widgetResourceRequests, [], 'hash-authorized widgets perform no resource requests')

  const hostileText = `</script><script>location='${origin}/nav'</script>`
  await seed('shape:generated', JSON.stringify({ ...graph, title: hostileText }))
  await frame('shape:generated').getByRole('slider', { name: 'Tangent x' }).waitFor()
  assert.equal(await frame('shape:generated').locator('img,form,a,iframe').count(), 0)
  assert.equal(requests.length, 0)
  assert.equal(await frame('shape:generated').locator('script[src]').count(), 0)
  assert.equal(await frame('shape:generated').locator('script:not([type])').count(), 2)

  // Use original dispatcher with an AbortSignal: generation is no longer silently skipped.
  await page.evaluate(() => {
    window.widgetTestEditor.deleteShape('shape:generated')
  })
  if (production)
    await seed('shape:prod-graph', JSON.stringify(graph), {
      ai: true,
      source: 'gemini',
      widgetSpec: 'A polynomial explorer',
    })
  else
    await page.evaluate(async () => {
      const { executeCanvasTool, snapshotFromSelection } = await import('/src/ai/canvasActions.ts'),
        { createAIClient } = await import('/src/ai/service.ts')
      const e = window.widgetTestEditor
      e.deleteShape('shape:generated')
      await executeCanvasTool(
        e,
        createAIClient(),
        'gemini-flash-latest',
        '',
        snapshotFromSelection({
          bounds: { x: 100, y: 100, w: 300, h: 100 },
          shapeIds: [],
          imageDataUrl: '',
        }),
        {
          name: 'spawn_widget',
          args: {
            title: 'Safe derivative explorer',
            spec: 'Tangent explorer for x³−3x²+2x',
            size: 'medium',
          },
        },
        new AbortController().signal
      )
    })
  await page.waitForFunction(() =>
    window.widgetTestEditor
      .getCurrentPageShapes()
      .some(
        (s) => s.type === 'widget' && s.props.status === 'ready' && s.props.html.startsWith('{')
      )
  )
  const generatedId = await page.evaluate(
    () =>
      window.widgetTestEditor
        .getCurrentPageShapes()
        .find((s) => s.type === 'widget' && s.props.html.startsWith('{')).id
  )
  await frame(generatedId).getByRole('slider', { name: 'Tangent x' }).focus()
  await frame(generatedId).getByRole('slider', { name: 'Tangent x' }).press('ArrowRight')
  await frame(generatedId).locator('output').first().waitFor()
  next = {
    version: 1,
    kind: 'wave',
    title: 'Persistent wave',
    amplitude: 2,
    frequency: 1,
    wavelength: 3,
    phase: 0,
  }
  await seed(generatedId, JSON.stringify(next), {
    ai: true,
    source: 'gemini',
    widgetSpec: 'A wave with amplitude2 and wavelength3',
  })
  await frame(generatedId).getByRole('slider', { name: 'Amplitude (m)' }).focus()
  await frame(generatedId).getByRole('slider', { name: 'Amplitude (m)' }).press('ArrowRight')
  await page.waitForFunction(
    (id) => window.widgetTestEditor.getShape(id)?.meta.widgetState?.descriptor?.amplitude > 2,
    generatedId
  )
  const savedAmplitude = await page.evaluate(
    (id) => window.widgetTestEditor.getShape(id).meta.widgetState.descriptor.amplitude,
    generatedId
  )
  // A top-window forgery must not trigger a model request.
  const beforeForgery = calls
  await page.evaluate(
    (id) => window.postMessage({ type: 'chalk-widget-error', shapeId: id, error: 'forged' }, '*'),
    generatedId
  )
  await page.waitForTimeout(150)
  assert.equal(calls, beforeForgery)
  await page.waitForTimeout(900)
  await page.reload({ waitUntil: 'networkidle' })
  await editor()
  assert.equal(
    Number(await frame(generatedId).getByRole('slider', { name: 'Amplitude (m)' }).inputValue()),
    savedAmplitude
  )
  await frame('shape:legacy').getByText('Saved visual needs an upgrade', { exact: true }).waitFor()
  assert.equal(requests.length, 0, 'saved legacy HTML remains inert after reload')

  await frame(generatedId).locator('output').first().filter({ hasText: 'speed' }).waitFor()
  await page.screenshot({ path: resolve(output, 'interactive-wave.png') })
  if (production) {
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready
    })
    await context.setOffline(true)
    await page.reload({ waitUntil: 'domcontentloaded' })
    await editor()
    assert.equal(
      Number(await frame(generatedId).getByRole('slider', { name: 'Amplitude (m)' }).inputValue()),
      savedAmplitude
    )
    await frame(generatedId).getByRole('slider', { name: 'Amplitude (m)' }).press('ArrowRight')
    await page.waitForFunction(
      (id) => window.widgetTestEditor.getShape(id)?.meta.widgetState?.descriptor?.amplitude > 2.05,
      generatedId
    )
    await page.screenshot({ path: resolve(output, 'offline-widget-reload.png') })
    await context.setOffline(false)
  }
  const beforeRepair = calls
  const generatedFrame = await widgetFrame(generatedId).elementHandle()
  await (
    await generatedFrame.contentFrame()
  ).evaluate(() =>
    window.dispatchEvent(
      new ErrorEvent('error', { message: 'Deliberate trusted-runtime test failure' })
    )
  )
  await page.waitForFunction(
    (id) =>
      window.widgetTestEditor.getShape(id)?.meta.widgetRepairAttempted === true &&
      window.widgetTestEditor.getShape(id)?.props.status === 'ready',
    generatedId
  )
  assert.equal(calls, beforeRepair + 1)
  await frame(generatedId).getByRole('slider', { name: 'Amplitude (m)' }).waitFor()
  const repaired = await widgetFrame(generatedId).elementHandle()
  await (
    await repaired.contentFrame()
  ).evaluate(() =>
    window.dispatchEvent(new ErrorEvent('error', { message: 'Second deliberate test failure' }))
  )
  await page.waitForFunction(
    (id) => window.widgetTestEditor.getShape(id)?.props.status === 'error',
    generatedId
  )
  assert.equal(calls, beforeRepair + 1, 'a broken runtime cannot create a repair loop')

  await page.screenshot({ path: resolve(output, 'upgrade-and-bounded-error.png') })
  await page.evaluate((id) => {
    window.widgetTestEditor.deleteShapes(['shape:legacy', id])
  }, generatedId)
  next = illustration
  if (production) await seed('shape:prod-illustration', JSON.stringify(illustration))
  else
    await page.evaluate(async () => {
      const { executeCanvasTool, snapshotFromSelection } = await import('/src/ai/canvasActions.ts'),
        { createAIClient } = await import('/src/ai/service.ts')
      await executeCanvasTool(
        window.widgetTestEditor,
        createAIClient(),
        'gemini-flash-latest',
        '',
        snapshotFromSelection({
          bounds: { x: 100, y: 100, w: 300, h: 100 },
          shapeIds: [],
          imageDataUrl: '',
        }),
        {
          name: 'spawn_diagram',
          args: { title: 'Labelled lever', prompt: 'Technical illustration of a lever' },
        },
        new AbortController().signal
      )
    })
  await page.waitForFunction(() =>
    window.widgetTestEditor
      .getCurrentPageShapes()
      .some(
        (s) =>
          s.type === 'widget' &&
          s.props.status === 'ready' &&
          s.props.html.includes('"kind":"illustration"')
      )
  )
  const illustrationId = await page.evaluate(
    () =>
      window.widgetTestEditor
        .getCurrentPageShapes()
        .find((s) => s.type === 'widget' && s.props.html.includes('\"kind\":\"illustration\"')).id
  )
  await frame(illustrationId)
    .getByText('Technical illustration · generated primitives, not a dimensional CAD model', {
      exact: true,
    })
    .waitFor()
  assert.equal(requests.length, 0)
  assert.equal(browserRequests.length, 0)
  assert.equal(popups.length, 0)
  assert.equal(downloads.length, 0)
  await page.screenshot({ path: resolve(output, 'safe-widget-and-upgrade.png') })
  const capabilityFixtures = [
    [
      { version: 1, kind: 'probability', title: 'Binomial', trials: 5, probability: 0.4 },
      'Probability',
      'Exact binomial',
    ],
    [
      {
        version: 1,
        kind: 'geometry',
        title: 'Transform',
        points: [
          [0, 1],
          [1, 0],
          [-1, 0],
        ],
        angle: 30,
        scale: 1,
      },
      'Rotation (°)',
      'Rotation =',
    ],
    [{ version: 1, kind: 'sorting', title: 'Sorting', values: [2, 1] }, null, 'Bubble sort'],
    [
      {
        version: 1,
        kind: 'rc-circuit',
        title: 'RC',
        resistance: 2200,
        capacitance: 0.00047,
        voltage: 5,
      },
      'Resistance (Ω)',
      'Ideal RC charging',
    ],
    [
      { version: 1, kind: 'gear-ratio', title: 'Ratio', driverTeeth: 20, drivenTeeth: 40, rpm: 30 },
      'Driver teeth',
      'Ideal ratio',
    ],
  ]
  for (const [descriptor, control, measurement] of capabilityFixtures) {
    await seed('shape:capability', JSON.stringify(descriptor))
    await frame('shape:capability')
      .locator('output')
      .first()
      .filter({ hasText: measurement })
      .waitFor()
    if (control) {
      const range = frame('shape:capability').getByRole('slider', { name: control, exact: true })
      const before = Number(await range.inputValue())
      await range.focus()
      await range.press('ArrowRight')
      assert.ok(Number(await range.inputValue()) > before)
      await page.waitForFunction(
        () => !!window.widgetTestEditor.getShape('shape:capability')?.meta.widgetState
      )
    } else {
      await frame('shape:capability').getByRole('button', { name: 'Step', exact: true }).focus()
      await frame('shape:capability')
        .getByRole('button', { name: 'Step', exact: true })
        .press('Enter')
      await frame('shape:capability')
        .locator('output')
        .first()
        .filter({ hasText: 'Sorted' })
        .waitFor()
    }
  }
  assert.equal(requests.length, 0)
  assert.deepEqual(widgetResourceRequests, [], 'all widget kinds remain free of resource requests')
  const unexpected = errors.filter(
    (e) => !e.includes('Deliberate trusted-runtime') && !e.includes('Second deliberate')
  )
  assert.deepEqual(unexpected, [])
  const result = {
    mode: 'mocked providers; real browser and controlled HTTP endpoint',
    runtime: 'validated data with exact hash-authorized fixed inline programs',
    vectors: Object.keys(attacks),
    controlledEndpointRequests: requests,
    browserEgressRequests: browserRequests,
    widgetResourceRequests,
    popups,
    downloads,
    generatedTool: !production,
    illustrationTool: !production,
    production,
    offlineWidgetReload: production,
    capabilities: capabilityFixtures.map(([d]) => d.kind),
    persistedAmplitude: savedAmplitude,
    runtimeRepairs: 1,
    errors,
  }
  writeFileSync(resolve(output, 'result.json'), JSON.stringify(result, null, 2))
  console.log(
    '[widget-security] ' +
      (production ? 'Production CSP: ' : 'Development: ') +
      'All legacy network/navigation vectors inert; no HTTP/browser egress, popup or download. Safe controls/reload, source-checked messages and one bounded repair passed. ' +
      (production
        ? 'Generated tool dispatch tested separately in development. '
        : 'Original generated tool dispatch passed. ') +
      'Providers mocked.'
  )
} catch (error) {
  await page.screenshot({ path: resolve(output, 'failure.png') }).catch(() => {})
  writeFileSync(
    resolve(output, 'failure.json'),
    JSON.stringify(
      {
        error: String(error),
        errors,
        consoleErrors,
        failedRequests,
        requests,
        browserRequests,
        calls,
        frames: await Promise.all(
          page.frames().map(async (f) => ({
            url: f.url(),
            text: (
              await f
                .locator('body')
                .innerText()
                .catch(() => '')
            ).slice(0, 200),
            scripts: await f
              .locator('script[src]')
              .evaluateAll((nodes) => nodes.map((n) => n.getAttribute('src')))
              .catch(() => []),
          }))
        ),
      },
      null,
      2
    )
  )
  throw error
} finally {
  await context.close()
  await browser.close()
  await new Promise((done) => endpoint.close(done))
}
