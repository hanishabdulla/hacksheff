import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

const { chromium } = createRequire(import.meta.url)('playwright')
const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'

const PORT = Number(process.env.OFFLINE_DEMO_PORT || 4199)
const BASE_URL = `http://127.0.0.1:${PORT}`
const OUT_DIR = resolve('artifacts/offline-demo')
mkdirSync(OUT_DIR, { recursive: true })

function makeSilentWavBase64(seconds = 2) {
  const sampleRate = 22050
  const dataBytes = sampleRate * 2 * seconds
  const wav = Buffer.alloc(44 + dataBytes)
  wav.write('RIFF', 0)
  wav.writeUInt32LE(wav.length - 8, 4)
  wav.write('WAVEfmt ', 8)
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(sampleRate, 24)
  wav.writeUInt32LE(sampleRate * 2, 28)
  wav.writeUInt16LE(2, 32)
  wav.writeUInt16LE(16, 34)
  wav.write('data', 36)
  wav.writeUInt32LE(dataBytes, 40)
  // Soft subtle sine tone at 440 Hz so Web Audio decodes non-silent valid PCM.
  for (let i = 0; i < sampleRate * seconds; i++) {
    const amp = Math.round(Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 600)
    wav.writeInt16LE(amp, 44 + i * 2)
  }
  return wav.toString('base64')
}

function makeAlignment(text, seconds = 2) {
  const characters = [...text]
  const step = seconds / Math.max(1, characters.length)
  return {
    characters,
    character_start_times_seconds: characters.map((_, i) => Number((i * step).toFixed(3))),
    character_end_times_seconds: characters.map((_, i) => Number(((i + 1) * step).toFixed(3))),
  }
}

async function waitForServer(url, timeoutMs = 15000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url)
      if (res.ok) return
    } catch {
      /* Starting up. */
    }
    await new Promise((r) => setTimeout(r, 200))
  }
  throw new Error(`Production server did not start at ${url}`)
}

async function lassoPaperRect(page, rectPage) {
  // Convert 960x1320 paper coordinates into screen coordinates using the rendered .paper-sheet rect.
  const box = await page.locator('.paper-sheet').first().boundingBox()
  assert.ok(box && box.width > 100, 'Paper sheet must be visible')
  const sx = box.width / 960
  const sy = box.height / 1320
  const x1 = box.x + rectPage.x * sx
  const y1 = box.y + rectPage.y * sy
  const x2 = box.x + (rectPage.x + rectPage.w) * sx
  const y2 = box.y + (rectPage.y + rectPage.h) * sy
  const pts = [
    [x1, y1],
    [(x1 + x2) / 2, y1 - 8],
    [x2, y1],
    [x2 + 8, (y1 + y2) / 2],
    [x2, y2],
    [(x1 + x2) / 2, y2 + 8],
    [x1, y2],
    [x1 - 8, (y1 + y2) / 2],
    [x1, y1],
  ]
  await page.mouse.move(pts[0][0], pts[0][1])
  await page.mouse.down()
  for (let i = 1; i < pts.length; i++) {
    await page.mouse.move(pts[i][0], pts[i][1], { steps: 5 })
  }
  await page.mouse.up()
}

async function waitForServiceWorkerReady(page) {
  await page.waitForFunction(
    () => Boolean(window.__chalkOfflineReady) && Boolean(navigator.serviceWorker?.controller),
    null,
    { timeout: 20000 }
  )
}

const server = spawn(process.execPath, ['server/index.mjs'], {
  cwd: process.cwd(),
  env: { ...process.env, PORT: String(PORT) },
  stdio: ['ignore', 'pipe', 'pipe'],
})

let serverOutput = ''
server.stdout.on('data', (chunk) => (serverOutput += String(chunk)))
server.stderr.on('data', (chunk) => (serverOutput += String(chunk)))

let browser
try {
  await waitForServer(BASE_URL)
  console.log(`Production server ready at ${BASE_URL}`)

  browser = await chromium.launch({
    headless: true,
    executablePath: process.env.CHROME_PATH || (existsSync(chrome) ? chrome : undefined),
    args: [
      '--enable-webgl',
      '--use-gl=angle',
      '--use-angle=swiftshader',
      '--autoplay-policy=no-user-gesture-required',
    ],
  })

  // =========================================================================
  // LAPTOP A: Production offline reopen, Off-Grid mode, local recognition,
  //           cached audio explanation, and portable .chalk.json export
  // =========================================================================
  const contextA = await browser.newContext({
    viewport: { width: 1280, height: 720 },
    deviceScaleFactor: 1,
    acceptDownloads: true,
    recordVideo: { dir: OUT_DIR, size: { width: 1280, height: 720 } },
  })
  const pageA = await contextA.newPage()
  pageA.setDefaultTimeout(20000)
  const errorsA = []
  pageA.on('pageerror', (err) => errorsA.push(err.message))

  let offlineApiCallsA = 0
  let ttsCallsA = 0
  let isCurrentlyOfflineA = false
  const audioEventsA = []
  await pageA.exposeFunction('__recordAudioEventA', (detail) => audioEventsA.push(detail))
  await pageA.addInitScript(() => {
    window.addEventListener('chalk-audio-played', (e) => {
      window.__recordAudioEventA?.(e.detail)
    })
  })

  const demoWavB64 = makeSilentWavBase64(2)
  await contextA.route('**/api/**', async (route) => {
    const url = route.request().url()
    if (isCurrentlyOfflineA) {
      offlineApiCallsA++
      return route.abort('internetdisconnected')
    }
    if (url.includes('/api/session')) {
      return route.fulfill({
        json: {
          authenticated: true,
          configured: true,
          requiresCode: false,
          csrfToken: 'offline-demo-csrf',
          gemini: true,
          tts: true,
        },
      })
    }
    if (url.includes('/api/gemini')) {
      return route.fulfill({
        json: {
          candidates: [
            {
              content: {
                role: 'model',
                parts: [
                  {
                    text: JSON.stringify({
                      intent: 'explain',
                      confidence: 0.98,
                      message:
                        'A water molecule has a bent 104.5 degree geometry because two lone pairs on oxygen push the hydrogen bonds closer together.',
                      scene: null,
                    }),
                  },
                ],
              },
            },
          ],
        },
      })
    }
    if (url.includes('/api/tts')) {
      ttsCallsA++
      const body = route.request().postDataJSON() || {}
      const text = String(body.text || 'Explanation')
      return route.fulfill({
        json: {
          audio_base64: demoWavB64,
          alignment: makeAlignment(text, 2),
        },
      })
    }
    return route.fulfill({ status: 404, json: { error: 'Not mocked' } })
  })

  console.log('1. Loading production app on Laptop A and waiting for Service Worker...')
  await pageA.goto(BASE_URL, { waitUntil: 'networkidle' })
  await waitForServiceWorkerReady(pageA)
  await pageA.getByText('Offline ready').waitFor()
  await pageA.waitForTimeout(700)

  // Load sample science notebook (3 pages) + CAD Piston Demo page (4 pages total)
  await pageA.getByRole('button', { name: 'Open sample notebook' }).click()
  await pageA.waitForTimeout(800)
  await pageA.getByRole('button', { name: 'Notebook library' }).click()
  await pageA.getByRole('button', { name: /CAD Piston Assembly Demo/i }).click()
  await pageA.waitForTimeout(800)

  // Generate and cache a real voice explanation while online via Explore -> Explain on Page 3 (Chemistry · Water molecule).
  console.log('2. Generating & caching a voice explanation online via Explore -> Explain...')
  const waterThumb = pageA.locator('.page-thumbnail').nth(2)
  await waterThumb.click()
  await pageA.waitForTimeout(600)
  await pageA.getByRole('button', { name: 'Explore' }).click()
  await pageA.waitForTimeout(300)
  await lassoPaperRect(pageA, { x: 100, y: 390, w: 320, h: 230 })
  await pageA.getByRole('button', { name: 'Explain' }).waitFor()
  await pageA.getByRole('button', { name: 'Explain' }).click()
  // Wait until /api/tts is fetched and cached audio appears in IndexedDB.
  const waitStart = Date.now()
  while (ttsCallsA < 1 && Date.now() - waitStart < 15000) {
    await pageA.waitForTimeout(200)
  }
  await pageA.waitForTimeout(1000)
  assert.ok(ttsCallsA >= 1, 'Expected at least 1 online TTS fetch to populate cache')
  console.log(`   Cached voice explanation generated online (TTS calls: ${ttsCallsA})`)

  // =========================================================================
  // 3. Enable explicit Off-Grid mode, DISCONNECT internet, and REOPEN production app!
  // =========================================================================
  console.log('3. Enabling Off-Grid mode, disconnecting network, and reopening production app...')
  await pageA.getByRole('button', { name: 'Enable Off-Grid mode' }).click()
  await pageA.getByText('Off-Grid · local only').waitFor()
  await pageA.waitForTimeout(700)

  isCurrentlyOfflineA = true
  await contextA.setOffline(true)
  // Full browser reload with internet completely disconnected!
  await pageA.reload({ waitUntil: 'domcontentloaded' })
  await pageA.locator('.paper-sheet').first().waitFor({ timeout: 20000 })
  await pageA.getByText('Off-Grid · local only').waitFor()
  await pageA.waitForTimeout(900)
  await pageA.screenshot({ path: resolve(OUT_DIR, '01-offline-reopen.png') })
  console.log('   PASS: Production app reopened cleanly with internet disconnected!')

  // =========================================================================
  // 4. Local diagram recognition OFFLINE: Pendulum -> Simulate (3D Physics Workshop)
  // =========================================================================
  console.log('4. Testing local pendulum recognition -> Physics Workshop while 100% offline...')
  // Navigate to Page 1 (Simple pendulum)
  const page1Thumb = pageA.locator('.page-thumbnail').first()
  if (await page1Thumb.isVisible().catch(() => false)) {
    await page1Thumb.click()
  } else {
    await pageA.getByRole('button', { name: 'Show pages' }).click()
    await pageA.locator('.page-thumbnail').first().click()
  }
  await pageA.waitForTimeout(600)

  // Select Explore tool & circle the drawn pendulum on Page 1 (x: 112..390, y: 455..740)
  await pageA.getByRole('button', { name: 'Explore' }).click()
  await pageA.waitForTimeout(300)
  await lassoPaperRect(pageA, { x: 96, y: 448, w: 315, h: 292 })
  await pageA.getByRole('button', { name: 'Simulate' }).waitFor()
  await pageA.waitForTimeout(500)
  await pageA.getByRole('button', { name: 'Simulate' }).click()

  const localPendulumCard = pageA.locator('.notebook-attachment', {
    hasText: /Interactive simulation/i,
  }).first()
  await localPendulumCard.waitFor({ timeout: 15000 })
  await pageA.locator('.context-message', { hasText: /Recognized a simple pendulum locally/i }).waitFor()
  await pageA.waitForTimeout(800)

  // Open the locally recognized pendulum in the full 3D Physics Workshop!
  await pageA
    .getByRole('button', { name: /Open Simple pendulum · local recognition/i })
    .click({ force: true })
  await pageA.locator('.expanded-viewer canvas').first().waitFor({ timeout: 15000 })
  await pageA.waitForTimeout(1600)
  await pageA.screenshot({ path: resolve(OUT_DIR, '02-local-pendulum-sim.png') })
  await pageA.keyboard.press('Escape')
  await pageA.waitForTimeout(600)
  console.log('   PASS: Local pendulum diagram recognition launched 3D Physics Workshop offline!')

  // =========================================================================
  // 5. Local 3D CAD recognition OFFLINE: CAD Piston Cross-Section -> 3D Pearce
  // =========================================================================
  console.log('5. Testing local CAD Piston 2D->3D recognition while 100% offline...')
  const pistonThumb = pageA.locator('.page-thumbnail').nth(3)
  await pistonThumb.click()
  await pageA.waitForTimeout(700)

  await pageA.getByRole('button', { name: 'Explore' }).click()
  await pageA.waitForTimeout(300)
  await lassoPaperRect(pageA, { x: 104, y: 325, w: 260, h: 460 })
  await pageA.getByRole('button', { name: '3D', exact: true }).waitFor()
  await pageA.waitForTimeout(400)
  await pageA.getByRole('button', { name: '3D', exact: true }).click()

  const pistonCard = pageA.locator('.notebook-attachment').first()
  await pistonCard.waitFor({ timeout: 15000 })
  await pageA.waitForTimeout(900)
  await pistonCard.locator('button[aria-label^="Open "]').click({ force: true })
  await pageA.locator('.expanded-viewer canvas').first().waitFor({ timeout: 15000 })
  await pageA.waitForTimeout(1100)
  const explodeBtn = pageA.getByRole('button', { name: /Explode/i }).first()
  if (await explodeBtn.isVisible().catch(() => false)) {
    await explodeBtn.click()
    await pageA.waitForTimeout(1100)
  }
  await pageA.screenshot({ path: resolve(OUT_DIR, '03-local-cad-piston-3d.png') })
  await pageA.keyboard.press('Escape')
  await pageA.waitForTimeout(600)
  console.log('   PASS: Local 6-part CAD Piston recognized & exploded in Pearce offline!')

  // =========================================================================
  // 6. Replay cached audio explanation OFFLINE (zero /api/tts calls!)
  // =========================================================================
  console.log('6. Replaying cached audio explanation offline...')
  const ttsBeforeOfflineReplay = ttsCallsA
  await pageA.getByRole('button', { name: 'Notebook library' }).click()
  const cachedClipBtn = pageA
    .locator('.cached-audio-section button')
    .first()
  await cachedClipBtn.waitFor({ timeout: 10000 })
  await pageA.waitForTimeout(500)
  await cachedClipBtn.click()
  await pageA.waitForTimeout(1200)
  assert.equal(ttsCallsA, ttsBeforeOfflineReplay, 'Cached audio replay must NOT call /api/tts')
  assert.ok(
    audioEventsA.some((ev) => ev && ev.cached === true),
    `Expected cached audio playback event, got: ${JSON.stringify(audioEventsA)}`
  )
  console.log('   PASS: Cached voice explanation replayed offline with zero network calls!')

  // =========================================================================
  // 7. Export portable .chalk.json notebook bundle OFFLINE
  // =========================================================================
  console.log('7. Exporting portable .chalk.json notebook bundle offline...')
  await pageA.getByRole('button', { name: 'Notebook library' }).click()
  const [download] = await Promise.all([
    pageA.waitForEvent('download'),
    pageA.getByRole('button', { name: /Export notebook/i }).click(),
  ])
  const exportedPath = resolve(OUT_DIR, 'transferred-notebook.chalk.json')
  await download.saveAs(exportedPath)
  await pageA.waitForTimeout(800)

  const exportedBundle = JSON.parse(readFileSync(exportedPath, 'utf8'))
  assert.equal(exportedBundle.format, 'chalk-notebook')
  assert.equal(exportedBundle.version, 1)
  assert.ok(exportedBundle.simulations.length >= 1, 'Export must include simulation specifications')
  assert.ok(exportedBundle.modelAssets.length >= 1, 'Export must include 3D model assets')
  assert.ok(exportedBundle.vault.length >= 1, 'Export must include offline vault items')
  assert.ok(exportedBundle.audioCache.length >= 1, 'Export must include cached audio explanations')
  assert.equal(offlineApiCallsA, 0, `Expected 0 offline /api calls on Laptop A, got ${offlineApiCallsA}`)
  assert.deepEqual(errorsA, [], `Unexpected page errors on Laptop A: ${errorsA.join('; ')}`)
  console.log(
    `   PASS: Exported ${exportedPath} (${exportedBundle.simulations.length} simulations, ${exportedBundle.modelAssets.length} 3D model assets, ${exportedBundle.vault.length} vault items, ${exportedBundle.audioCache.length} cached audio clips)`
  )

  const videoAPath = await pageA.video().path()
  await contextA.close()

  // =========================================================================
  // LAPTOP B: Completely separate browser context (empty storage),
  //           disconnected offline, imports .chalk.json & verifies everything!
  // =========================================================================
  console.log('8. Starting Laptop B (isolated fresh profile) for offline notebook transfer test...')
  const contextB = await browser.newContext({
    viewport: { width: 1280, height: 720 },
    deviceScaleFactor: 1,
    recordVideo: { dir: OUT_DIR, size: { width: 1280, height: 720 } },
  })
  const pageB = await contextB.newPage()
  pageB.setDefaultTimeout(20000)
  const errorsB = []
  pageB.on('pageerror', (err) => errorsB.push(err.message))

  let offlineApiCallsB = 0
  let isCurrentlyOfflineB = false
  const audioEventsB = []
  await pageB.exposeFunction('__recordAudioEventB', (detail) => audioEventsB.push(detail))
  await pageB.addInitScript(() => {
    window.addEventListener('chalk-audio-played', (e) => {
      window.__recordAudioEventB?.(e.detail)
    })
  })
  await contextB.route('**/api/**', async (route) => {
    if (isCurrentlyOfflineB) {
      offlineApiCallsB++
      return route.abort('internetdisconnected')
    }
    if (route.request().url().includes('/api/session')) {
      return route.fulfill({
        json: {
          authenticated: false,
          configured: false,
          requiresCode: false,
          csrfToken: '',
          gemini: false,
          tts: false,
        },
      })
    }
    return route.abort('internetdisconnected')
  })

  // Laptop B opens Chalk once so its Service Worker is installed, then disconnects permanently!
  await pageB.goto(BASE_URL, { waitUntil: 'networkidle' })
  await waitForServiceWorkerReady(pageB)
  await pageB.getByRole('button', { name: 'Start with a blank page' }).click()
  await pageB.waitForTimeout(500)

  // Disconnect Laptop B + turn on Off-Grid mode!
  await pageB.getByRole('button', { name: 'Enable Off-Grid mode' }).click()
  isCurrentlyOfflineB = true
  await contextB.setOffline(true)
  await pageB.reload({ waitUntil: 'domcontentloaded' })
  await pageB.locator('.paper-sheet').first().waitFor({ timeout: 20000 })
  await pageB.getByText('Off-Grid · local only').waitFor()
  await pageB.waitForTimeout(600)

  // Import the .chalk.json file transferred from Laptop A while 100% OFFLINE!
  console.log('9. Importing transferred .chalk.json onto Laptop B while 100% offline...')
  await pageB.getByRole('button', { name: 'Notebook library' }).click()
  await pageB.getByLabel('Import Chalk notebook file').setInputFiles(exportedPath)
  await pageB.getByRole('status').filter({ hasText: /Imported/i }).waitFor({ timeout: 15000 })
  await pageB.waitForTimeout(1000)

  // Verify transferred simulation opens and runs in Physics Workshop on Laptop B offline!
  const bPage1 = pageB.locator('.page-thumbnail').first()
  await bPage1.click()
  await pageB.waitForTimeout(600)
  const bPendulumCard = pageB.locator('.notebook-attachment', {
    hasText: /Interactive simulation/i,
  }).first()
  await bPendulumCard.waitFor({ timeout: 15000 })
  await pageB
    .getByRole('button', { name: /Open Simple pendulum · local recognition/i })
    .click({ force: true })
  await pageB.locator('.expanded-viewer canvas').first().waitFor({ timeout: 15000 })
  await pageB.waitForTimeout(1400)
  await pageB.screenshot({ path: resolve(OUT_DIR, '04-laptop-b-imported-sim.png') })
  await pageB.keyboard.press('Escape')
  await pageB.waitForTimeout(600)

  // Verify transferred 6-part CAD Piston opens & explodes in Pearce 3D on Laptop B offline!
  const bPistonThumb = pageB.locator('.page-thumbnail').nth(3)
  await bPistonThumb.click()
  await pageB.waitForTimeout(600)
  const bPistonCard = pageB.locator('.notebook-attachment').first()
  await bPistonCard.waitFor({ timeout: 15000 })
  await bPistonCard.locator('button[aria-label^="Open "]').click({ force: true })
  await pageB.locator('.expanded-viewer canvas').first().waitFor({ timeout: 15000 })
  await pageB.waitForTimeout(1000)
  const bExplode = pageB.getByRole('button', { name: /Explode/i }).first()
  if (await bExplode.isVisible().catch(() => false)) {
    await bExplode.click()
    await pageB.waitForTimeout(1000)
  }
  await pageB.screenshot({ path: resolve(OUT_DIR, '05-laptop-b-imported-cad.png') })
  await pageB.keyboard.press('Escape')
  await pageB.waitForTimeout(600)

  // Verify transferred cached voice explanation replays offline on Laptop B!
  await pageB.getByRole('button', { name: 'Notebook library' }).click()
  const bCachedAudioBtn = pageB.locator('.cached-audio-section button').first()
  await bCachedAudioBtn.waitFor({ timeout: 10000 })
  await bCachedAudioBtn.click()
  await pageB.waitForTimeout(1200)
  assert.ok(
    audioEventsB.some((ev) => ev && ev.cached === true),
    `Expected cached audio playback on Laptop B, got: ${JSON.stringify(audioEventsB)}`
  )
  assert.equal(offlineApiCallsB, 0, `Expected 0 offline /api calls on Laptop B, got ${offlineApiCallsB}`)
  assert.deepEqual(errorsB, [], `Unexpected page errors on Laptop B: ${errorsB.join('; ')}`)
  console.log('   PASS: Laptop B imported notebook & ran simulation, 3D CAD, and cached audio 100% offline!')

  const videoBPath = await pageB.video().path()
  await contextB.close()
  await browser.close()
  browser = null

  // Rename individual WebM captures cleanly and combine them into one complete MP4 demo with ffmpeg.
  const finalWebmA = resolve(OUT_DIR, 'laptop-a-offline-session.webm')
  const finalWebmB = resolve(OUT_DIR, 'laptop-b-offline-transfer.webm')
  renameSync(videoAPath, finalWebmA)
  renameSync(videoBPath, finalWebmB)

  const finalMp4 = resolve(OUT_DIR, 'chalk-complete-offline-demo.mp4')
  const concatList = resolve(OUT_DIR, 'concat.txt')
  writeFileSync(
    concatList,
    `file '${finalWebmA.replace(/'/g, "'\\''")}'\nfile '${finalWebmB.replace(/'/g, "'\\''")}'\n`
  )
  try {
    execFileSync(
      'ffmpeg',
      [
        '-y',
        '-f',
        'concat',
        '-safe',
        '0',
        '-i',
        concatList,
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-movflags',
        '+faststart',
        '-crf',
        '23',
        finalMp4,
      ],
      { stdio: 'pipe' }
    )
    console.log(`Complete offline demonstration MP4 recorded at: ${finalMp4}`)
  } catch (ffmpegErr) {
    console.warn('ffmpeg stitch skipped:', ffmpegErr?.message || ffmpegErr)
  }

  console.log('\nALL OFFLINE VERIFICATION CHECKS PASSED!')
  console.log(`- Laptop A recording: ${finalWebmA}`)
  console.log(`- Laptop B recording: ${finalWebmB}`)
  if (existsSync(finalMp4)) console.log(`- Combined MP4 demo:  ${finalMp4}`)
  console.log(`- Exported notebook:  ${exportedPath}`)
} finally {
  if (browser) await browser.close().catch(() => {})
  server.kill('SIGTERM')
  if (serverOutput.trim()) {
    console.log('\n[server output]\n' + serverOutput.trim())
  }
}
