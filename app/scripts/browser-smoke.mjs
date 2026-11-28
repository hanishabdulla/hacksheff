import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { existsSync, mkdirSync } from 'node:fs'
import { resolve } from 'node:path'

const { chromium } = createRequire(import.meta.url)('playwright')
const systemChrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROME_PATH || (existsSync(systemChrome) ? systemChrome : undefined),
  args: ['--enable-webgl', '--use-gl=angle', '--use-angle=swiftshader', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
})
const context = await browser.newContext({ viewport: { width: 1180, height: 820 }, deviceScaleFactor: 1, hasTouch: true })
await context.addInitScript(() => {
  localStorage.setItem('chalk_gemini_api_key', 'browser-test-key')
})
const page = await context.newPage()
page.setDefaultTimeout(12_000)
const errors = []
page.on('pageerror', error => errors.push(error.message))
const calls = []
let nextScene
await page.route('https://generativelanguage.googleapis.com/**', async route => {
  const body = route.request().postDataJSON()
  if (!body) return route.fulfill({ json: { models: [{ name: 'models/gemini-test-flash', supportedGenerationMethods: ['generateContent'] }] } })
  calls.push(body)
  const result = { intent: 'both', confidence: .95, message: 'Pull the bob back and release. Gravity trades potential energy for motion.', scene: nextScene }
  return route.fulfill({ json: { candidates: [{ content: { role: 'model', parts: [{ text: JSON.stringify(result) }] } }] } })
})
const output = resolve('artifacts/browser')
mkdirSync(output, { recursive: true })
try {
  await page.goto(process.env.BASE_URL || 'http://localhost:5173/', { waitUntil: 'domcontentloaded' })
  await page.getByRole('button', { name: 'Open local notebook without a key' }).click()
  console.log('[browser] Local notebook opened')
  await page.getByRole('button', { name: 'Worlds', exact: true }).click()
  await page.getByRole('button', { name: 'Draw a sample pendulum', exact: true }).click()
  await page.waitForFunction(() => document.querySelectorAll('.tl-shape').length === 4)
  // Wait for the sample camera framing to settle before measuring its screen coordinates.
  await page.waitForTimeout(600)
  const boxes = await page.locator('.tl-shape').evaluateAll(elements => elements.map(element => {
    const r = element.getBoundingClientRect()
    return { id: element.dataset.shapeId, x: r.x, y: r.y, w: r.width, h: r.height }
  }))
  const circleId = boxes.find(r => Math.abs(r.w - r.h) < 2 && r.w > 30).id
  const left = Math.min(...boxes.map(r => r.x)) - 25
  const right = Math.max(...boxes.map(r => r.x + r.w)) + 25
  const top = Math.min(...boxes.map(r => r.y)) - 25
  const bottom = Math.max(...boxes.map(r => r.y + r.h)) + 25
  await page.getByTitle('Explore — circle a diagram').click()
  await page.mouse.move(left, top)
  await page.mouse.down()
  for (const [x, y] of [[right-40,top-10],[right,top+70],[right,bottom],[left+30,bottom+10],[left,top+70],[left,top]]) {
    await page.mouse.move(x, y, { steps: 6 })
  }
  await page.mouse.up()
  await page.getByText('What would you like to explore?', { exact: true }).waitFor()
  assert.equal(await page.locator('.tl-shape').count(), 4, 'Lasso must not create permanent ink')
  await page.screenshot({ path: resolve(output, 'explore.png') })
  console.log('[browser] Irregular mouse lasso captured; anchored prompt visible')
  nextScene = await page.evaluate(async () => (await import('/src/worlds/examples.ts')).createPendulumScene(false))
  // Synthetic microphone input exercises the real Web Audio worklet and WAV path.
  const microphone = await page.getByRole('button', { name: 'Record a question', exact: true }).boundingBox()
  await page.mouse.move(microphone.x + microphone.width / 2, microphone.y + microphone.height / 2)
  await page.mouse.down()
  await page.waitForTimeout(1600)
  await page.mouse.up()
  await page.locator('.world-panel canvas').waitFor()
  await page.locator('.wp-loading-overlay').waitFor({ state: 'hidden' })
  assert.equal(calls.length, 1)
  assert.ok(calls[0].contents[0].parts.some(part => part.inlineData?.mimeType === 'image/png'))
  assert.ok(calls[0].contents[0].parts.some(part => part.inlineData?.mimeType === 'audio/wav' && part.inlineData.data.length > 1000))
  assert.ok((await page.locator('.chalk-notebook').boundingBox()).width < 700)
  const canvas = await page.locator('.world-panel canvas').elementHandle()
  await page.waitForTimeout(1200)
  await page.screenshot({ path: resolve(output, 'single-pendulum.png') })
  console.log('[browser] Real audio worklet recorded synthetic microphone WAV with selected PNG; mocked Gemini opened a single world')
  await page.getByRole('button', { name: 'Pause', exact: true }).click()
  await page.waitForTimeout(150) // Allow the throttled DOM measurement to publish the paused state.
  const time = await page.locator('.wp-metric-val').first().textContent()
  await page.waitForTimeout(200)
  assert.equal(await page.locator('.wp-metric-val').first().textContent(), time)
  async function inspectStage() {
    return page.evaluate(async () => {
      const { _roots } = await import('/node_modules/.vite/deps/@react-three_fiber.js')
      const canvas = document.querySelector('.world-panel canvas')
      const state = _roots.get(canvas).store.getState()
      const bob = state.scene.getObjectByName('world-bob-bob-1')
      const point = bob.getWorldPosition(bob.position.clone())
      const world = point.toArray()
      point.project(state.camera)
      const r = canvas.getBoundingClientRect()
      return { world, x: r.x + (point.x + 1) * r.width / 2, y: r.y + (1 - point.y) * r.height / 2,
        camera: state.camera.position.toArray(), distance: state.camera.position.distanceTo(state.controls.target) }
    })
  }
  const beforeDrag = await inspectStage()
  await page.mouse.move(beforeDrag.x, beforeDrag.y)
  await page.mouse.down()
  await page.mouse.move(beforeDrag.x + 75, beforeDrag.y + 35, { steps: 12 })
  await page.mouse.up()
  await page.waitForTimeout(100)
  const afterDrag = await inspectStage()
  assert.ok(Math.hypot(...afterDrag.world.map((value, i) => value - beforeDrag.world[i])) > .05, 'Dragging must move a physical bob')
  const viewport = await page.locator('.world-panel canvas').boundingBox()
  await page.mouse.move(viewport.x + viewport.width * .85, viewport.y + viewport.height * .45)
  await page.mouse.down()
  await page.mouse.move(viewport.x + viewport.width * .85 - 65, viewport.y + viewport.height * .45 + 30, { steps: 10 })
  await page.mouse.up()
  await page.waitForTimeout(120)
  const afterOrbit = await inspectStage()
  assert.ok(Math.hypot(...afterOrbit.camera.map((value, i) => value - afterDrag.camera[i])) > .05, 'Orbit must rotate the camera')
  await page.mouse.wheel(0, -160)
  await page.waitForTimeout(180)
  assert.ok((await inspectStage()).distance < afterOrbit.distance, 'Wheel input must zoom')
  await page.getByRole('button', { name: 'Reset View', exact: true }).click()
  await page.getByRole('button', { name: 'Resume', exact: true }).click()
  await page.getByRole('button', { name: 'Reset', exact: true }).click()
  await page.getByRole('button', { name: 'Moon', exact: true }).click()
  assert.ok((await page.locator('.wp-controls').innerText()).includes('1.62 m/s²'))
  await page.getByRole('button', { name: 'Earth', exact: true }).click()
  console.log('[browser] Physical bob drag, camera orbit/zoom, gravity, pause, resume and reset work')
  // The card is dismissible; drawing below the original bob must still reach tldraw.
  const dismiss = page.getByRole('button', { name: /dismiss|close.*prompt/i })
  if (await dismiss.count()) await dismiss.first().click()
  nextScene = await page.evaluate(async () => (await import('/src/worlds/examples.ts')).createPendulumScene(true))
  const bob = await page.locator(`[data-shape-id="${circleId}"]`).first().boundingBox()
  const x = bob.x + bob.width / 2
  const y = bob.y + bob.height - 2
  await page.getByTitle('Pen', { exact: true }).click()
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x - 30, y + 80, { steps: 12 })
  await page.mouse.up()
  await page.mouse.move(x - 30 + 14, y + 94)
  await page.mouse.down()
  for (let i = 1; i <= 24; i++) {
    const angle = i / 24 * Math.PI * 2
    await page.mouse.move(x - 30 + 14 * Math.cos(angle), y + 94 + 14 * Math.sin(angle))
  }
  await page.mouse.up()
  await page.getByRole('heading', { name: 'Double pendulum', exact: true }).waitFor()
  assert.equal(await page.locator('.world-panel canvas').evaluate((node, original) => node === original, canvas), true)
  assert.equal(calls.length, 2, 'One settled stroke group should trigger one update')
  await page.waitForTimeout(1000)
  await page.screenshot({ path: resolve(output, 'double-pendulum.png') })
  const frameTimes = await page.evaluate(() => new Promise(resolve => {
    const deltas = []
    let previous = 0
    const start = performance.now()
    const tick = time => {
      if (previous) deltas.push(time - previous)
      previous = time
      if (time - start < 1500) requestAnimationFrame(tick)
      else {
        deltas.sort((a, b) => a - b)
        resolve({ frames: deltas.length, medianMs: +deltas[Math.floor(deltas.length / 2)].toFixed(1), p95Ms: +deltas[Math.floor(deltas.length * .95)].toFixed(1) })
      }
    }
    requestAnimationFrame(tick)
  }))
  console.log('[browser] Software WebGL frame sample:', JSON.stringify(frameTimes))
  console.log('[browser] New notebook rod and circle updated the same mounted world to double pendulum')
  await page.getByRole('button', { name: 'Close 3D panel', exact: true }).click()
  await page.waitForTimeout(1100)
  assert.equal(await page.locator('.world-panel canvas').count(), 0)
  assert.ok((await page.locator('.chalk-notebook').boundingBox()).width > 1100)
  await page.getByRole('button', { name: 'Worlds', exact: true }).click()
  await context.setOffline(true)
  await page.getByRole('button', { name: 'Resume saved experiment', exact: true }).click()
  await page.getByText('Saved experiment · local playback', { exact: true }).waitFor()
  assert.equal(calls.length, 2, 'Saved world playback must not call Gemini')
  await page.locator('.world-panel canvas').waitFor()
  await page.waitForTimeout(1100)
  await context.setOffline(false)
  await page.setViewportSize({ width: 1024, height: 768 })
  await page.waitForTimeout(700)
  await page.screenshot({ path: resolve(output, 'ipad-landscape-1024.png') })
  const panel = await page.locator('.world-panel').boundingBox()
  assert.ok(panel.x + panel.width <= 1025 && panel.y + panel.height <= 769)
  const promptBox = await page.locator('.chalk-explore-card').boundingBox()
  const inkBob = await page.locator(`[data-shape-id="${circleId}"]`).first().boundingBox()
  const coveredArea = Math.max(0, Math.min(promptBox.x + promptBox.width, inkBob.x + inkBob.width) - Math.max(promptBox.x, inkBob.x)) *
    Math.max(0, Math.min(promptBox.y + promptBox.height, inkBob.y + inkBob.height) - Math.max(promptBox.y, inkBob.y))
  assert.ok(coveredArea < inkBob.width * inkBob.height * .05, 'Contextual prompt must leave the drawn bob visible')
  // Exercise pen pointer events separately from mouse input, plus denied-mic text fallback.
  await page.reload()
  await page.getByRole('button', { name: 'Open local notebook without a key' }).click()
  await page.locator('.tl-shape').first().waitFor()
  const penBounds = await page.locator('.tl-shape').evaluateAll(elements => {
    const rects = elements.map(e => e.getBoundingClientRect())
    return { left: Math.max(10, Math.min(...rects.map(r => r.left)) - 12), right: Math.min(innerWidth - 10, Math.max(...rects.map(r => r.right)) + 12),
      top: Math.max(70, Math.min(...rects.map(r => r.top)) - 12), bottom: Math.min(innerHeight - 96, Math.max(...rects.map(r => r.bottom)) + 12) }
  })
  await page.getByTitle('Explore — circle a diagram').click()
  const cdp = await context.newCDPSession(page)
  const { left: pl, right: pr, top: pt, bottom: pb } = penBounds
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pl, y: pt, button: 'left', buttons: 1, clickCount: 1, pointerType: 'pen' })
  for (const [x, y] of [[pr,pt],[pr,pb],[pl,pb],[pl,pt]]) await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'left', buttons: 1, pointerType: 'pen' })
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pl, y: pt, button: 'left', buttons: 0, clickCount: 1, pointerType: 'pen' })
  await page.getByText('What would you like to explore?', { exact: true }).waitFor()
  await page.evaluate(() => { navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('Test denial', 'NotAllowedError') } })
  await page.getByRole('button', { name: 'Record a question', exact: true }).tap()
  await page.getByText(/Microphone unavailable/).waitFor()
  assert.equal(await page.getByRole('textbox', { name: 'Ask about your diagram' }).isEnabled(), true)
  assert.equal(calls.length, 2)
  console.log('[browser] Chrome pen input selected ink; microphone denial retained the text alternative')
  assert.deepEqual(errors, [])
  console.log('[browser] Reverse transition, saved local playback and error checks passed')
  console.log('[browser] PASS (1180×820 and 1024×768, mouse and emulated pen, synthetic microphone, mocked Gemini, software WebGL; not actual iPad hardware)')
} catch (error) {
  await page.screenshot({ path: resolve(output, 'failure.png') }).catch(() => {})
  console.error('[browser] FAIL', error.message)
  console.error('[browser] Page text:', (await page.locator('body').innerText()).slice(-2800))
  console.error('[browser] Runtime errors:', errors)
  process.exitCode = 1
} finally {
  await browser.close()
}
