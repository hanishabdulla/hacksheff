import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { existsSync, mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
const output = resolve('artifacts/browser')
mkdirSync(output, { recursive: true })
const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const browser = await chromium.launch({
  headless: true,
  executablePath:
    process.env.CHROME_PATH || (existsSync(chrome) ? chrome : undefined),
  args: ['--enable-webgl', '--use-gl=angle', '--use-angle=swiftshader'],
})
const context = await browser.newContext({
  viewport: { width: 1440, height: 1000 },
})
await context.addInitScript(() =>
  localStorage.setItem('chalk_gemini_api_key', 'mock-browser-key'),
)
const page = await context.newPage()
await page.route('**/api/session', route => route.fulfill({ json: { authenticated: true, configured: true, requiresCode: false, csrfToken: 'test-csrf', gemini: true, tts: true } }))
page.setDefaultTimeout(20000)
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
let nextScene,
  calls = 0
await page.route(
  '**/api/gemini',
  async (route) => {
    if (route.request().method() === 'GET') return route.fulfill({json:{configured:true}})
    calls++
    await route.fulfill({
      json: {
        candidates: [
          {
            content: {
              role: 'model',
              parts: [
                {
                  text: JSON.stringify({
                    intent: 'simulate',
                    confidence: 0.99,
                    message:
                      'An ideal gear train derived from the selected diagram.',
                    scene: nextScene,
                  }),
                },
              ],
            },
          },
        ],
      },
    })
  },
)
async function inspect() {
  return page.evaluate(async () => {
    const { _roots } =
      await import('/scripts/browser-three-tools.ts')
    const state = _roots
      .get(document.querySelector('.world-panel canvas'))
      .store.getState()
    const model = state.scene.getObjectByName('authored-scientific-model')
    const THREE = await import('/scripts/browser-three-tools.ts')
    const b = new THREE.Box3().setFromObject(model)
    let projectedExtent = 0
    for (const x of [b.min.x, b.max.x])
      for (const y of [b.min.y, b.max.y])
        for (const z of [b.min.z, b.max.z]) {
          const p = new THREE.Vector3(x, y, z).project(state.camera)
          projectedExtent = Math.max(
            projectedExtent,
            Math.abs(p.x),
            Math.abs(p.y),
          )
        }
    return {
      projectedExtent,
      camera: state.camera.position.toArray(),
      target: state.controls.target.toArray(),
      zoom: state.camera.zoom,
      gears: model.children
        .filter((o) => o.name.startsWith('world-gear-'))
        .map((o) => ({
          id: o.name,
          rotation: o.rotation.z,
          position: o.position.toArray(),
        })),
      scroll: document.querySelector('.notebook-scroll').scrollTop,
    }
  })
}
async function settledCamera() {
  let before = await inspect()
  for (let i = 0; i < 30; i++) {
    await page.waitForTimeout(150)
    const next = await inspect()
    if (
      Math.hypot(...next.camera.map((v, j) => v - before.camera[j])) < 0.0002 &&
      Math.abs(next.zoom - before.zoom) < 0.0002
    )
      return next
    before = next
  }
  throw new Error('Camera did not settle')
}
async function sourceStroke() {
  const r = await page.locator('.paper-sheet').boundingBox(),
    s = r.width / 960
  await page.mouse.move(r.x + 535 * s, r.y + 524 * s)
  await page.mouse.down()
  for (let i = 1; i <= 36; i++) {
    const a = Math.PI + (2 * Math.PI * i) / 36
    await page.mouse.move(
      r.x + (600 + 65 * Math.cos(a)) * s,
      r.y + (524 + 65 * Math.sin(a)) * s,
    )
  }
  await page.mouse.up()
}
async function open() {
  await page.getByRole('button', { name: 'Select', exact: true }).click()
  await page.locator('.notebook-attachment').hover()
  await page.getByRole('button', { name: /Open .*gears/i }).click()
  await page.locator('.world-panel canvas').waitFor()
  await page.waitForTimeout(650)
}
try {
  await page.goto(process.env.BASE_URL || 'http://localhost:5173/', {
    waitUntil: 'networkidle',
  })
  await page
    .getByRole('button', { name: 'Open sample notebook', exact: true })
    .click()
  await page.getByRole('button', { name: /Page 2: Engineering/ }).click()
  await page.getByRole('button', { name: 'Fit page', exact: true }).click()
  await page.waitForTimeout(400)
  nextScene = await page.evaluate(async () =>
    (await import('/src/simulation/examples.ts')).createGearScene(2),
  )
  nextScene.id = 'mock-diagram-gears'
  nextScene.title = 'Meshing gears'
  await page.getByRole('button', { name: 'Explore', exact: true }).click()
  const r = await page.locator('.paper-sheet').boundingBox(),
    s = r.width / 960
  await page.mouse.move(r.x + 90 * s, r.y + 380 * s)
  await page.mouse.down()
  for (const [x, y] of [
    [590, 376],
    [594, 550],
    [590, 735],
    [90, 739],
    [86, 550],
    [90, 380],
  ])
    await page.mouse.move(r.x + x * s, r.y + y * s, { steps: 6 })
  await page.mouse.up()
  await page.locator('.context-explore').waitFor()
  assert.equal(
    await page
      .getByRole('button', { name: 'Stop recording', exact: true })
      .count(),
    0,
  )
  await page.getByRole('button', { name: 'Simulate', exact: true }).click()
  await page.locator('.notebook-attachment>img').waitFor()
  await page.getByRole('button', { name: 'Dismiss Explore prompt' }).click()
  await open()
  assert.equal((await inspect()).gears.length, 2)
  assert.equal(
    await page
      .getByRole('button', { name: 'Parameters', exact: true })
      .getAttribute('aria-expanded'),
    'false',
  )
  assert.equal(
    await page
      .getByRole('button', { name: 'Measurements', exact: true })
      .getAttribute('aria-expanded'),
    'false',
  )
  await page.getByRole('button', { name: 'Pause', exact: true }).click()
  await page.screenshot({
    path: resolve(output, 'workshop-gears-desktop.png'),
  })
  await page
    .getByRole('button', { name: 'Hide annotations', exact: true })
    .click()
  const canvas = await page.locator('.world-panel canvas').boundingBox()
  const x = canvas.x + 100,
    y = canvas.y + canvas.height * 0.45
  const before = await inspect()
  await page.mouse.move(x, y)
  await page.mouse.wheel(0, -160)
  await page.waitForTimeout(500)
  const zoomed = await inspect()
  assert.ok(zoomed.zoom > before.zoom)
  assert.equal(zoomed.scroll, before.scroll)
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 90, y + 30, { steps: 18 })
  await page.mouse.up()
  await page.waitForTimeout(700)
  const orbited = await settledCamera()
  assert.ok(
    Math.hypot(...orbited.camera.map((v, i) => v - zoomed.camera[i])) > 0.1,
  )
  await page.getByRole('button', { name: 'Parameters', exact: true }).click()
  const speed = page.getByRole('slider', { name: 'Input speed in rpm' })
  await speed.fill('60')
  await page.waitForTimeout(700)
  const changed = await inspect()
  assert.ok(
    Math.hypot(...changed.camera.map((v, i) => v - orbited.camera[i])) < 0.02,
    'Parameters must not reframe the camera',
  )
  assert.ok(Math.abs(changed.zoom - orbited.zoom) < 0.02)
  await page.getByRole('button', { name: 'Close panel', exact: true }).click()
  const panBefore = await settledCamera()
  await page.mouse.move(x, y)
  await page.mouse.down({ button: 'right' })
  await page.mouse.move(x + 40, y + 25, { steps: 12 })
  await page.mouse.up({ button: 'right' })
  const panned = await settledCamera()
  assert.ok(
    Math.hypot(...panned.target.map((v, i) => v - panBefore.target[i])) > 0.01,
    'Right-drag must pan the target',
  )
  assert.ok(
    Math.hypot(
      ...panned.camera.map(
        (v, i) =>
          v - panned.target[i] - (panBefore.camera[i] - panBefore.target[i]),
      ),
    ) < 0.01,
    'Pan preserves camera orientation',
  )
  for (const name of ['Front', 'Side', 'Isometric', 'Reset View']) {
    await page
      .getByRole('button', { name: 'Camera views', exact: true })
      .click()
    await page.getByRole('button', { name, exact: true }).click()
    await page.waitForTimeout(700)
    assert.ok((await inspect()).camera.every(Number.isFinite))
  }
  await page.getByRole('button', { name: 'Measurements', exact: true }).click()
  await page.waitForTimeout(300)
  assert.match(
    await page
      .getByRole('complementary', { name: 'Live measurements' })
      .innerText(),
    /60.0 rpm/,
  )
  assert.match(
    await page
      .getByRole('complementary', { name: 'Live measurements' })
      .innerText(),
    /-30.0 rpm/,
  )
  await page.getByRole('button', { name: 'Close panel', exact: true }).click()
  // Project the driver into the viewport and manipulate it; camera stays independent.
  const point = await page.evaluate(async () => {
    const { _roots } =
      await import('/scripts/browser-three-tools.ts')
    const s = _roots
      .get(document.querySelector('.world-panel canvas'))
      .store.getState()
    const o = s.scene.getObjectByName('world-gear-driver')
    const p = o.position.clone()
    p.x += 0.25
    p.project(s.camera)
    const r = s.gl.domElement.getBoundingClientRect()
    return {
      x: r.x + ((p.x + 1) * r.width) / 2,
      y: r.y + ((1 - p.y) * r.height) / 2,
    }
  })
  const cameraBeforeDrag = await settledCamera()
  await page.mouse.move(point.x, point.y)
  await page.mouse.down()
  await page.mouse.move(point.x + 35, point.y + 35, { steps: 12 })
  await page.mouse.up()
  await page.waitForTimeout(400)
  const dragged = await inspect()
  assert.ok(
    Math.hypot(
      ...dragged.camera.map((v, i) => v - cameraBeforeDrag.camera[i]),
    ) < 0.01,
    'Object drag must not orbit',
  )
  assert.ok(
    Math.abs(dragged.gears[0].rotation - cameraBeforeDrag.gears[0].rotation) >
      0.05,
  )
  const touch = await context.newCDPSession(page)
  await touch.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [
      { x: x, y: y },
      { x: x + 100, y: y },
    ],
  })
  await touch.send('Input.dispatchTouchEvent', {
    type: 'touchMove',
    touchPoints: [
      { x: x - 20, y: y + 10 },
      { x: x + 140, y: y + 10 },
    ],
  })
  await touch.send('Input.dispatchTouchEvent', {
    type: 'touchEnd',
    touchPoints: [],
  })
  await page.waitForTimeout(400)
  assert.ok((await inspect()).camera.every(Number.isFinite))
  const retained = await inspect()
  await page
    .getByRole('button', { name: 'Close 3D panel', exact: true })
    .click()
  await page.locator('.expanded-viewer').waitFor({ state: 'hidden' })
  await open()
  const reopened = await inspect()
  assert.ok(
    Math.hypot(...retained.camera.map((v, i) => v - reopened.camera[i])) < 0.02,
    'Reopening must preserve camera',
  )
  await page
    .getByRole('button', { name: 'Close 3D panel', exact: true })
    .click()
  await page.locator('.expanded-viewer').waitFor({ state: 'hidden' })
  nextScene = await page.evaluate(async () =>
    (await import('/src/simulation/examples.ts')).createGearScene(3),
  )
  nextScene.id = 'mock-diagram-gears'
  nextScene.title = 'Meshing gears'
  const oldCalls = calls
  await page.getByRole('button', { name: 'Pen', exact: true }).click()
  await context.setOffline(true)
  await sourceStroke()
  await page.locator('[aria-label="Model update paused"]').waitFor()
  assert.equal(calls, oldCalls, 'Offline source changes must defer cloud requests')
  await context.setOffline(false)
  for (let i = 0; i < 80 && calls === oldCalls; i++)
    await page.waitForTimeout(250)
  assert.ok(calls > oldCalls, 'Dirty source edits must resume online without Explore')
  await open()
  for (let i = 0; i < 40 && (await inspect()).gears.length !== 3; i++)
    await page.waitForTimeout(250)
  assert.equal((await inspect()).gears.length, 3)
  await settledCamera()
  assert.ok(
    (await inspect()).projectedExtent < 1,
    'New geometry must fit when reopening an edited model',
  )
  await page.getByRole('button', { name: 'Parameters', exact: true }).click()
  assert.equal(
    await page.getByRole('slider', { name: 'Input speed in rpm' }).inputValue(),
    '60',
    'Manual speed survives unrelated source edits',
  )
  await page.getByRole('button', { name: 'Close panel', exact: true }).click()
  await page
    .getByRole('button', { name: 'Show annotations', exact: true })
    .click()
  await page.setViewportSize({ width: 820, height: 1180 })
  await page.waitForTimeout(500)
  await page.screenshot({
    path: resolve(output, 'workshop-gears-ipad-portrait.png'),
  })
  await page.setViewportSize({ width: 1180, height: 820 })
  await page.waitForTimeout(500)
  await page.screenshot({
    path: resolve(output, 'workshop-gears-ipad-landscape.png'),
  })
  await page
    .getByRole('button', { name: 'Close 3D panel', exact: true })
    .click()
  await page.locator('.expanded-viewer').waitFor({ state: 'hidden' })
  await page.waitForTimeout(700)
  await page.reload({ waitUntil: 'networkidle' })
  await open()
  assert.equal((await inspect()).gears.length, 3)
  assert.deepEqual(errors, [])
  console.log(
    '[workshop] Mocked v2 gear generation, 2→3 live sync without selection, overrides/reload, dynamic controls, ratio measurements, orbit/zoom/touch/object separation, camera reopening and desktop/tablet screenshots passed. Physical iPad and real recognition are separate checks.',
  )
} catch (e) {
  await page.screenshot({ path: resolve(output, 'workshop-failure.png') })
  console.log('workshop errors', errors)
  throw e
} finally {
  await browser.close()
}
