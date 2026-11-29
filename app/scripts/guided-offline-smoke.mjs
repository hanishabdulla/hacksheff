import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'

// Main's Home shell now owns notebook entry; remain compatible with the earlier direct editor shell.
async function enterNotebookFromHome() {
  await page.locator('.tl-container, button[aria-label="Open My science notebook"]').first().waitFor({ state: 'visible' })
  const note = page.getByRole('button', { name: 'Open My science notebook', exact: true })
  if (await note.isVisible()) await note.click()
}

const base = process.env.BASE_URL || 'http://localhost:4188'
const output = process.env.ARTIFACT_DIR || 'artifacts/guided-lessons/offline'
mkdirSync(output, { recursive: true })
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', args: ['--autoplay-policy=no-user-gesture-required'] })
const context = await browser.newContext({ viewport: { width: 834, height: 1194 }, reducedMotion: 'reduce', hasTouch: true, deviceScaleFactor: 1 })
const page = await context.newPage()
page.setDefaultTimeout(20000)
let disconnected = false
const errors = [], apiRequests = [], externalRequests = [], requestFailures = []
page.on('pageerror', error => errors.push(error.message))
context.on('request', request => {
  if (!disconnected) return
  const url = new URL(request.url())
  if (url.pathname.startsWith('/api/')) apiRequests.push({ path: url.pathname, method: request.method() })
  if (!['blob:', 'data:'].includes(url.protocol) && url.origin !== new URL(base).origin) externalRequests.push(request.url())
})
context.on('requestfailed', request => { if (disconnected) requestFailures.push({ url: request.url(), error: request.failure()?.errorText }) })
await page.addInitScript(() => {
  window.pwaTrace = { plays: [], clicks: [], inputs: [], progress: [], events: [], aborts: [], securityViolations: [], micRequests: 0, websocketRequests: 0 }
  const abort = AbortController.prototype.abort
  AbortController.prototype.abort = function (reason) { window.pwaTrace.aborts.push({ at: performance.now(), reason: reason?.message || String(reason), stack: new Error().stack?.split('\n').slice(1,5) }); return abort.call(this, reason) }
  document.addEventListener('visibilitychange', () => window.pwaTrace.events.push({ at: performance.now(), visibility: document.visibilityState }))
  window.addEventListener('pointerdown', event => { if (event.isTrusted) window.pwaTrace.events.push({ at: performance.now(), pointer: event.target?.outerHTML?.slice(0,200) }) }, true)
  document.addEventListener('securitypolicyviolation', event => window.pwaTrace.securityViolations.push({ directive: event.effectiveDirective, blocked: event.blockedURI }))
  const play = HTMLMediaElement.prototype.play
  const recordedClips = new WeakSet()
  HTMLMediaElement.prototype.play = function (...args) {
    this.playbackRate = 16
    if (recordedClips.has(this)) return play.apply(this, args)
    recordedClips.add(this)
    const record = { source: this.currentSrc || this.src, duration: 0, maxTime: 0, ended: false }
    window.pwaTrace.plays.push(record)
    this.addEventListener('loadedmetadata', () => { record.duration = this.duration })
    this.addEventListener('error', () => { record.mediaError = { code: this.error?.code, message: this.error?.message } })
    this.addEventListener('timeupdate', () => { record.maxTime = Math.max(record.maxTime, this.currentTime) })
    this.addEventListener('ended', () => { record.ended = true; record.maxTime = Math.max(record.maxTime, record.duration) })
    return play.apply(this, args).catch(error => { record.playError = { name: error.name, message: error.message }; throw error })
  }
  // No audio/provider fixture: actual packaged PCM WAVs must play. Missing audio fails below.
  try { speechSynthesis.getVoices = () => [] } catch {}
  const acquire = navigator.mediaDevices?.getUserMedia.bind(navigator.mediaDevices)
  if (acquire) navigator.mediaDevices.getUserMedia = constraints => { window.pwaTrace.micRequests++; return acquire(constraints) }
  const Socket = window.WebSocket
  window.WebSocket = class extends Socket { constructor(...args) { window.pwaTrace.websocketRequests++; super(...args) } }
  const click = HTMLElement.prototype.click
  HTMLElement.prototype.click = function (...args) {
    if (this.matches('[data-lesson-action],[data-lesson-attachment],[data-pearce-mode]')) window.pwaTrace.clicks.push({ action: this.dataset.lessonAction, attachment: this.dataset.lessonAttachment, mode: this.dataset.pearceMode })
    return click.apply(this, args)
  }
  document.addEventListener('input', event => { if (event.target instanceof HTMLInputElement && event.target.dataset.lessonControl) window.pwaTrace.inputs.push({ control: event.target.dataset.lessonControl, value: event.target.value }) }, true)
})
async function editorReady() {
  await page.waitForFunction(() => {
    let fiber = document.querySelector('.tl-container')
    if (!fiber) return false
    fiber = fiber[Object.keys(fiber).find(key => key.startsWith('__reactFiber'))]
    for (; fiber; fiber = fiber.return) for (const editor of [fiber.memoizedProps?.editor, fiber.memoizedProps?.value, fiber.memoizedProps?.value?.editor]) {
      if (editor?.getCurrentPageShapes) { window.pwaEditor = editor; return true }
    }
    return false
  }, null, { timeout: 30000 })
}
let cacheSummary
try {
  await page.goto(base, { waitUntil: 'networkidle' })
  await enterNotebookFromHome()
  const blank = page.getByRole('button', { name: 'Start with a blank page', exact: true })
  if (await blank.isVisible()) await blank.click()
  await editorReady()
  const initial = await page.evaluate(() => ({ pages: window.pwaEditor.getPages().map(p => p.meta.guidedLesson?.id), first: window.pwaEditor.getPage(window.pwaEditor.getCurrentPageId())?.meta.guidedLesson?.id }))
  assert.deepEqual(initial.pages, ['pendulum', 'dijkstra', 'gears', 'piston', 'engine'])
  assert.equal(initial.first, 'pendulum')
  await page.getByRole('button', { name: 'Show pages', exact: true }).click()
  await page.getByRole('button', { name: /^Page 5:/ }).click()
  const close = page.getByRole('button', { name: 'Close pages', exact: true })
  if (await close.isVisible()) await close.click()
  await page.waitForFunction(() => window.pwaEditor.getPage(window.pwaEditor.getCurrentPageId())?.meta.guidedLesson?.id === 'engine')
  await page.waitForFunction(async () => {
    const registration = await navigator.serviceWorker.ready
    if (!registration.active || !navigator.serviceWorker.controller) return false
    const manifest = await caches.match('/lessons/audio/manifest.json')
    if (!manifest) return false
    const data = await manifest.json(), clips = Object.values(data.clips || {})
    if (clips.length !== 28) return false
    const required = [...clips.map(clip => clip.url), '/models/2CylinderEngine.glb', '/models/2cylinder-engine.parts.json', '/models/2cylinder-engine.tour.json', '/cursors/chalk-cursor.png']
    const hits = await Promise.all(required.map(url => caches.match(url)))
    return hits.every(Boolean)
  }, null, { timeout: 60000 })
  cacheSummary = await page.evaluate(async () => {
    const manifest = await (await caches.match('/lessons/audio/manifest.json')).json()
    const built = await (await fetch('/asset-manifest.json')).json()
    const chunks = built.files.filter(url => url.startsWith('/assets/'))
    const missingChunks = (await Promise.all(chunks.map(async url => await caches.match(url) ? null : url))).filter(Boolean)
    const engineManifest = await (await caches.match('/models/2cylinder-engine.parts.json')).json()
    return { enginePartCount: engineManifest.parts.length, serviceWorker: navigator.serviceWorker.controller.scriptURL, audioClips: Object.keys(manifest.clips).length, chunks: chunks.length, missingChunks, cacheNames: await caches.keys() }
  })
  assert.deepEqual(cacheSummary.missingChunks, [])
  await page.getByRole('button', { name: 'Enable Off-Grid mode', exact: true }).click()
  await page.waitForFunction(() => localStorage.getItem('chalk-off-grid-v1') === '1')
  disconnected = true
  await context.setOffline(true)
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 })
  await enterNotebookFromHome()
  await editorReady()
  const restored = await page.evaluate(() => ({ online: navigator.onLine, offGrid: localStorage.getItem('chalk-off-grid-v1') === '1', lesson: window.pwaEditor.getPage(window.pwaEditor.getCurrentPageId())?.meta.guidedLesson?.id, pages: window.pwaEditor.getPages().map(p => p.meta.guidedLesson?.id) }))
  assert.equal(restored.online, false); assert.equal(restored.offGrid, true)
  assert.deepEqual(restored.pages, initial.pages)
  await page.evaluate(() => {
    const editor = window.pwaEditor, setPage = editor.setCurrentPage.bind(editor)
    editor.setCurrentPage = id => {
      const scroll = document.querySelector('.notebook-scroll'), zoom = editor.getZoomLevel(), pitch = 1320 * zoom + 32
      window.pwaTrace.events.push({ at: performance.now(), setPage: id, previous: editor.getCurrentPageId(), previousIndex: editor.getPages().findIndex(p => p.id === editor.getCurrentPageId()), scroll: scroll ? { width: scroll.clientWidth, height: scroll.clientHeight, top: scroll.scrollTop, scrollHeight: scroll.scrollHeight, zoom, pitch, centrePageIndex: Math.floor((scroll.scrollTop + scroll.clientHeight / 2 - 24) / pitch) } : null, stack: new Error().stack?.split('\n').slice(1,5) })
      return setPage(id)
    }
  })
  if (restored.lesson !== 'engine') {
    await page.getByRole('button', { name: 'Show pages', exact: true }).click()
    await page.getByRole('button', { name: /^Page 5:/ }).click()
    const closePages = page.getByRole('button', { name: 'Close pages', exact: true })
    if (await closePages.isVisible()) await closePages.click()
  }
  await page.waitForFunction(() => window.pwaEditor.getPage(window.pwaEditor.getCurrentPageId())?.meta.guidedLesson?.id === 'engine')
  const source = await page.evaluate(() => {
    const editor = window.pwaEditor
    editor.store.listen(({ changes }) => { const changed=[...Object.values(changes.added),...Object.values(changes.removed),...Object.values(changes.updated).flat()].filter(s=>s.typeName==='shape'&&!s.meta.ai&&!['attachment','widget','chalk-mark'].includes(s.type)); if(changed.length)window.pwaTrace.events.push({at:performance.now(),studentChanges:changed.map(s=>({id:s.id,type:s.type,props:s.props})),page:editor.getCurrentPageId()}); for (const [before, after] of Object.values(changes.updated)) if (after.typeName === 'shape' && after.type === 'chalk-mark' && before.props.progress !== after.props.progress) window.pwaTrace.progress.push(after.props.progress) }, { scope: 'document' })
    return editor.getCurrentPageShapes().filter(s => !s.meta.ai && !['attachment', 'widget', 'chalk-mark'].includes(s.type)).map(s => JSON.stringify({ id: s.id, type: s.type, x: s.x, y: s.y, props: s.props })).sort()
  })
  await page.locator('[data-lesson-action="start"]').click()
  const started = Date.now(), modes = new Set()
  let notebookCaptured = false
  while (Date.now() - started < 120000) {
    const state = await page.locator('[data-lesson-state]').getAttribute('data-lesson-state')
    const mode = await page.locator('.guided-narration-mode').textContent().catch(() => '')
    if (mode) modes.add(mode)
    if (state === 'ready' && await page.evaluate(() => window.pwaTrace.plays.length > 0)) throw new Error('Prepared lesson was interrupted before completing.')
    if (state === 'error') throw new Error(await page.locator('.guided-lesson-controls [role="alert"]').innerText())
    if (await page.locator('[data-lesson-action="continue"]').isVisible()) throw new Error('Packaged audio was unavailable: caption fallback requested.')
    if (!notebookCaptured && await page.locator('[data-chalk-mark]').count() >= 2 && !await page.locator('[data-lesson-workspace]').count()) {
      await page.screenshot({ path: `${output}/engine-notes-portrait.png`, timeout: 15000 }); notebookCaptured = true
    }
    if (state === 'complete') break
    await page.waitForTimeout(80)
  }
  const result = await page.evaluate(() => {
    const editor = window.pwaEditor, workspace = document.querySelector('[data-lesson-workspace="cad"]')
    let viewer = null, fiber = workspace?.[Object.keys(workspace).find(key => key.startsWith('__reactFiber'))]
    for (; fiber && !viewer; fiber = fiber.return) for (let hook = fiber.memoizedState; hook?.next !== undefined; hook = hook.next) {
      const value = hook.memoizedState?.current
      if (value?.getSectionNormalized && value?.createCopilotSceneAdapter) { viewer = value; break }
    }
    const marks = editor.getCurrentPageShapes().filter(s => s.type === 'chalk-mark')
    return {
      state: document.querySelector('[data-lesson-state]')?.dataset.lessonState,
      workspace: workspace ? { ready: workspace.dataset.ready, title: workspace.dataset.modelTitle, section: workspace.dataset.sectionAmount } : null,
      viewer: viewer ? { section: viewer.getSectionNormalized(), mode: viewer.currentInteractionMode, background: viewer.scene.background.getHexString(), parts: viewer.createCopilotSceneAdapter(() => ({ modelId: 'engine', modelTitle: 'Two-cylinder engine' })).getState().partCount } : null,
      marks: marks.map(s => ({ kind: s.meta.markKind, color: s.props.color, paths: JSON.parse(s.props.paths).length, progress: s.props.progress })),
      attachment: editor.getCurrentPageShapes().filter(s => s.type === 'attachment' && s.meta.preparedLesson === 'engine').length,
      student: editor.getCurrentPageShapes().filter(s => !s.meta.ai && !['attachment', 'widget', 'chalk-mark'].includes(s.type)).map(s => JSON.stringify({ id: s.id, type: s.type, x: s.x, y: s.y, props: s.props })).sort(),
      trace: window.pwaTrace,
    }
  })
  assert.equal(result.state, 'complete')
  assert.equal(result.workspace?.ready, 'true'); assert(Math.abs(Number(result.workspace.section) - .42) < .01)
  assert(result.viewer, 'Actual CAD viewer reference not found'); assert(Math.abs(result.viewer.section - .42) < .015); assert.equal(result.viewer.mode, 'SECTION'); assert.equal(result.viewer.background, '101010'); assert.equal(result.viewer.parts, cacheSummary.enginePartCount)
  assert.equal(result.attachment, 1)
  assert(result.marks.length >= 5 && result.marks.every(mark => mark.progress === 1 && mark.paths > 0 && mark.color === '#c87838'))
  assert(result.trace.progress.some(p => p > 0 && p < 1))
  assert(result.trace.clicks.some(c => c.action === 'explore')); assert(result.trace.clicks.some(c => c.action === '3d')); assert(result.trace.clicks.some(c => c.attachment)); assert(result.trace.clicks.some(c => c.mode === 'section'))
  assert(result.trace.inputs.some(input => input.control === 'cad-section' && Math.abs(Number(input.value) - .42) < .01))
  assert.equal(result.trace.plays.length, 5); assert(result.trace.plays.every(p => p.source.startsWith('blob:') && p.duration > 10 && p.maxTime > 0 && p.ended))
  assert(modes.has('Saved Gemini narration')); assert(!modes.has('Local device speech')); assert.equal(result.trace.micRequests, 0); assert.equal(result.trace.websocketRequests, 0)
  assert.deepEqual(result.student, source); assert.deepEqual(result.trace.securityViolations, []); assert.deepEqual(apiRequests, []); assert.deepEqual(externalRequests, []); assert.deepEqual(errors, [])
  await page.screenshot({ path: `${output}/engine-workspace-portrait.png`, timeout: 20000 })
  await page.setViewportSize({ width: 1024, height: 768 })
  await page.screenshot({ path: `${output}/engine-workspace-landscape.png`, timeout: 20000 })
  await page.getByRole('button', { name: 'Dismiss', exact: true }).click()
  await page.locator('button[aria-label="Close 3D panel"],button[aria-label="Close viewer"]').first().click()
  await page.locator('[data-lesson-workspace]').waitFor({ state: 'detached' })
  const wheelBefore = await page.evaluate(() => ({ index: window.pwaEditor.getPages().findIndex(p => p.id === window.pwaEditor.getCurrentPageId()), zoom: window.pwaEditor.getZoomLevel() }))
  const paper = await page.locator('.notebook-scroll').boundingBox()
  await page.mouse.move(paper.x + paper.width * .6, paper.y + paper.height * .45)
  await page.mouse.wheel(0, -Math.min(1100, 1320 * wheelBefore.zoom + 32))
  await page.waitForFunction(index => window.pwaEditor.getPages().findIndex(p => p.id === window.pwaEditor.getCurrentPageId()) !== index, wheelBefore.index, { timeout: 10000 })
  const wheelAfter = await page.evaluate(() => ({ index: window.pwaEditor.getPages().findIndex(p => p.id === window.pwaEditor.getCurrentPageId()), lesson: window.pwaEditor.getPage(window.pwaEditor.getCurrentPageId())?.meta.guidedLesson?.id }))
  assert.equal(wheelBefore.index, 4); assert.equal(wheelAfter.index, 3)
  assert.deepEqual(errors, []); assert.deepEqual(apiRequests, []); assert.deepEqual(externalRequests, [])
  const wheelNavigation = { before: wheelBefore, after: wheelAfter, physicalWheel: true }
  const summary = { passed: true, elapsedMs: Date.now() - started, initial, cacheSummary, restored, modes: [...modes], wheelNavigation, result: { ...result, student: undefined, trace: { ...result.trace, progress: { updates: result.trace.progress.length, intermediate: result.trace.progress.filter(p => p > 0 && p < 1).length } } }, apiRequests, externalRequests, requestFailures, errors }
  writeFileSync(`${output}/result.json`, JSON.stringify(summary, null, 2))
  console.log(JSON.stringify({ passed: true, audioClipsCached: cacheSummary.audioClips, lazyChunksCached: cacheSummary.chunks, offlineReload: restored, state: result.state, actualViewer: result.viewer, wheelNavigation, nativeAudioClipsPlayed: result.trace.plays.length, apiRequests: apiRequests.length, externalRequests: externalRequests.length, errors: errors.length }, null, 2))
} catch (error) {
  const detail = { message: error.message, cacheSummary, apiRequests, externalRequests, requestFailures, errors, guided: await page.locator('.guided-lesson-controls').innerText().catch(() => ''), trace: await page.evaluate(() => window.pwaTrace).catch(() => null), cachedAudio: await page.evaluate(async () => {const r=await caches.match('/lessons/audio/engine-structure.wav');if(!r)return null;const b=await r.blob(),a=new Uint8Array(await b.arrayBuffer());return{headers:[...r.headers],type:b.type,length:a.length,first44:[...a.slice(0,44)]}}).catch(()=>null) }
  writeFileSync(`${output}/failure.json`, JSON.stringify(detail, null, 2))
  await page.screenshot({ path: `${output}/failure.png`, timeout: 15000 }).catch(() => {})
  console.error(JSON.stringify(detail, null, 2)); process.exitCode = 1
} finally { await browser.close() }
