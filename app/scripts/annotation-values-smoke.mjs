import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
const path = process.env.SCENE_FIXTURE || 'artifacts/audit-661d244/live-scenes.json'
const prior = JSON.parse(readFileSync(path, 'utf8')).find(
  (entry) => entry.family === 'spring'
).scene
const out = resolve('artifacts/stabilisation/annotation-values')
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
const errors = [],
  csp = []
page.on('pageerror', (e) => errors.push(e.message))
page.on('console', (m) => {
  if (
    /Content Security Policy|Refused to.*(?:script|worker|Wasm|WebAssembly)|violates.*(?:policy|directive)/i.test(
      m.text()
    )
  )
    csp.push(m.text())
})
const result = {
  provenance: 'Replay of actual prior Gemini spring response from audit; no fresh AI call',
  fixture: path,
  errors,
  cspViolations: csp,
}
const id = 'shape:spring-annotation-values'
async function mountedEditor() {
  await page.waitForFunction(() => {
    const host = document.querySelector('.tl-container')
    if (!host) return false
    let f = host[Object.keys(host).find((k) => k.startsWith('__reactFiber'))]
    for (; f; f = f.return)
      for (const value of [
        f.memoizedProps?.editor,
        f.memoizedProps?.value,
        f.memoizedProps?.value?.editor,
      ])
        if (value?.getCurrentPageShapes) {
          window.annotationEditor = value
          return true
        }
    return false
  })
}
async function open() {
  await page.getByRole('button', { name: 'Select', exact: true }).click()
  await page.locator('.notebook-attachment').hover()
  await page.getByRole('button', { name: 'Open ' + prior.title, exact: true }).click()
  await page.locator('.workshop canvas').waitFor()
  await page.waitForTimeout(300)
}
async function close() {
  await page.getByRole('button', { name: 'Close 3D panel', exact: true }).click()
  await page.locator('.expanded-viewer').waitFor({ state: 'hidden' })
}
async function runtime() {
  return page.evaluate(() => {
    const host = document.querySelector('.workshop')
    let f = host[Object.keys(host).find((k) => k.startsWith('__reactFiber'))]
    for (; f; f = f.return)
      for (let h = f.memoizedState; h; h = h.next)
        for (const candidate of [
          h.memoizedState,
          h.memoizedState?.[0],
          h.memoizedState?.current,
        ]) {
          const r = candidate?.runtime
          if (typeof r?.snapshot === 'function')
            return { scene: r.scene, snapshot: r.snapshot() }
        }
    throw Error('Mounted scientific runtime not found')
  })
}
try {
  await page.goto(process.env.BASE_URL || 'http://localhost:4186/', {
    waitUntil: 'networkidle',
  })
  await page.getByRole('button', { name: 'Start with a blank page', exact: true }).click()
  await mountedEditor()
  await page.waitForFunction(() => window.__chalkOfflineReady === true, undefined, {
    timeout: 60000,
  })
  await page.evaluate(
    ({ scene, id }) =>
      window.annotationEditor.createShape({
        id,
        type: 'attachment',
        x: 230,
        y: 300,
        props: {
          w: 240,
          h: 280,
          title: scene.title,
          mode: 'simulation',
          scene: JSON.stringify(scene),
          sourceIds: '[]',
          preview: '',
          status: 'ready',
          assets: '[]',
        },
      }),
    { scene: prior, id }
  )
  // Warm the actual lazy renderer online; all parameter changes and subsequent rehydration occur offline.
  await open()
  await close()
  await context.setOffline(true)
  await open()
  await page.getByRole('button', { name: 'Parameters', exact: true }).click()
  const p = prior.parameters.find((p) => p.property === 'stiffness')
  const control = page.getByRole(p.control === 'slider' ? 'slider' : 'spinbutton', {
    name: p.label + (p.control === 'slider' && p.unit ? ' in ' + p.unit : ''),
  })
  result.before = await control.inputValue()
  assert.equal(Number(result.before), 24)
  await control.fill('48')
  await page.waitForTimeout(250)
  result.after = await control.inputValue()
  assert.equal(Number(result.after), 48)
  result.annotations = await page.locator('.workshop-annotations').innerText()
  assert.match(result.annotations, /48\s*N\/m/)
  assert.doesNotMatch(result.annotations, /\b24\s*N\/m|1\.01\s*Hz/)
  const current = await runtime()
  result.period = current.snapshot.measurements['meas-period']
  assert.ok(
    Math.abs(result.period - 0.7025) < 0.01,
    `Runtime period ${result.period} must update`
  )
  const originalTargets = prior.annotations.map((a) => [a.id, a.targetId])
  assert.deepEqual(
    current.scene.annotations.map((a) => [a.id, a.targetId]),
    originalTargets
  )
  result.saved = await page.evaluate(
    (id) => JSON.parse(window.annotationEditor.getShape(id).props.scene),
    id
  )
  assert.equal(result.saved.parameters.find((p) => p.property === 'stiffness').value, 48)
  assert.equal(result.saved.connections.find((c) => c.kind === 'spring').stiffness, 48)
  assert.deepEqual(
    result.saved.annotations.map((a) => [a.id, a.targetId]),
    originalTargets
  )
  await page.getByRole('button', { name: 'Close panel', exact: true }).click()
  for (const [width, height, label] of [
    [1440, 1000, 'desktop'],
    [820, 1180, 'portrait'],
    [1180, 820, 'landscape'],
  ]) {
    await page.setViewportSize({ width, height })
    await page.waitForTimeout(250)
    await page.screenshot({ path: resolve(out, `spring-${label}.png`), timeout: 60000 })
  }
  await close()
  await page.waitForTimeout(1200)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await mountedEditor()
  await open()
  const restored = await runtime()
  assert.equal(restored.scene.parameters.find((p) => p.property === 'stiffness').value, 48)
  assert.ok(Math.abs(restored.snapshot.measurements['meas-period'] - 0.7025) < 0.01)
  assert.deepEqual(
    restored.scene.annotations.map((a) => [a.id, a.targetId]),
    originalTargets
  )
  const text = await page.locator('.workshop-annotations').innerText()
  assert.match(text, /48\s*N\/m/)
  assert.doesNotMatch(text, /\b24\s*N\/m|1\.01\s*Hz/)
  result.offlineReload = await page.evaluate(() => !navigator.onLine)
  assert.equal(result.offlineReload, true)
  result.restoredPeriod = restored.snapshot.measurements['meas-period']
  result.anchorsRetained = true
  await close()
  assert.deepEqual(errors, [])
  assert.deepEqual(csp, [])
  console.log(
    JSON.stringify({
      before: result.before,
      after: result.after,
      period: result.period,
      restoredPeriod: result.restoredPeriod,
      offlineReload: result.offlineReload,
      anchorsRetained: true,
      errors,
      cspViolations: csp,
      provenance: result.provenance,
    })
  )
} catch (error) {
  result.error = error.message
  throw error
} finally {
  writeFileSync(resolve(out, 'result.json'), JSON.stringify(result, null, 2))
  await browser.close()
}
