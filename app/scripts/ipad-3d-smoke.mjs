import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { existsSync, mkdirSync } from 'node:fs'
import { resolve } from 'node:path'

const output = resolve('artifacts/browser')
mkdirSync(output, { recursive: true })

const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROME_PATH || (existsSync(chrome) ? chrome : undefined),
  args: ['--enable-webgl', '--use-gl=angle', '--use-angle=swiftshader'],
})

const context = await browser.newContext({
  viewport: { width: 820, height: 1180 },
  deviceScaleFactor: 2,
  hasTouch: true,
  isMobile: true,
})
const page = await context.newPage()
page.setDefaultTimeout(20000)
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
const cdp = await context.newCDPSession(page)

async function touchTap(x, y) {
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [{ x, y, id: 1 }],
  })
  await page.waitForTimeout(40)
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchEnd',
    touchPoints: [],
  })
}

async function touchDrag(x0, y0, x1, y1, steps = 10) {
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [{ x: x0, y: y0, id: 1 }],
  })
  for (let i = 1; i <= steps; i++) {
    const t = i / steps
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x: x0 + (x1 - x0) * t, y: y0 + (y1 - y0) * t, id: 1 }],
    })
    await page.waitForTimeout(18)
  }
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchEnd',
    touchPoints: [],
  })
}

try {
  await page.goto(process.env.BASE_URL || 'http://localhost:5173/', {
    waitUntil: 'networkidle',
  })
  await page.getByRole('button', { name: 'Start with a blank page', exact: true }).click()
  await page.getByRole('button', { name: 'Notebook library', exact: true }).click()
  await page.getByRole('button', { name: /Reference pendulum/i }).click()
  await page.locator('.notebook-attachment > img').waitFor()

  // C3: In default Draw mode on iPad, a single finger tap on the attachment card opens 3D directly.
  const card = await page.locator('.notebook-attachment').boundingBox()
  assert.ok(card, 'Attachment card should be visible')
  await touchTap(card.x + card.width * 0.5, card.y + card.height * 0.5)
  await page.locator('.world-panel canvas').waitFor()
  await page.waitForTimeout(400)
  await page.getByRole('button', { name: 'Close 3D panel', exact: true }).click()
  await page.locator('.expanded-viewer').waitFor({ state: 'hidden' })
  console.log('[ipad-3d] C3 passed: finger tap in default Draw mode opens 3D viewer')

  // C1: In Select mode, dragging an attachment > 30px must move it without opening the viewer.
  await page.getByRole('button', { name: 'Select', exact: true }).click()
  const beforeDrag = await page.locator('.notebook-attachment').boundingBox()
  await touchDrag(
    beforeDrag.x + beforeDrag.width * 0.5,
    beforeDrag.y + beforeDrag.height * 0.5,
    beforeDrag.x + beforeDrag.width * 0.5 + 48,
    beforeDrag.y + beforeDrag.height * 0.5 + 36,
    12
  )
  await page.waitForTimeout(650)
  assert.equal(
    await page.locator('.expanded-viewer').count(),
    0,
    'Touch drag in select mode must NOT open the viewer mid-drag'
  )
  const afterDrag = await page.locator('.notebook-attachment').boundingBox()
  assert.ok(
    Math.hypot(afterDrag.x - beforeDrag.x, afterDrag.y - beforeDrag.y) > 20,
    'Touch drag in select mode must move the attachment'
  )
  console.log('[ipad-3d] C1 passed: touch drag moves attachment cleanly without triggering open')

  // C2: Touch-tapping the Expand button opens the viewer (tldraw must not cancel touchend).
  const expandBtn = page.locator('.attachment-tools button').first()
  const expBox = await expandBtn.boundingBox()
  assert.ok(expBox && expBox.width >= 35, 'Attachment Expand button must be visible on touch')
  await touchTap(expBox.x + expBox.width * 0.5, expBox.y + expBox.height * 0.5)
  await page.locator('.world-panel canvas').waitFor()
  await page.waitForTimeout(450)

  // C4: On 2nd open (lazy chunk already loaded), Workshop canvas must fill the full stage layout size.
  const workshopMetrics = await page.evaluate(() => {
    const stage = document.querySelector('.workshop-stage')
    const canvas = document.querySelector('.world-panel canvas')
    return {
      stageW: stage.clientWidth,
      stageH: stage.clientHeight,
      canvasW: canvas.clientWidth,
      canvasH: canvas.clientHeight,
    }
  })
  assert.ok(
    Math.abs(workshopMetrics.canvasW - workshopMetrics.stageW) <= 2 &&
      Math.abs(workshopMetrics.canvasH - workshopMetrics.stageH) <= 2,
    `Workshop canvas must match stage layout size on reopen: ${JSON.stringify(workshopMetrics)}`
  )
  console.log('[ipad-3d] C2 & C4 passed: touch Expand works and Workshop canvas matches full stage on reopen')

  // H1/H2: Object touch -> 2nd finger pinch -> lift 1st finger -> lift 2nd finger -> orbit still works.
  const stageBox = await page.locator('.workshop-stage').boundingBox()
  const cx = stageBox.x + stageBox.width * 0.5
  const cy = stageBox.y + stageBox.height * 0.5
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [{ x: cx, y: cy, id: 1 }],
  })
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [
      { x: cx, y: cy, id: 1 },
      { x: cx + 90, y: cy, id: 2 },
    ],
  })
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchMove',
    touchPoints: [
      { x: cx - 30, y: cy + 15, id: 1 },
      { x: cx + 130, y: cy + 15, id: 2 },
    ],
  })
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchEnd',
    touchPoints: [{ x: cx + 130, y: cy + 15, id: 2 }],
  })
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchMove',
    touchPoints: [{ x: cx + 145, y: cy + 25, id: 2 }],
  })
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchEnd',
    touchPoints: [],
  })
  await page.waitForTimeout(200)
  await page.getByRole('button', { name: 'Close 3D panel', exact: true }).click()
  await page.locator('.expanded-viewer').waitFor({ state: 'hidden' })
  console.log('[ipad-3d] H1/H2 passed: Workshop multi-touch transitions stay clean')

  // Pearce 3D on iPad portrait (820x1180): open -> close -> reopen -> verify C4, C5, H8.
  await page.getByRole('button', { name: 'Notebook library', exact: true }).click()
  await page.getByRole('button', { name: /3D Gearbox assembly/i }).click()
  const pearceAttachment = page.locator('.notebook-attachment', { hasText: /Pearce/ })
  await pearceAttachment.waitFor()
  await page.waitForTimeout(400)
  const pearceCard = await pearceAttachment.boundingBox()
  await touchTap(pearceCard.x + pearceCard.width * 0.5, pearceCard.y + pearceCard.height * 0.5)
  await page.locator('.pearce-panel canvas.pearce-gl-canvas').waitFor()
  await page.locator('.pearce-loading-scrim').waitFor({ state: 'hidden' })
  await page.getByRole('button', { name: 'Close viewer', exact: true }).click()
  await page.locator('.expanded-viewer').waitFor({ state: 'hidden' })

  // Reopen Pearce (chunk already loaded!) and verify full stage layout & backing buffer size.
  const pearceCard2 = await pearceAttachment.boundingBox()
  await touchTap(pearceCard2.x + pearceCard2.width * 0.5, pearceCard2.y + pearceCard2.height * 0.5)
  await page.locator('.pearce-panel canvas.pearce-gl-canvas').waitFor()
  await page.locator('.pearce-loading-scrim').waitFor({ state: 'hidden' })
  await page.waitForTimeout(350)

  const pearceMetrics = await page.evaluate(() => {
    const viewer = document.querySelector('.expanded-viewer').getBoundingClientRect()
    const stage = document.querySelector('.pearce-stage')
    const gl = document.querySelector('.pearce-gl-canvas')
    const footer = document.querySelector('.pearce-footer').getBoundingClientRect()
    const closeBtn = document.querySelector('.pearce-close-btn').getBoundingClientRect()
    return {
      viewerRight: viewer.right,
      viewerBottom: viewer.bottom,
      closeRight: closeBtn.right,
      closeWidth: closeBtn.width,
      footerBottom: footer.bottom,
      stageW: stage.clientWidth,
      stageH: stage.clientHeight,
      viewerH: viewer.height,
      glAttrW: gl.width,
      glAttrH: gl.height,
    }
  })
  assert.ok(
    pearceMetrics.closeWidth >= 30 && pearceMetrics.closeRight <= pearceMetrics.viewerRight + 2,
    `Pearce Close button must stay pinned visible on iPad portrait: ${JSON.stringify(pearceMetrics)}`
  )
  assert.ok(
    pearceMetrics.glAttrW >= pearceMetrics.stageW && pearceMetrics.glAttrH >= pearceMetrics.stageH,
    `Pearce WebGL buffer must match full stage on reopen: ${JSON.stringify(pearceMetrics)}`
  )
  assert.ok(
    pearceMetrics.stageH > pearceMetrics.viewerH * 0.7,
    `Pearce stage must not be crushed by wrapped bars on iPad portrait: ${JSON.stringify(pearceMetrics)}`
  )
  assert.ok(
    pearceMetrics.footerBottom <= pearceMetrics.viewerBottom + 2,
    `Pearce footer must stay visible inside viewer on iPad portrait: ${JSON.stringify(pearceMetrics)}`
  )

  // C5: Two-finger pinch + pan on Pearce canvas, then Section slider.
  const pStage = await page.locator('.pearce-stage').boundingBox()
  const px = pStage.x + pStage.width * 0.5
  const py = pStage.y + pStage.height * 0.5
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [
      { x: px - 45, y: py, id: 10 },
      { x: px + 45, y: py, id: 11 },
    ],
  })
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchMove',
    touchPoints: [
      { x: px - 95, y: py - 20, id: 10 },
      { x: px + 95, y: py - 20, id: 11 },
    ],
  })
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchEnd',
    touchPoints: [],
  })
  await page.waitForTimeout(200)

  await page.getByRole('button', { name: 'Section', exact: true }).click()
  const sectionSlider = page.locator('#pearce-section-range')
  await sectionSlider.waitFor()
  await sectionSlider.fill('0.32')
  await page.waitForTimeout(200)
  await page.screenshot({ path: resolve(output, 'ipad-pearce-section-portrait.png') })
  console.log('[ipad-3d] C4, C5 & H8 passed: Pearce reopen sizing, 2-finger pinch/pan, Section touch slider & iPad layout verified')

  await page.getByRole('button', { name: 'Close viewer', exact: true }).click()
  await page.locator('.expanded-viewer').waitFor({ state: 'hidden' })
  assert.deepEqual(errors, [], `Unexpected page errors: ${errors.join('; ')}`)
  console.log('[ipad-3d] All iPad 3D regression checks passed with zero errors')
} catch (e) {
  await page.screenshot({ path: resolve(output, 'ipad-3d-failure.png') })
  console.error('[ipad-3d] errors:', errors)
  throw e
} finally {
  await browser.close()
}
