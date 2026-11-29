import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { chromium } from 'playwright'

const PORT = Number(process.env.BENCH_PORT || 4189)
const BASE_URL = `http://127.0.0.1:${PORT}`
const CHROME_PATH =
  process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'

function buildWavBase64(durationSec = 4.5, sampleRate = 22050) {
  const numSamples = Math.floor(durationSec * sampleRate)
  const dataBytes = numSamples * 2
  const buf = Buffer.alloc(44 + dataBytes)
  buf.write('RIFF', 0)
  buf.writeUInt32LE(36 + dataBytes, 4)
  buf.write('WAVE', 8)
  buf.write('fmt ', 12)
  buf.writeUInt32LE(16, 16)
  buf.writeUInt16LE(1, 20)
  buf.writeUInt16LE(1, 22)
  buf.writeUInt32LE(sampleRate, 24)
  buf.writeUInt32LE(sampleRate * 2, 28)
  buf.writeUInt16LE(2, 32)
  buf.writeUInt16LE(16, 34)
  buf.write('data', 36)
  buf.writeUInt32LE(dataBytes, 40)
  for (let i = 0; i < numSamples; i++) {
    const t = i / sampleRate
    const env = Math.min(1, t * 10) * Math.min(1, (durationSec - t) * 10)
    const sample = Math.round(Math.sin(2 * Math.PI * 220 * t) * 0.08 * env * 32767)
    buf.writeInt16LE(sample, 44 + i * 2)
  }
  return buf.toString('base64')
}

function inspectGlbStats(relPath) {
  const buf = readFileSync(resolve(relPath))
  const jsonLen = buf.readUInt32LE(12)
  const json = JSON.parse(buf.slice(20, 20 + jsonLen).toString('utf8'))
  const meshes = json.meshes || []
  const accessors = json.accessors || []
  const nodes = json.nodes || []
  const scenes = json.scenes || []

  let instancedTris = 0
  let instancedNodes = 0
  const meshBreakdown = new Map()

  function walk(idx) {
    const n = nodes[idx]
    if (!n) return
    if (n.mesh !== undefined) {
      instancedNodes++
      const m = meshes[n.mesh]
      let tris = 0
      for (const p of m.primitives || []) {
        tris +=
          p.indices !== undefined
            ? Math.floor((accessors[p.indices]?.count || 0) / 3)
            : Math.floor((accessors[p.attributes?.POSITION]?.count || 0) / 3)
      }
      instancedTris += tris
      const key = m.name || `mesh_${n.mesh}`
      const prev = meshBreakdown.get(key) || { count: 0, trisPerInstance: tris }
      prev.count++
      meshBreakdown.set(key, prev)
    }
    for (const c of n.children || []) walk(c)
  }
  for (const r of scenes[0]?.nodes || []) walk(r)

  return {
    file: relPath,
    sizeKB: Number((buf.length / 1024).toFixed(1)),
    nodeCount: nodes.length,
    uniqueMeshes: meshes.length,
    instancedMeshNodes: instancedNodes,
    renderedTriangles: instancedTris,
    meshes: [...meshBreakdown.entries()].map(([name, info]) => ({
      name,
      instances: info.count,
      trisPerInstance: info.trisPerInstance,
      totalTris: info.count * info.trisPerInstance,
    })),
  }
}

async function waitForServer(url, timeoutMs = 15000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url)
      if (res.ok) return
    } catch {
      /* waiting */
    }
    await new Promise((r) => setTimeout(r, 150))
  }
  throw new Error(`Server at ${url} did not start within ${timeoutMs}ms`)
}

async function launchGpuBrowser() {
  const baseArgs = [
    '--enable-webgl',
    '--ignore-gpu-blocklist',
    '--use-gl=angle',
    '--use-angle=metal',
    '--use-fake-ui-for-media-stream',
    '--use-fake-device-for-media-stream',
    '--autoplay-policy=no-user-gesture-required',
  ]
  const executablePath = existsSync(CHROME_PATH) ? CHROME_PATH : undefined

  for (const headless of [true, false]) {
    const browser = await chromium.launch({ headless, executablePath, args: baseArgs })
    const probeCtx = await browser.newContext()
    const probePage = await probeCtx.newPage()
    const gpu = await probePage.evaluate(() => {
      const c = document.createElement('canvas')
      const gl = c.getContext('webgl2') || c.getContext('webgl')
      if (!gl) return { ok: false, renderer: 'none', vendor: 'none' }
      const ext = gl.getExtension('WEBGL_debug_renderer_info')
      const renderer = ext
        ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL))
        : String(gl.getParameter(gl.RENDERER))
      const vendor = ext
        ? String(gl.getParameter(ext.UNMASKED_VENDOR_WEBGL))
        : String(gl.getParameter(gl.VENDOR))
      return { ok: true, renderer, vendor, ua: navigator.userAgent }
    })
    await probeCtx.close()
    if (gpu.ok && !/swiftshader|llvmpipe|software/i.test(gpu.renderer)) {
      return { browser, headless, gpu }
    }
    await browser.close()
  }

  throw new Error('Could not acquire hardware Metal WebGL renderer (only SwiftShader available)')
}

function fmtNum(v, digits = 1) {
  return typeof v === 'number' && Number.isFinite(v) ? v.toFixed(digits) : 'n/a'
}

function printMarkdownTable(title, rows) {
  console.log(`\n### ${title}`)
  console.log(
    '| Scenario | Render FPS | Frame p50 (ms) | Frame p95 (ms) | Work p95 (ms) | Longest 10s (ms) | Track FPS | Track Lat (ms) | Draw Calls | Triangles | JS Heap (MB) |'
  )
  console.log('| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |')
  for (const r of rows) {
    const s = r.snapshot
    const trackLat =
      s.trackingDelegate === 'off' ? 'off' : `${fmtNum(s.trackingLatencyMs)} (${s.trackingDelegate})`
    console.log(
      `| ${r.scenario} | ${fmtNum(s.fps)} | ${fmtNum(s.frameP50Ms)} | ${fmtNum(s.frameP95Ms)} | ${fmtNum(s.workP95Ms)} | ${fmtNum(s.longestFrame10sMs)} | ${fmtNum(s.trackingFps)} | ${trackLat} | ${s.drawCalls} | ${s.triangles.toLocaleString()} | ${s.jsHeapMb !== null ? fmtNum(s.jsHeapMb) : 'n/a'} |`
    )
  }
}

const serverProc = spawn('node', ['server/index.mjs'], {
  cwd: process.cwd(),
  env: { ...process.env, PORT: String(PORT) },
  stdio: ['ignore', 'pipe', 'pipe'],
})

let browser
try {
  await waitForServer(BASE_URL)
  const launched = await launchGpuBrowser()
  browser = launched.browser

  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    deviceScaleFactor: 2,
    permissions: ['camera'],
  })
  const page = await context.newPage()
  page.setDefaultTimeout(25000)

  const pageErrors = []
  page.on('pageerror', (err) => pageErrors.push(err.message))

  const wavBase64 = buildWavBase64(4.5, 22050)
  let ttsRequestCount = 0

  await page.route('**/api/session', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        authenticated: true,
        configured: true,
        requiresCode: false,
        csrfToken: 'bench-csrf-token',
        gemini: false,
        tts: true,
      }),
    })
  })

  await page.route('**/api/tts', async (route) => {
    ttsRequestCount++
    const body = route.request().postDataJSON() || {}
    const text = String(body.text || 'Inspecting mechanical component.')
    const chars = Array.from(text)
    const step = 4.5 / Math.max(1, chars.length)
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        audio_base64: wavBase64,
        alignment: {
          characters: chars,
          character_start_times_seconds: chars.map((_, i) => Number((i * step).toFixed(4))),
          character_end_times_seconds: chars.map((_, i) => Number(((i + 1) * step).toFixed(4))),
        },
      }),
    })
  })

  await page.goto(BASE_URL, { waitUntil: 'networkidle' })
  await page.getByRole('button', { name: 'Start with a blank page', exact: true }).click()
  await page.getByRole('button', { name: 'Notebook library', exact: true }).click()
  await page.getByRole('button', { name: /3D Gearbox assembly/i }).click()

  const pearceCard = page.locator('.notebook-attachment', { hasText: /Pearce/ })
  await pearceCard.waitFor()
  await page.getByRole('button', { name: 'Select', exact: true }).click()
  await pearceCard.hover()
  await page.getByRole('button', { name: /^Open /i }).click()

  await page.locator('.pearce-gl-canvas').waitFor()
  await page.locator('.pearce-loading-scrim').waitFor({ state: 'hidden', timeout: 30000 })
  await page.waitForFunction(() => Boolean(window.__pearcePerf))

  if (process.env.BENCH_RENDER_MODE) {
    await page.getByRole('button', { name: 'Display style', exact: true }).click()
    await page.getByRole('button', { name: process.env.BENCH_RENDER_MODE, exact: true }).click()
    await page.keyboard.press('Escape')
  }

  // Verify P-key perf HUD toggle (hidden by default)
  assert.equal(await page.locator('.pearce-perf-hud').count(), 0, 'Perf HUD must be hidden by default')
  await page.keyboard.press('p')
  await page.locator('.pearce-perf-hud').waitFor({ state: 'visible' })
  const hudText = await page.locator('.pearce-perf-hud').innerText()
  assert.ok(hudText.includes('Render FPS') && hudText.includes('Draw / Tris'), `Unexpected HUD text: ${hudText}`)
  await page.keyboard.press('p')
  assert.equal(await page.locator('.pearce-perf-hud').count(), 0, 'Perf HUD must hide after second P press')
  console.log('Verified P-key Perf HUD toggle (hidden -> visible -> hidden).')

  const measureWindow = async (warmupMs, sampleMs) => {
    await page.waitForTimeout(warmupMs)
    await page.evaluate(() => window.__pearcePerf.reset())
    await page.waitForTimeout(sampleMs)
    return await page.evaluate(() => window.__pearcePerf.getSnapshot())
  }

  const allModelConfigs = [
    { id: '2cylinder-engine', label: '2-Cylinder Engine (2CylinderEngine.glb)', file: 'public/models/2CylinderEngine.glb' },
    { id: 'gearbox-assy', label: 'Gearbox Assembly (GearboxAssy.glb)', file: 'public/models/GearboxAssy.glb' },
  ]
  const requestedModels = process.env.BENCH_MODELS
    ? new Set(process.env.BENCH_MODELS.split(',').map((s) => s.trim()).filter(Boolean))
    : null
  const modelConfigs = requestedModels
    ? allModelConfigs.filter((m) => requestedModels.has(m.id))
    : allModelConfigs
  if (modelConfigs.length === 0) {
    throw new Error(`BENCH_MODELS matched no models: ${process.env.BENCH_MODELS}`)
  }

  const allScenarios = new Set(['idle', 'rotate', 'scale', 'explode', 'section', 'tts'])
  const requestedScenarios = process.env.BENCH_SCENARIOS
    ? new Set(process.env.BENCH_SCENARIOS.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean))
    : allScenarios
  const hasScenario = (key) => requestedScenarios.has(key)
  const needsTracking = ['rotate', 'scale', 'explode', 'section', 'tts'].some(hasScenario)

  const allResults = {}
  const partSummariesByModel = {}

  for (const model of modelConfigs) {
    await page.evaluate((id) => window.__pearcePerf.loadCatalog(id), model.id)
    await page.locator('.pearce-loading-scrim').waitFor({ state: 'hidden', timeout: 30000 })
    await page.waitForTimeout(500)
    partSummariesByModel[model.id] = await page.evaluate(() => window.__pearcePerf.getParts())

    const rows = []

    // 1. Idle (no hand tracking)
    if (hasScenario('idle')) {
      await page.evaluate(() => {
        window.__pearcePerf.stopTracking()
        window.__pearcePerf.setSyntheticGesture('none')
        window.__pearcePerf.setInteractionMode('VIEW')
      })
      rows.push({ scenario: 'idle', snapshot: await measureWindow(1500, 4000) })
    }

    // Enable MediaPipe hand tracking for live active gesture + TTS tests
    let delegate = 'off'
    if (needsTracking) {
      delegate = await page.evaluate(() => window.__pearcePerf.startTracking())
      await page.waitForTimeout(1500)
    }

    // 2. One-hand rotate
    if (hasScenario('rotate')) {
      await page.evaluate(() => {
        window.__pearcePerf.setInteractionMode('VIEW')
        window.__pearcePerf.setSyntheticGesture('rotate')
      })
      rows.push({ scenario: 'one-hand rotate', snapshot: await measureWindow(1200, 4000) })
    }

    // 3. Two-hand scale
    if (hasScenario('scale')) {
      await page.evaluate(() => {
        window.__pearcePerf.setInteractionMode('VIEW')
        window.__pearcePerf.setSyntheticGesture('scale')
      })
      rows.push({ scenario: 'two-hand scale', snapshot: await measureWindow(1200, 4000) })
    }

    // 4. Explode
    if (hasScenario('explode')) {
      await page.evaluate(() => {
        window.__pearcePerf.setInteractionMode('EXPLODE')
        window.__pearcePerf.setSyntheticGesture('explode')
      })
      rows.push({ scenario: 'explode', snapshot: await measureWindow(1200, 4000) })
    }

    // 5. Section
    if (hasScenario('section')) {
      await page.evaluate(() => {
        window.__pearcePerf.setInteractionMode('SECTION')
        window.__pearcePerf.setSyntheticGesture('section')
      })
      rows.push({ scenario: 'section', snapshot: await measureWindow(1200, 4000) })
    }

    // 6. While TTS audio plays (keep MediaPipe live to reflect active voice + tracking load)
    if (hasScenario('tts')) {
      await page.evaluate(() => {
        window.__pearcePerf.setSyntheticGesture('none')
        window.__pearcePerf.setInteractionMode('VIEW')
        window.__pearcePerf.selectFirstPart()
      })
      const beforeTts = ttsRequestCount
      const askPill = page.locator('.pearce-ask-pill')
      await askPill.waitFor({ state: 'visible' })
      await askPill.click()
      const deadline = Date.now() + 5000
      while (ttsRequestCount === beforeTts && Date.now() < deadline) {
        await page.waitForTimeout(50)
      }
      assert.ok(ttsRequestCount > beforeTts, 'Expected /api/tts request to fire during TTS scenario')
      rows.push({ scenario: 'while TTS audio plays', snapshot: await measureWindow(400, 3500) })
    }

    if (needsTracking) {
      await page.evaluate(() => window.__pearcePerf.stopTracking())
    }
    allResults[model.id] = { label: model.label, delegate, rows }
  }

  assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join('; ')}`)

  console.log('\n=== Pearce Phase 0 Mac Baseline Environment ===')
  console.log(
    JSON.stringify(
      {
        headless: launched.headless,
        renderer: launched.gpu.renderer,
        vendor: launched.gpu.vendor,
        viewport: '1280x800 @ 2x DPR',
        ttsRequestsVerified: ttsRequestCount,
      },
      null,
      2
    )
  )

  for (const model of modelConfigs) {
    printMarkdownTable(allResults[model.id].label, allResults[model.id].rows)
  }

  console.log('\n=== GLB Geometry & AssemblyExploder Breakdown ===')
  console.log(
    JSON.stringify(
      {
        glbStats: modelConfigs.map((m) => inspectGlbStats(m.file)),
        exploderParts: partSummariesByModel,
      },
      null,
      2
    )
  )
} finally {
  if (browser) await browser.close()
  serverProc.kill('SIGTERM')
}
