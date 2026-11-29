import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'

// Main's Home shell now owns notebook entry; remain compatible with the earlier direct editor shell.
async function enterNotebookFromHome() {
  await page.locator('.tl-container, button[aria-label="Open My science notebook"]').first().waitFor({ state: 'visible' })
  const note = page.getByRole('button', { name: 'Open My science notebook', exact: true })
  if (await note.isVisible()) await note.click()
}

const base = process.env.BASE_URL || 'http://localhost:5188'
const output = process.env.ARTIFACT_DIR || 'artifacts/guided-lessons/routes'
const ids = (process.env.LESSON_IDS || 'pendulum,dijkstra,gears,piston,engine').split(',')
const restartCurrent = process.env.RESTART_CURRENT === '1'
if (restartCurrent) { assert.equal(ids.length, 1, 'Restart check selects exactly one lesson'); ids.push(ids[0]) }
mkdirSync(output, { recursive: true })
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', args: ['--autoplay-policy=no-user-gesture-required', ...(process.env.DEBUG_PORT ? [`--remote-debugging-port=${process.env.DEBUG_PORT}`] : [])] })
const context = await browser.newContext({ viewport: ids.length === 1 && ids[0] === 'engine' ? { width: 820, height: 1180 } : { width: 1280, height: 920 }, reducedMotion: 'reduce' })
const page = await context.newPage()
const errors = [], generationRequests = [], routes = []
page.on('pageerror', error => errors.push(error.message))
page.on('requestfailed', request => console.log('Failed request:', request.url(), request.failure()?.errorText))
page.on('console', message => { if (message.type() === 'error') console.log('Browser:', message.text()) })
await page.addInitScript(() => {
  window.guidedSmokeMicRequests = 0
  const acquire = navigator.mediaDevices?.getUserMedia.bind(navigator.mediaDevices)
  if (acquire) navigator.mediaDevices.getUserMedia = constraints => { if (constraints.audio) window.guidedSmokeMicRequests++; return acquire(constraints) }
  const play = HTMLMediaElement.prototype.play
  HTMLMediaElement.prototype.play = function (...args) { this.playbackRate = 16; return play.apply(this, args) }
  // Missing packaged audio must use an honest caption fallback, not machine-specific cloud speech.
  try { speechSynthesis.getVoices = () => [] } catch { /* Some browsers make this readonly. */ }
})
await page.route('**/api/**', route => {
  const url = new URL(route.request().url())
  if (/gemini|live[-/]?token|generate|interpret|transcrib|speech|\/tts/i.test(url.pathname)) {
    generationRequests.push({ path: url.pathname, method: route.request().method() })
    return route.abort('blockedbyclient')
  }
  return route.continue()
})
async function findEditor() {
  await page.waitForFunction(() => {
    let fiber = document.querySelector('.tl-container')
    if (!fiber) return false
    fiber = fiber[Object.keys(fiber).find(key => key.startsWith('__reactFiber'))]
    for (; fiber; fiber = fiber.return) for (const editor of [fiber.memoizedProps?.editor, fiber.memoizedProps?.value, fiber.memoizedProps?.value?.editor]) {
      if (editor?.getCurrentPageShapes) { window.guidedSmokeEditor = editor; return true }
    }
    return false
  }, { timeout: 20000 })
}
async function snapshot(id) {
  return page.evaluate(id => {
    const editor = window.guidedSmokeEditor
    const shape = editor.getCurrentPageShapes().find(s => s.type === 'attachment' && s.meta.preparedLesson === id)
    const marks = editor.getCurrentPageShapes().filter(s => s.type === 'chalk-mark')
    const workspace = document.querySelector('[data-lesson-workspace]')
    let runtime = null
    if (workspace?.dataset.lessonWorkspace === 'physics') {
      let fiber = workspace[Object.keys(workspace).find(key => key.startsWith('__reactFiber'))]
      for (; fiber && !runtime; fiber = fiber.return) for (let hook = fiber.memoizedState; hook?.next !== undefined; hook = hook.next) {
        const candidate = Array.isArray(hook.memoizedState) ? hook.memoizedState[0] : hook.memoizedState
        if (candidate?.runtime?.snapshot) runtime = candidate.runtime
      }
    }
    const scene = shape?.props.scene ? JSON.parse(shape.props.scene) : null
    const state = runtime?.snapshot()
    return {
      state: document.querySelector('[data-lesson-state]')?.dataset.lessonState,
      error: document.querySelector('.guided-lesson-controls [role="alert"]')?.textContent || '',
      attachment: shape ? { id: shape.id, mode: shape.props.mode, scene: scene ? { family: scene.family, parameters: scene.parameters, objects: scene.objects, connections: scene.connections } : null } : null,
      runtime: state ? { time: state.time, measurements: state.measurements, parameters: runtime.scene.parameters } : null,
      workspace: workspace ? { kind: workspace.dataset.lessonWorkspace, ready: workspace.dataset.ready, explode: workspace.dataset.explodeAmount, section: workspace.dataset.sectionAmount } : null,
      graphResult: document.querySelector('[data-lesson-result]')?.textContent || '',
      graphWeight: document.querySelector('[data-lesson-control="edge-b-d"]')?.value,
      marks: marks.map(s => ({ kind: s.meta.markKind, color: s.props.color, progress: s.props.progress, paths: JSON.parse(s.props.paths).length })),
      progress: window.guidedSmokeTrace.progress,
      completedStudentSource: editor.getCurrentPageShapes().filter(s => !s.meta.ai && !['attachment', 'widget', 'chalk-mark'].includes(s.type)).map(s => JSON.stringify({ id: s.id, x: s.x, y: s.y, type: s.type, props: s.props })).sort(),
    }
  }, id)
}
try {
  console.log('Opening fresh notebook…')
  await page.goto(base, { waitUntil: 'networkidle' })
  await enterNotebookFromHome()
  const blank = page.getByRole('button', { name: 'Start with a blank page', exact: true })
  if (await blank.isVisible()) await blank.click()
  await findEditor()
  if (process.env.INJECT_FAILURES === '1') await page.evaluate(async () => {
    // Development-only fault probe: verify safe continuation and validated launch recovery.
    const { LayerDrawing } = await import('/src/notebook/layers/annotations.ts')
    const draw = LayerDrawing.prototype.drawAuthored
    let failed = false
    LayerDrawing.prototype.drawAuthored = async function(mark, ...args) {
      if (mark.kind === 'note' && !failed) { failed = true; window.guidedInjectedNoteFailure = true; return { response: { ok: false, added: 0, errors: ['Intentional recovery probe'] } } }
      return draw.call(this, mark, ...args)
    }
    const click = HTMLElement.prototype.click
    HTMLElement.prototype.click = function() {
      if (this.matches('[data-lesson-action="simulate"]')) { window.guidedInjectedLaunchFailure = true; return }
      return click.call(this)
    }
  })
  console.log('Notebook editor ready')
  const initial = await page.evaluate(() => ({ pages: window.guidedSmokeEditor.getPages().map(p => ({ name: p.name, id: p.meta.guidedLesson?.id })), first: window.guidedSmokeEditor.getPage(window.guidedSmokeEditor.getCurrentPageId())?.meta.guidedLesson?.id, wrappedRows: window.guidedSmokeEditor.getPages().flatMap(page => [...window.guidedSmokeEditor.getPageShapeIds(page.id)].map(id => window.guidedSmokeEditor.getShape(id)).filter(shape => shape.type === 'text' && window.guidedSmokeEditor.getShapePageBounds(shape).h > window.guidedSmokeEditor.getCurrentTheme().fontSize * ({s:1.125,m:1.5,l:2.25,xl:2.75}[shape.props.size]) * window.guidedSmokeEditor.getCurrentTheme().lineHeight * shape.props.scale * 1.2 * Math.max(1, shape.props.richText.content.length))).map(shape => ({id:shape.id,text:shape.props.richText,width:shape.props.w,height:window.guidedSmokeEditor.getShapePageBounds(shape).h,scale:shape.props.scale})) }))
  assert.deepEqual(initial.pages.map(p => p.id), ['pendulum', 'dijkstra', 'gears', 'piston', 'engine'])
  assert.equal(initial.first, 'pendulum')
  assert.deepEqual(initial.wrappedRows, [], 'Prepared source text must keep its authored rows readable')
  for (let iteration = 0; iteration < ids.length; iteration++) {
    const id = ids[iteration], restarting = restartCurrent && iteration === 1, artifactName = `${id}${restarting ? '-restart' : ''}`
    const started = Date.now()
    console.log(`${id}: selecting page`)
    // Engine-only runs start in portrait. Multi-route runs retain one viewport to
    // avoid resizing a just-disposed software WebGL compositor between fixtures.
    const targetIndex = await page.evaluate(id => window.guidedSmokeEditor.getPages().findIndex(p => p.meta.guidedLesson?.id === id), id)
    assert(targetIndex >= 0, `Missing prepared page ${id}`)
    let currentIndex = await page.evaluate(() => window.guidedSmokeEditor.getPages().findIndex(p => p.id === window.guidedSmokeEditor.getCurrentPageId()))
    while (currentIndex !== targetIndex) {
      await page.getByRole('button', { name: currentIndex < targetIndex ? 'Next page' : 'Previous page', exact: true }).click()
      currentIndex = await page.evaluate(() => window.guidedSmokeEditor.getPages().findIndex(p => p.id === window.guidedSmokeEditor.getCurrentPageId()))
    }
    await page.evaluate(id => {
      const editor = window.guidedSmokeEditor
      window.guidedSmokeTrace = { progress: [] }
      window.guidedSmokeUnsubscribe?.()
      window.guidedSmokeUnsubscribe = editor.store.listen(({ changes }) => {
        for (const [before, after] of Object.values(changes.updated)) if (after.typeName === 'shape' && after.type === 'chalk-mark' && before.props.progress !== after.props.progress) window.guidedSmokeTrace.progress.push(after.props.progress)
      }, { scope: 'document' })
    }, id)
    const startButton = restarting ? page.getByRole('button', { name: 'Restart', exact: true }) : page.locator('[data-lesson-action="start"]')
    await startButton.waitFor({ state: 'visible' })
    if (id === 'gears' && !restarting) {
      await page.locator('#ask-chalk-trigger').click()
      await page.getByRole('button', { name: 'Blue conversation', exact: true }).click()
      await page.locator('#ask-chalk-trigger').click()
    }
    const source = await page.evaluate(() => window.guidedSmokeEditor.getCurrentPageShapes().filter(s => !s.meta.ai && !['attachment', 'widget', 'chalk-mark'].includes(s.type)).map(s => JSON.stringify({ id: s.id, x: s.x, y: s.y, type: s.type, props: s.props })).sort())
    console.log(`${id}: starting guided lesson`)
    await startButton.click()
    await page.waitForFunction(() => ['playing', 'error'].includes(document.querySelector('[data-lesson-state]')?.dataset.lessonState), { timeout: 10000 })
    console.log(`${id}: playing`)
    const narrationModes = new Set()
    let nextClicks = 0, notebookCaptured = false, previousPhase = ''
    while (Date.now() - started < 180000) {
      const state = await page.locator('[data-lesson-state]').getAttribute('data-lesson-state')
      const phase = await page.locator('.guided-lesson-label').textContent().catch(() => '')
      if (phase !== previousPhase) { console.log(`${id}: ${phase}`); previousPhase = phase }
      const captionMode = await page.locator('.guided-narration-mode').textContent().catch(() => '')
      if (captionMode) narrationModes.add(captionMode)
      if (state === 'error') throw new Error(`${id}: ${await page.locator('.guided-lesson-controls [role="alert"]').innerText()}`)
      if (state === 'complete') break
      if (!notebookCaptured && !await page.locator('[data-lesson-workspace]').count() && await page.locator('[data-chalk-mark]').count() >= 2) {
        await page.screenshot({ path: `${output}/${artifactName}-notes.png`, timeout: 15000 })
        notebookCaptured = true
      }
      const next = page.locator('[data-lesson-action="continue"]')
      if (await next.isVisible()) { await next.click(); nextClicks++ }
      else await page.waitForTimeout(80)
    }
    const actual = await snapshot(id)
    assert.equal(actual.state, 'complete', `${id} did not complete: ${actual.error}`)
    assert(actual.attachment && actual.workspace?.ready === 'true', `${id} model never became ready`)
    assert(actual.marks.length > 2 && actual.marks.every(mark => mark.progress === 1 && mark.paths > 0), `${id} incomplete marks`)
    if (!restarting) assert(actual.progress.some(value => value > 0 && value < 1), `${id} marks did not progressively reveal`)
    if (restarting) { assert.equal(actual.marks.length, routes[0].marks.length, 'Restart duplicated persistent marks'); assert.equal(actual.attachment.id, routes[0].attachment.id, 'Restart duplicated the model attachment') }
    assert(actual.marks.every(mark => mark.color === (id === 'gears' ? '#436a9d' : '#c87838')), `${id} ignored the selected tutoring colour`)
    assert.deepEqual(actual.completedStudentSource, source, `${id} changed student ink`)
    if (id === 'pendulum') {
      assert.equal(actual.runtime?.parameters.find(p => p.id === 'length-rod-1')?.value, 4)
      assert.equal(actual.attachment.scene.parameters.find(p => p.id === 'length-rod-1')?.value, 4)
    } else if (id === 'gears') {
      assert.equal(actual.runtime?.parameters.find(p => p.id === 'input-rpm')?.value, 120)
      assert.equal(actual.runtime?.parameters.find(p => p.id === 'driven-teeth')?.value, 60)
      assert.equal(actual.runtime?.measurements['output-speed'], -40)
      assert.equal(await page.getByText('Output speed follows tooth ratio', {exact:true}).count(), 1)
    } else if (id === 'dijkstra') {
      assert.equal(Number(actual.graphWeight), 20)
      assert.match(actual.graphResult, /total cost 12/)
      assert.match(actual.graphResult, /A → C → E/)
    } else if (id === 'piston') assert(Math.abs(Number(actual.workspace.explode) - .75) < .025)
    else assert(Math.abs(Number(actual.workspace.section) - .42) < .01)
    await page.screenshot({ path: `${output}/${artifactName}-workspace.png`, timeout: 20000 })
    routes.push({ id, restarting, elapsedMs: Date.now() - started, narrationModes: [...narrationModes], captionAdvances: nextClicks, ...actual, completedStudentSource: undefined, progress: { updates: actual.progress.length, intermediate: actual.progress.filter(p => p > 0 && p < 1).length } })
    writeFileSync(`${output}/result.json`, JSON.stringify({ initial, routes, generationRequests, errors }, null, 2))
    console.log(`${id}: complete (${Math.round((Date.now() - started) / 1000)}s)`)
    if (restartCurrent && iteration === 0) continue // Restart must work while the actual workspace is still open.
    await page.getByRole('button', { name: 'Dismiss', exact: true }).click()
    await page.waitForFunction(() => document.querySelector('[data-lesson-state]')?.dataset.lessonState === 'ready')
    await page.locator('button[aria-label="Close 3D panel"],button[aria-label="Close viewer"],button[aria-label="Close graph workshop"]').first().click()
    await page.locator('[data-lesson-workspace]').waitFor({ state: 'detached', timeout: 10000 })
  }
  if (process.env.INJECT_FAILURES === '1') assert(await page.evaluate(() => window.guidedInjectedNoteFailure && window.guidedInjectedLaunchFailure), 'Both deliberate faults must be exercised')
  assert.equal(await page.evaluate(() => window.guidedSmokeMicRequests), 0, 'Prepared lessons must never open a microphone')
  assert.deepEqual(generationRequests, [], 'Prepared route attempted cloud generation')
  assert.deepEqual(errors, [], 'Uncaught browser errors')
  writeFileSync(`${output}/result.json`, JSON.stringify({ routes, generationRequests, errors, passed: true }, null, 2))
  console.log(`${ids.length} prepared routes passed without Gemini generation requests.`)
} catch (error) {
  const detail = { message: error.message, routes, generationRequests, errors, guided: await page.locator('.guided-lesson-controls').innerText().catch(() => ''), url: page.url() }
  writeFileSync(`${output}/failure.json`, JSON.stringify(detail, null, 2))
  await page.screenshot({ path: `${output}/failure.png`, timeout: 15000 }).catch(() => {})
  throw error
} finally { await context.close(); await browser.close() }
