import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { existsSync, mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
const { chromium } = createRequire(import.meta.url)('playwright')
const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const browser = await chromium.launch({
  headless: true,
  executablePath:
    process.env.CHROME_PATH || (existsSync(chrome) ? chrome : undefined),
  args: [
    '--enable-webgl',
    '--use-gl=angle',
    '--use-angle=swiftshader',
    '--use-fake-device-for-media-stream',
    '--use-fake-ui-for-media-stream',
  ],
})
const context = await browser.newContext({
  viewport: { width: 1440, height: 1000 },
  deviceScaleFactor: 1,
  permissions: ['microphone'],
})
await context.addInitScript(() => {
  localStorage.setItem('chalk_gemini_api_key', 'mock-browser-key')
  localStorage.setItem('chalk-auto-listen', 'true')
})
const page = await context.newPage()
page.setDefaultTimeout(15000)
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
const output = resolve('artifacts/browser')
mkdirSync(output, { recursive: true })
const calls = [],
  tts = []
let nextScene,
  intent = 'explain'
const message =
  'Gravity pulls the pendulum toward equilibrium. Its energy changes between potential and kinetic.'
await page.route(
  'https://generativelanguage.googleapis.com/**',
  async (route) => {
    const body = route.request().postDataJSON()
    calls.push(body)
    await route.fulfill({
      json: {
        candidates: [
          {
            content: {
              role: 'model',
              parts: [
                {
                  text: JSON.stringify({
                    intent,
                    confidence: 0.98,
                    message,
                    scene: ['both', 'simulate'].includes(intent)
                      ? nextScene
                      : null,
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
// Deterministic browser audio transport. This is NOT the real ElevenLabs verification.
const wav = Buffer.alloc(44 + 44100 * 2 * 5)
wav.write('RIFF')
wav.writeUInt32LE(wav.length - 8, 4)
wav.write('WAVEfmt ', 8)
wav.writeUInt32LE(16, 16)
wav.writeUInt16LE(1, 20)
wav.writeUInt16LE(1, 22)
wav.writeUInt32LE(44100, 24)
wav.writeUInt32LE(88200, 28)
wav.writeUInt16LE(2, 32)
wav.writeUInt16LE(16, 34)
wav.write('data', 36)
wav.writeUInt32LE(wav.length - 44, 40)
await page.route('**/api/tts', async (route) => {
  const { text } = route.request().postDataJSON()
  tts.push(text)
  await route.fulfill({
    json: {
      audio_base64: wav.toString('base64'),
      alignment: {
        characters: [...text],
        character_start_times_seconds: [...text].map((_, i) => i * 0.045),
        character_end_times_seconds: [...text].map((_, i) => (i + 1) * 0.045),
      },
    },
  })
})
async function uploadImageFixture() {
  await page.getByRole('button', { name: 'Insert image', exact: true }).click()
  await page.locator('input[type=file]').setInputFiles({
    name: 'transparent.png',
    mimeType: 'image/png',
    buffer: Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN1cAAAAASUVORK5CYII=',
      'base64',
    ),
  })
  await page
    .getByRole('dialog', { name: 'Insert image', exact: true })
    .waitFor()
}
async function lasso(bounds) {
  await page.getByRole('button', { name: 'Fit page', exact: true }).click()
  await page.getByRole('button', { name: 'Explore', exact: true }).click()
  const r = await page.locator('.paper-sheet').boundingBox(),
    s = r.width / 960
  const point = (x, y) => [r.x + x * s, r.y + y * s]
  const { x, y, w, h } = bounds
  await page.mouse.move(...point(x, y))
  await page.mouse.down()
  for (const p of [
    [x + w, y - 4],
    [x + w + 4, y + h * 0.5],
    [x + w, y + h],
    [x, y + h + 4],
    [x - 4, y + h * 0.5],
    [x, y],
  ])
    await page.mouse.move(...point(...p), { steps: 6 })
  await page.mouse.up()
  await page.locator('.context-explore').waitFor()
  assert.equal(
    await page
      .getByRole('button', { name: 'Stop recording', exact: true })
      .count(),
    0,
    'Explore must leave the mic idle',
  )
  await page
    .getByRole('button', { name: 'Record a question', exact: true })
    .click()
}
try {
  await page.goto(process.env.BASE_URL || 'http://localhost:5173/', {
    waitUntil: 'networkidle',
  })
  assert.equal(await page.title(), 'Chalk — Science notebook')
  await page
    .getByRole('button', { name: 'Open sample notebook', exact: true })
    .click()
  await page.waitForTimeout(1500)
  assert.equal(await page.locator('.page-thumbnail').count(), 3)
  assert.ok((await page.locator('.tl-shape').count()) > 25)
  await page.screenshot({ path: resolve(output, 'notebook-desktop.png') })
  await page.getByRole('button', { name: /Page 3: Chemistry/ }).click()
  await page.waitForTimeout(400)
  await page.screenshot({ path: resolve(output, 'notebook-chemistry.png') })
  await page.getByRole('button', { name: /Page 2: Engineering/ }).click()
  await page.waitForTimeout(400)
  await page.screenshot({ path: resolve(output, 'notebook-engineering.png') })
  await page.getByRole('button', { name: /Page 1: Physics/ }).click()
  await page.waitForTimeout(400)
  console.log(
    '[browser] Three editable sample pages and real thumbnails render; no startup gate',
  )
  // Contextual speech: explicit microphone tap starts recording after selection.
  const beforeInk = await page.locator('.tl-shape').count()
  await lasso({ x: 90, y: 448, w: 328, h: 292 })
  await page
    .getByRole('button', { name: 'Stop recording', exact: true })
    .waitFor()
  await page.screenshot({ path: resolve(output, 'notebook-explore.png') })
  assert.equal(
    await page.locator('.tl-shape').count(),
    beforeInk,
    'Explore must not create ink',
  )
  await page.waitForTimeout(900)
  await page
    .getByRole('button', { name: 'Stop recording', exact: true })
    .click()
  await page.waitForFunction(() =>
    document.querySelector('.tutor-subtitles')?.classList.contains('speaking'),
  )
  assert.equal(calls.length, 1)
  assert.ok(
    calls[0].contents[0].parts.some(
      (p) => p.inlineData?.mimeType === 'image/png',
    ),
  )
  assert.ok(
    calls[0].contents[0].parts.some(
      (p) =>
        p.inlineData?.mimeType === 'audio/wav' &&
        p.inlineData.data.length > 1000,
    ),
  )
  assert.equal(tts.length, 1)
  await page.screenshot({ path: resolve(output, 'notebook-subtitles.png') })
  console.log(
    '[browser] Tap-to-speak, real AudioWorklet WAV, selected PNG, mocked Gemini routing and aligned playback verified',
  )
  // Attachment generation uses the same validated scene graph; the notebook stays full width.
  nextScene = await page.evaluate(async () =>
    (await import('/src/worlds/examples.ts')).createPendulumScene(false),
  )
  nextScene.objects.find((o) => o.kind === 'bob').color = '#d93030'
  intent = 'simulate'
  await page.getByRole('button', { name: 'Simulate', exact: true }).click()
  await page.locator('.notebook-attachment').waitFor()
  assert.equal(await page.locator('.world-panel canvas').count(), 0)
  assert.equal(await page.locator('.notebook-attachment canvas').count(), 0)
  const alpha = await page
    .locator('.notebook-attachment>img')
    .evaluate(async (img) => {
      await img.decode()
      const c = document.createElement('canvas')
      c.width = img.naturalWidth
      c.height = img.naturalHeight
      const ctx = c.getContext('2d')
      ctx.drawImage(img, 0, 0)
      const p = ctx.getImageData(0, 0, c.width, c.height).data
      let transparent = 0,
        red = 0
      for (let i = 0; i < p.length; i += 4) {
        if (p[i + 3] === 0) transparent++
        if (p[i] > p[i + 1] * 1.5 && p[i] > p[i + 2] * 1.5 && p[i + 3] > 200)
          red++
      }
      return { transparent, red, pixels: c.width * c.height }
    })
  assert.ok(alpha.transparent / alpha.pixels > 0.8)
  assert.ok(alpha.red > 100)
  await page.screenshot({ path: resolve(output, 'notebook-attachment.png') })
  await page.getByRole('button', { name: 'Dismiss Explore prompt' }).click()
  await page.getByRole('button', { name: 'Select', exact: true }).click()
  await page.locator('.notebook-attachment').hover()
  await page
    .getByRole('button', { name: 'Pin attachment', exact: true })
    .click()
  await page
    .getByRole('button', { name: 'Unpin attachment', exact: true })
    .waitFor()
  await page
    .getByRole('button', { name: 'Unpin attachment', exact: true })
    .click()
  const original = await page.locator('.notebook-attachment').boundingBox()
  await page.mouse.move(
    original.x + original.width / 2,
    original.y + original.height / 2,
  )
  await page.mouse.down()
  await page.mouse.move(
    original.x + original.width / 2 + 30,
    original.y + original.height / 2 - 25,
    { steps: 12 },
  )
  await page.mouse.up()
  await page.waitForTimeout(250)
  const moved = await page.locator('.notebook-attachment').boundingBox()
  assert.ok(
    Math.abs(moved.x - original.x) > 20,
    'Attachment should drag in select mode',
  )
  const scrollBeforeViewer = await page
    .locator('.notebook-scroll')
    .evaluate((n) => n.scrollTop)
  await page.getByRole('button', { name: /Open .*pendulum/i }).click()
  await page.locator('.world-panel canvas').waitFor()
  await page.locator('.wp-loading-overlay').waitFor({ state: 'hidden' })
  await page.waitForTimeout(650)
  const canvas = await page.locator('.world-panel canvas').elementHandle()
  await page.getByRole('button', { name: 'Pause', exact: true }).click()
  await page.screenshot({ path: resolve(output, 'notebook-simulation.png') })
  const annotation = page.getByRole('button', {
    name: 'Explain Fixed pivot',
    exact: true,
  })
  await page.waitForFunction(() =>
    [...document.querySelectorAll('.workshop-annotation')].some(
      (n) =>
        n.getAttribute('aria-label') === 'Explain Fixed pivot' &&
        n.style.opacity === '1',
    ),
  )
  const speechBefore = tts.length
  await annotation.click()
  await page.waitForFunction(() =>
    document.querySelector('.tutor-subtitles')?.classList.contains('speaking'),
  )
  assert.equal(tts.length, speechBefore + 1)
  assert.ok(
    await page
      .locator('.tutor-subtitles')
      .evaluate(
        (n) =>
          Number(getComputedStyle(n).zIndex) >
          Number(
            getComputedStyle(document.querySelector('.viewer-backdrop')).zIndex,
          ),
      ),
    'Annotation subtitles must remain above the workshop',
  )

  await page
    .getByRole('button', { name: 'Close 3D panel', exact: true })
    .click()
  await page.locator('.expanded-viewer').waitFor({ state: 'hidden' })
  assert.equal(
    await page.locator('.notebook-scroll').evaluate((n) => n.scrollTop),
    scrollBeforeViewer,
    'Viewer focus must preserve native notebook scroll',
  )
  const restored = await page.locator('.notebook-attachment').boundingBox()
  assert.ok(Math.abs(moved.x - restored.x) < 2)
  const touch = await context.newCDPSession(page)
  await touch.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [
      {
        x: restored.x + restored.width / 2,
        y: restored.y + restored.height / 2,
      },
    ],
  })
  await page.waitForTimeout(650)
  await touch.send('Input.dispatchTouchEvent', {
    type: 'touchEnd',
    touchPoints: [],
  })
  await page.locator('.expanded-viewer').waitFor()
  await page
    .getByRole('button', { name: 'Close 3D panel', exact: true })
    .click()
  await page.locator('.expanded-viewer').waitFor({ state: 'hidden' })
  console.log('[browser] Emulated touch long-press opened the viewer')
  console.log(
    '[browser] Transparent faithful red model, drag/pin, expanded physics, pause and reverse transition verified',
  )
  // Source synchronization: reselect the original drawing, append actual editable strokes.
  intent = 'simulate'
  await lasso({ x: 90, y: 448, w: 328, h: 292 })
  await page
    .getByRole('button', { name: 'Stop recording', exact: true })
    .waitFor()
  await page.getByRole('button', { name: 'Dismiss Explore prompt' }).click()
  // Reselect, then cancel just the recording (keep the association alive).
  await lasso({ x: 90, y: 448, w: 328, h: 292 })
  await page
    .getByRole('button', { name: 'Stop recording', exact: true })
    .waitFor()
  await page
    .getByRole('button', { name: 'Type a question', exact: true })
    .click()
  nextScene = await page.evaluate(async () =>
    (await import('/src/worlds/examples.ts')).createPendulumScene(true),
  )
  nextScene.objects.find((o) => o.id === 'bob-1').color = '#d93030'
  nextScene.objects.find((o) => o.id === 'bob-2').color = '#555b64'
  const r = await page.locator('.paper-sheet').boundingBox(),
    s = r.width / 960
  const beforeCalls = calls.length
  await page.mouse.move(r.x + 344 * s, r.y + 720 * s)
  await page.mouse.down()
  await page.mouse.move(r.x + 420 * s, r.y + 810 * s, { steps: 12 })
  await page.mouse.up()
  await page.mouse.move(r.x + 435 * s, r.y + 810 * s)
  await page.mouse.down()
  for (let i = 1; i <= 24; i++) {
    const a = (i / 24) * Math.PI * 2
    await page.mouse.move(
      r.x + (420 + 15 * Math.cos(a)) * s,
      r.y + (810 + 15 * Math.sin(a)) * s,
    )
  }
  await page.mouse.up()
  await page.waitForFunction(
    (count) =>
      document.querySelectorAll('.notebook-attachment').length === count,
    1,
  )
  await page.waitForTimeout(2500)
  assert.ok(
    calls.length > beforeCalls,
    'Source ink must trigger interpretation',
  )
  assert.equal(
    await page.locator('.notebook-attachment').count(),
    1,
    'Live sync should update the existing attachment',
  )
  await page.getByRole('button', { name: 'Dismiss Explore prompt' }).click()
  await page.getByRole('button', { name: 'Select', exact: true }).click()
  await page.locator('.notebook-attachment').hover()
  await page.getByRole('button', { name: /Open .*pendulum/i }).click()
  await page.locator('.world-panel canvas').waitFor()
  await page.waitForFunction(async () => {
    const { _roots } = await import('/node_modules/.vite/deps/@react-three_fiber.js')
    const state = _roots.get(document.querySelector('.world-panel canvas'))?.store.getState()
    return state?.scene.getObjectByName('authored-scientific-model')?.children.filter(o => o.name.startsWith('world-bob-')).length === 2
  })
  await page
    .getByRole('button', { name: 'Close 3D panel', exact: true })
    .click()
  await page.locator('.expanded-viewer').waitFor({ state: 'hidden' })
  console.log(
    '[browser] Single-to-double source update retained the attachment identity',
  )
  // Page persistence and cancellation: switching never submits the canceled recording.
  intent = 'explain'
  await lasso({ x: 90, y: 448, w: 328, h: 292 })
  await page
    .getByRole('button', { name: 'Stop recording', exact: true })
    .waitFor()
  const canceledCount = calls.length
  await page.getByRole('button', { name: /Page 2: Engineering/ }).click()
  await page.waitForTimeout(2200)
  assert.equal(calls.length, canceledCount)
  assert.equal(
    await page
      .getByRole('button', { name: 'Stop recording', exact: true })
      .count(),
    0,
  )
  // Explicit inspection boundary; mock only the external page for deterministic framing UI.
  await page.route('https://pearce.cydev.cfd/**', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<html><body><h1>Pearce test fixture</h1></body></html>',
    }),
  )
  intent = 'inspect'
  await lasso({ x: 90, y: 380, w: 500, h: 355 })
  await page
    .getByRole('button', { name: 'Stop recording', exact: true })
    .waitFor()
  await page
    .getByRole('button', { name: 'Type a question', exact: true })
    .click()
  await page.getByRole('button', { name: '3D', exact: true }).click()
  await page.locator('.notebook-attachment').waitFor()
  await page.getByRole('button', { name: 'Dismiss Explore prompt' }).click()
  await page.getByRole('button', { name: 'Select', exact: true }).click()
  await page.locator('.notebook-attachment').hover()
  await page
    .getByRole('button', { name: 'Open Selected model', exact: true })
    .click()
  await page
    .getByText(
      'Pearce inspection workspace · selected model transfer is awaiting integration.',
    )
    .waitFor()
  assert.equal(
    await page.getByRole('link', { name: 'Open Pearce' }).getAttribute('href'),
    'https://pearce.cydev.cfd',
  )
  await page.screenshot({ path: resolve(output, 'notebook-pearce.png') })
  await page.getByRole('button', { name: 'Close viewer', exact: true }).click()
  await page.locator('.expanded-viewer').waitFor({ state: 'hidden' })
  console.log(
    '[browser] Inspection attachment and honest Pearce integration boundary verified (external viewer mocked)',
  )
  await page
    .getByRole('button', { name: 'Add page', exact: true })
    .first()
    .click()
  await page.waitForTimeout(400)
  assert.equal(await page.locator('.tl-shape').count(), 0)
  await uploadImageFixture()
  await page
    .getByRole('dialog', { name: 'Insert image' })
    .getByRole('button', { name: /^Insert image/ })
    .click()
  assert.equal(await page.locator('.tl-shape').count(), 1)
  await uploadImageFixture()
  await page
    .getByRole('button', { name: 'Create model attachment', exact: false })
    .click()
  await page.locator('.notebook-attachment').waitFor()
  await page.waitForTimeout(900)
  await page.reload({ waitUntil: 'networkidle' })
  await page.waitForTimeout(500)
  assert.equal(await page.locator('.notebook-attachment').count(), 1)
  await page.getByRole('button', { name: 'Show pages', exact: true }).click()
  assert.equal(await page.locator('.page-thumbnail').count(), 4)
  await page.getByRole('button', { name: /Page 1: Physics/ }).click()
  assert.equal(await page.locator('.notebook-attachment').count(), 1)
  await page.getByRole('button', { name: 'Select', exact: true }).click()
  await page.locator('.notebook-attachment').hover()
  await page
    .getByRole('button', { name: 'Pin attachment', exact: true })
    .click()
  await uploadImageFixture()
  await page
    .getByRole('combobox', { name: 'Destination attachment' })
    .selectOption({ index: 1 })
  await page.getByRole('button', { name: 'Add image', exact: true }).click()
  await page
    .locator('.attachment-caption')
    .filter({ hasText: 'Source image · integration pending' })
    .waitFor()
  await page
    .getByRole('button', { name: 'Unpin attachment', exact: true })
    .waitFor()
  console.log(
    '[browser] Normal insertion and pending image requests to a pinned existing model verified',
  )
  await page.setViewportSize({ width: 820, height: 1180 })
  await page.getByRole('button', { name: 'Fit page', exact: true }).click()
  await page.waitForTimeout(600)
  assert.ok(
    (await page.locator('.paper-sheet').boundingBox()).width > 580,
    'Portrait fit must use the current viewport after rotation',
  )
  await page.waitForTimeout(1200)
  await page.screenshot({ path: resolve(output, 'notebook-ipad-portrait.png') })
  await page.setViewportSize({ width: 1180, height: 820 })
  await page.getByRole('button', { name: 'Fit page', exact: true }).click()
  await page.waitForTimeout(600)
  await page.screenshot({
    path: resolve(output, 'notebook-ipad-landscape.png'),
  })
  assert.deepEqual(errors, [])
  console.log(
    '[browser] Page and attachment persistence, image upload and iPad portrait/landscape verified; no uncaught app errors',
  )
} catch (e) {
  await page.screenshot({ path: resolve(output, 'notebook-failure.png') })
  console.log(
    'failure DOM',
    await page.locator('.notebook-attachment').allTextContents(),
    'dialogs',
    await page.getByRole('dialog').allTextContents(),
    'errors',
    errors,
  )
  throw e
} finally {
  await browser.close()
}
