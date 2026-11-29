import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
const run = process.env.LIVE_RUN_ID || new Date().toISOString().replace(/[:.]/g, '-')
const out = resolve('artifacts/stabilisation/live-cad-inspection', run)
mkdirSync(out, { recursive: true })
const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROME_PATH || (existsSync(chrome) ? chrome : undefined),
  args: ['--enable-webgl', '--use-gl=angle', '--use-angle=swiftshader'],
})
const context = await browser.newContext({
  viewport: { width: 1440, height: 1000 },
  reducedMotion: 'reduce',
})
const page = await context.newPage()
page.setDefaultTimeout(30000)
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
const result = {
  scope:
    'Fresh server-only live Gemini interpretation of synthetic handwritten-style outline strokes; real local contour extrusion, not general semantic 3D reconstruction',
  providerMocks: false,
  errors,
  liveTokens: [],
}
page.on('response', async (response) => {
  if (response.url().endsWith('/api/live-token')) result.liveTokens.push({ status: response.status() })
})
async function mountedEditor() {
  await page.waitForFunction(() => {
    const host = document.querySelector('.tl-container')
    if (!host) return false
    let f = host[Object.keys(host).find((k) => k.startsWith('__reactFiber'))]
    for (; f; f = f.return)
      for (const v of [
        f.memoizedProps?.editor,
        f.memoizedProps?.value,
        f.memoizedProps?.value?.editor,
      ])
        if (v?.getCurrentPageShapes) {
          window.liveCadEditor = v
          return true
        }
    return false
  })
}
try {
  await page.goto(process.env.BASE_URL || 'http://localhost:5187/', {
    waitUntil: 'networkidle',
  })
  await page.getByRole('button', { name: 'Start with a blank page', exact: true }).click()
  await mountedEditor()
  assert.equal(await page.evaluate(() => localStorage.getItem('chalk_gemini_api_key')), null)
  result.sourceIds = await page.evaluate(async () => {
    const { createShapeId, getIndexAbove } = await import('/scripts/browser-test-tools.ts')
    const ids = []
    for (const [cx, cy, radius] of [
      [340, 480, 120],
      [340, 480, 41],
      [260, 480, 9],
      [420, 480, 9],
      [340, 400, 9],
      [340, 560, 9],
    ]) {
      const points = {}
      let index = 'a1'
      for (let i = 0; i <= 96; i++) {
        const a = (i / 96) * Math.PI * 2,
          r = radius + (radius > 20 ? Math.sin(7 * a) * 1.1 : Math.sin(5 * a) * 0.3)
        points['p' + i] = {
          id: 'p' + i,
          index,
          x: cx + r * Math.cos(a),
          y: cy + r * Math.sin(a),
        }
        index = getIndexAbove(index)
      }
      const id = createShapeId()
      window.liveCadEditor.createShape({
        id,
        type: 'line',
        x: 0,
        y: 0,
        props: { color: 'black', size: 'm', dash: 'solid', spline: 'line', points },
      })
      ids.push(id)
    }
    return ids
  })
  await page.getByRole('button', { name: 'Fit page', exact: true }).click()
  await page.getByRole('button', { name: 'Explore', exact: true }).click()
  const bounds = await page.locator('.paper-sheet').boundingBox(),
    scale = bounds.width / 960
  const polygon = [
    [195, 335],
    [485, 335],
    [488, 485],
    [485, 625],
    [195, 625],
    [192, 485],
    [195, 335],
  ]
  await page.mouse.move(bounds.x + polygon[0][0] * scale, bounds.y + polygon[0][1] * scale)
  await page.mouse.down()
  for (const [x, y] of polygon.slice(1))
    await page.mouse.move(bounds.x + x * scale, bounds.y + y * scale, { steps: 6 })
  await page.mouse.up()
  await page.locator('.context-explore').waitFor()
  assert.equal(
    await page.getByRole('button', { name: 'Stop recording', exact: true }).count(),
    0
  )
  await page.getByRole('button', { name: 'Type a question', exact: true }).click()
  const prompt =
    'Inspect this drawn flange as a local extruded 3D part in the native CAD viewer. Use the contours in the selected drawing, including the center opening and bolt holes; do not choose a bundled catalog assembly.'
  const input = page.getByRole('textbox', { name: 'Ask about your diagram' })
  await input.fill(prompt)
  const responsePromise = page.waitForResponse(
    (r) => r.url().endsWith('/api/gemini') && r.request().method() === 'POST',
    { timeout: 110000 }
  )
  const started = Date.now()
  await input.press('Enter')
  const response = await responsePromise
  result.status = response.status()
  result.interpretationMs = Date.now() - started
  const raw = await response.json()
  result.response = raw
  assert.equal(response.status(), 200, 'Live server interpretation should succeed')
  const text = raw.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('')
  result.interpretation = JSON.parse(text.replace(/^```(?:json)?\s*|\s*```$/g, ''))
  assert.equal(
    result.interpretation.intent,
    'inspect',
    'Clarification or another intent is preserved as a failed optional probe'
  )
  assert.equal(
    result.interpretation.spatial?.source,
    'diagram',
    'Explicit AI diagram source is required; no inferred catalog fallback'
  )
  assert.equal(result.interpretation.spatial?.convertMode, 'extrude')
  const body = response.request().postDataJSON()
  result.requestIncludedCrop = JSON.stringify(body).includes('image/png')
  assert.equal(result.requestIncludedCrop, true)
  await page.waitForFunction(
    () =>
      window.liveCadEditor
        .getCurrentPageShapes()
        .some((s) => s.type === 'attachment' && s.props.mode === 'inspection'),
    undefined,
    { timeout: 45000 }
  )
  const shape = await page.evaluate(() =>
    window.liveCadEditor
      .getCurrentPageShapes()
      .find((s) => s.type === 'attachment' && s.props.mode === 'inspection')
  )
  const assets = JSON.parse(shape.props.assets)
  result.attachment = {
    id: shape.id,
    title: shape.props.title,
    mode: shape.props.mode,
    sourceIds: JSON.parse(shape.props.sourceIds),
    assets: assets.map((a) => ({
      kind: a.kind,
      spatialPreset: a.spatialPreset,
      catalogId: a.catalogId,
      imageSources: a.assets?.filter((x) => x.dataUrl?.startsWith('data:image/')).length,
    })),
  }
  assert.equal(shape.props.scene, '')
  assert.equal(result.attachment.sourceIds.length, 6)
  assert(
    assets.some((a) => a.assets?.some((x) => x.dataUrl?.startsWith('data:image/'))),
    'Selected crop must be saved'
  )
  assert(
    !assets.some((a) => a.catalogId),
    'No bundled reference model may substitute for the contours'
  )
  await page.getByRole('button', { name: 'Dismiss Explore prompt', exact: true }).click()
  await page.getByRole('button', { name: 'Select', exact: true }).click()
  await page.locator('.notebook-attachment').hover()
  await page.getByRole('button', { name: 'Open ' + shape.props.title, exact: true }).click()
  await page.locator('.pearce-gl-canvas').waitFor()
  await page.locator('.pearce-loading-scrim').waitFor({ state: 'hidden', timeout: 45000 })
  result.geometry = await page.evaluate(() => {
    const host = document.querySelector('.pearce-panel')
    let f = host[Object.keys(host).find((k) => k.startsWith('__reactFiber'))]
    for (; f; f = f.return)
      for (let h = f.memoizedState; h; h = h.next) {
        const v = h.memoizedState?.current
        if (v?.captureAssemblyState) {
          let vertices = 0
          for (const p of v.exploder.parts)
            for (const m of p.meshes) vertices += m.geometry.attributes.position.count
          return { parts: v.getPartSummaries(), vertices, state: v.captureAssemblyState() }
        }
      }
    throw Error('Native CAD runtime not found')
  })
  assert.equal(await page.locator('.pearce-format-pill').innerText(), '2D→3D')
  assert(result.geometry.parts.length > 0)
  assert(result.geometry.vertices > 0)
  result.nativeCadViewer = true
  assert.deepEqual(errors, [])
  await page.screenshot({ path: resolve(out, 'live-contour-inspection.png'), timeout: 15000 })
  await page.getByRole('button', { name: 'Close viewer', exact: true }).click()
  await page.locator('.expanded-viewer').waitFor({ state: 'hidden' })
  console.log(
    JSON.stringify({
      status: result.status,
      intent: result.interpretation.intent,
      spatial: result.interpretation.spatial,
      parts: result.geometry.parts.length,
      vertices: result.geometry.vertices,
      sourceIds: result.attachment.sourceIds.length,
      liveTokens: result.liveTokens,
      errors,
      scope: result.scope,
    })
  )
} catch (error) {
  result.error = error.message
  throw error
} finally {
  writeFileSync(resolve(out, 'result.json'), JSON.stringify(result, null, 2))
  await browser.close()
}
