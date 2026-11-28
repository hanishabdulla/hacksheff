import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { existsSync, mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROME_PATH || (existsSync(chrome) ? chrome : undefined),
  args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
})
const context = await browser.newContext({
  viewport: { width: 1180, height: 820 },
  permissions: ['microphone'],
  hasTouch: true,
})
await context.addInitScript(() => {
  localStorage.setItem('chalk-auto-listen', 'true')
  window.__micRequests = 0
  const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
  navigator.mediaDevices.getUserMedia = (...args) => {
    window.__micRequests++
    return original(...args)
  }
})
const page = await context.newPage()
page.setDefaultTimeout(12000)
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
const output = resolve('artifacts/browser')
mkdirSync(output, { recursive: true })
try {
  await page.goto(process.env.BASE_URL || 'http://localhost:5173/', { waitUntil: 'networkidle' })
  await page.getByRole('button', { name: 'Open sample notebook', exact: true }).click()
  await page.waitForTimeout(1200)
  const paper = await page.locator('.paper-sheet').boundingBox(),
    s = paper.width / 960
  const count = await page.locator('.tl-shape').count()
  await page.mouse.move(paper.x - 80, paper.y + 100)
  await page.mouse.down()
  await page.mouse.move(paper.x - 30, paper.y + 250, { steps: 10 })
  await page.mouse.up()
  assert.equal(
    await page.locator('.tl-shape').count(),
    count,
    'Starting outside paper must not make ink'
  )
  const ids = await page
    .locator('.tl-shape')
    .evaluateAll((nodes) => nodes.map((n) => n.dataset.shapeId))
  await page.mouse.move(paper.x + paper.width - 40, paper.y + 200)
  await page.mouse.down()
  await page.mouse.move(paper.x + paper.width + 90, paper.y + 240, { steps: 20 })
  await page.mouse.move(paper.x + paper.width - 70, paper.y + 280, { steps: 10 })
  await page.mouse.up()
  await page.waitForTimeout(250)
  const newInk = await page.locator('.tl-shape').evaluateAll(
    (nodes, ids) =>
      nodes
        .filter((n) => !ids.includes(n.dataset.shapeId))
        .map((n) => {
          const r = n.getBoundingClientRect()
          return { x: r.x, y: r.y, right: r.right, bottom: r.bottom }
        }),
    ids
  )
  assert.equal(newInk.length, 1)
  assert.ok(newInk[0].right <= paper.x + paper.width + 1, 'Stroke must end at the paper boundary')
  assert.ok(
    newInk[0].bottom < paper.y + 270,
    'A captured stroke must not resume when reentering the paper'
  )
  await page.mouse.move(paper.x + 40, paper.y + 300)
  await page.mouse.down()
  await page.mouse.move(paper.x + 80, paper.y + 330, { steps: 8 })
  await page.mouse.up()
  assert.equal(
    await page.locator('.tl-shape').count(),
    count + 2,
    'A new stroke must work normally after a clipped stroke'
  )
  await page.getByRole('button', { name: 'Undo', exact: true }).click()
  await page.getByRole('button', { name: 'Undo', exact: true }).click()
  console.log(
    '[scroll] Outside starts ignored; edge-crossing stroke is clipped and cannot resume outside'
  )
  await page.mouse.move(paper.x + paper.width / 2, paper.y + 250)
  await page.mouse.wheel(160, 400)
  await page.waitForTimeout(500)
  const position = await page
    .locator('.notebook-scroll')
    .evaluate((n) => ({ x: n.scrollLeft, y: n.scrollTop }))
  assert.equal(position.x, 0)
  assert.ok(position.y > 300)
  await page
    .getByRole('button', { name: /Page 2: Engineering/ })
    .getAttribute('aria-current')
    .then((v) => assert.equal(v, 'page'))
  const next = await page.locator('.paper-sheet').boundingBox()
  assert.ok(Math.abs(next.x - paper.x) < 1)
  assert.ok(
    await page.locator('.paper-preview-sheet').evaluateAll((nodes) =>
      nodes.some((n) => {
        const r = n.getBoundingClientRect()
        return r.bottom > 134 && r.top < 780
      })
    )
  )
  await page.screenshot({ path: resolve(output, 'notebook-continuous-scroll.png') })
  await page.mouse.wheel(-200, -430)
  await page.waitForTimeout(500)
  assert.equal(
    await page.getByRole('button', { name: /Page 1: Physics/ }).getAttribute('aria-current'),
    'page'
  )
  assert.equal(await page.locator('.tl-shape').count(), count)
  console.log(
    '[scroll] Wheel reveals adjacent real pages in both directions, with no horizontal drift'
  )
  await page.getByRole('button', { name: 'Explore', exact: true }).click()
  const r = await page.locator('.paper-sheet').boundingBox(),
    z = r.width / 960
  await page.mouse.move(r.x + 90 * z, r.y + 450 * z)
  await page.mouse.down()
  for (const [x, y] of [
    [418, 450],
    [418, 740],
    [90, 740],
    [90, 450],
  ])
    await page.mouse.move(r.x + x * z, r.y + y * z, { steps: 8 })
  await page.mouse.up()
  await page.getByRole('button', { name: 'Record a question', exact: true }).waitFor()
  await page.waitForTimeout(500)
  assert.equal(
    await page.evaluate(() => window.__micRequests),
    0,
    'Granted permission and legacy auto-listen preference must not activate the mic'
  )
  assert.equal(await page.getByRole('button', { name: 'Stop recording', exact: true }).count(), 0)
  await page.getByRole('button', { name: 'Record a question', exact: true }).click()
  await page.getByRole('button', { name: 'Stop recording', exact: true }).waitFor()
  assert.equal(await page.evaluate(() => window.__micRequests), 1)
  await page.getByRole('button', { name: 'Dismiss Explore prompt' }).click()
  assert.equal(await page.getByRole('button', { name: 'Stop recording', exact: true }).count(), 0)
  console.log(
    '[scroll] Selection never requests a microphone; explicit tap starts and dismissal cancels'
  )
  // Native finger scroll must work over ink as well as the grey gutter.
  await page.getByRole('button', { name: 'Pen', exact: true }).click()
  const touch = await context.newCDPSession(page)
  const x = paper.x + paper.width * 0.45
  await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: 650 }] })
  for (let y = 630; y >= 260; y -= 20) {
    await touch.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x: x + (650 - y) * 0.12, y }],
    })
    await page.waitForTimeout(16)
  }
  await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await page.waitForTimeout(500)
  const touched = await page
    .locator('.notebook-scroll')
    .evaluate((n) => ({ x: n.scrollLeft, y: n.scrollTop }))
  assert.equal(touched.x, 0)
  assert.ok(touched.y > 100, 'Finger movement over the page should scroll vertically')
  await page.screenshot({ path: resolve(output, 'notebook-touch-scroll.png') })
  await page.getByRole('button', { name: /Page 1: Physics/ }).click()
  await page.waitForTimeout(200)
  const beforePalm = await page.locator('.notebook-scroll').evaluate((n) => n.scrollTop)
  const sheet = await page.locator('.paper-sheet').boundingBox()
  const px = sheet.x + 50,
    py = sheet.y + 80
  await touch.send('Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x: px,
    y: py,
    button: 'left',
    buttons: 1,
    pointerType: 'pen',
    force: 0.5,
  })
  await touch.send('Input.dispatchMouseEvent', {
    type: 'mouseMoved',
    x: px + 10,
    y: py + 10,
    buttons: 1,
    pointerType: 'pen',
    force: 0.5,
  })
  await touch.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [{ x: px + 80, y: py + 180 }],
  })
  for (let dy = 0; dy < 100; dy += 20)
    await touch.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x: px + 80, y: py + 180 - dy }],
    })
  await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await touch.send('Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x: px + 20,
    y: py + 20,
    button: 'left',
    buttons: 0,
    pointerType: 'pen',
    force: 0,
  })
  await page.waitForTimeout(200)
  assert.equal(
    await page.locator('.notebook-scroll').evaluate((n) => n.scrollTop),
    beforePalm,
    'A palm must not scroll during a Pencil stroke'
  )
  console.log('[scroll] Emulated palm contact cannot scroll an active Pencil stroke')
  assert.deepEqual(errors, [])
  console.log('[scroll] Emulated finger scroll over notes moves vertically without drawing or sway')
} catch (e) {
  await page.screenshot({ path: resolve(output, 'notebook-scroll-failure.png') })
  console.log('errors', errors)
  throw e
} finally {
  await browser.close()
}
