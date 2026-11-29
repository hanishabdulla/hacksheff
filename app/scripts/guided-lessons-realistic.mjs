import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

const base = process.env.BASE_URL || 'http://localhost:5188'
const output = resolve(process.env.ARTIFACT_DIR || 'artifacts/guided-lessons/realistic')
const ids = (process.env.LESSON_IDS || 'pendulum,dijkstra,gears,piston,engine').split(',').map(id => id.trim()).filter(Boolean)
const parallel = process.env.PARALLEL === '1'
const routeLimit = 12 * 60 * 1000
assert(ids.length && ids.every(id => ['pendulum', 'dijkstra', 'gears', 'piston', 'engine'].includes(id)), 'Select supported LESSON_IDS')
mkdirSync(output, { recursive: true })

async function findEditor(page) {
  await page.waitForFunction(() => {
    let fiber = document.querySelector('.tl-container')
    if (!fiber) return false
    fiber = fiber[Object.keys(fiber).find(key => key.startsWith('__reactFiber'))]
    for (; fiber; fiber = fiber.return) for (const editor of [fiber.memoizedProps?.editor, fiber.memoizedProps?.value, fiber.memoizedProps?.value?.editor]) {
      if (editor?.getCurrentPageShapes) { window.realLessonEditor = editor; return true }
    }
    return false
  }, null, { timeout: 25000 })
}
async function inspect(page, id) {
  return page.evaluate(id => {
    const editor = window.realLessonEditor
    const attachment = editor?.getCurrentPageShapes().find(shape => shape.type === 'attachment' && shape.meta.preparedLesson === id)
    const marks = editor?.getCurrentPageShapes().filter(shape => shape.type === 'chalk-mark') || []
    const workspace = document.querySelector('[data-lesson-workspace]')
    let runtime = null
    if (workspace?.dataset.lessonWorkspace === 'physics') {
      let fiber = workspace[Object.keys(workspace).find(key => key.startsWith('__reactFiber'))]
      for (; fiber && !runtime; fiber = fiber.return) for (let hook = fiber.memoizedState; hook?.next !== undefined; hook = hook.next) {
        const candidate = Array.isArray(hook.memoizedState) ? hook.memoizedState[0] : hook.memoizedState
        if (candidate?.runtime?.snapshot) runtime = candidate.runtime
      }
    }
    const scene = attachment?.props.scene ? JSON.parse(attachment.props.scene) : null
    const snapshot = runtime?.snapshot()
    const controls = document.querySelector('[data-lesson-state]')
    return {
      state: controls?.dataset.lessonState, revision: Number(controls?.dataset.lessonRevision), actions: Number(controls?.dataset.lessonActions), recoveries: Number(controls?.dataset.lessonRecoveries),
      phase: document.querySelector('.guided-lesson-label')?.textContent || '', mode: document.querySelector('.guided-narration-mode')?.textContent || '',
      error: document.querySelector('.guided-lesson-controls [role="alert"]')?.textContent || '',
      warning: document.querySelector('.guided-recovery')?.textContent || '',
      workspace: workspace ? { kind: workspace.dataset.lessonWorkspace, ready: workspace.dataset.ready, explode: workspace.dataset.explodeAmount, section: workspace.dataset.sectionAmount } : null,
      attachment: attachment ? { id: attachment.id, mode: attachment.props.mode, scene: scene ? { family: scene.family, parameters: scene.parameters } : null } : null,
      runtime: snapshot ? { time: snapshot.time, measurements: snapshot.measurements, parameters: runtime.scene.parameters } : null,
      graphResult: document.querySelector('[data-lesson-result]')?.textContent || '', graphWeight: document.querySelector('[data-lesson-control="edge-b-d"]')?.value,
      marks: marks.map(shape => ({ id: shape.id, kind: shape.meta.markKind, text: shape.meta.text, color: shape.props.color, progress: shape.props.progress, paths: JSON.parse(shape.props.paths).length })),
      studentSource: editor?.getCurrentPageShapes().filter(shape => !shape.meta.ai && !['attachment', 'widget', 'chalk-mark'].includes(shape.type)).map(shape => JSON.stringify(shape)).sort() || [],
      microphoneRequests: window.realLessonTrace.micRequests,
      media: window.realLessonTrace.media,
      progressUpdates: window.realLessonTrace.progress.length,
      intermediateProgressUpdates: window.realLessonTrace.progress.filter(p => p > 0 && p < 1).length,
      cursorMoves: window.realLessonTrace.cursorMoves, penMoves: window.realLessonTrace.penMoves,
    }
  }, id)
}
async function runRoute(id) {
  const directory = resolve(output, id); mkdirSync(directory, { recursive: true })
  const viewport = id === 'engine' ? { width: 820, height: 1180 } : { width: 1280, height: 960 }
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', args: ['--autoplay-policy=no-user-gesture-required', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] })
  const context = await browser.newContext({ viewport, reducedMotion: 'no-preference', ...(process.env.RECORD_VIDEO === '1' ? { recordVideo: { dir: directory, size: viewport } } : {}) })
  const page = await context.newPage(); page.setDefaultTimeout(25000)
  const errors = [], generationRequests = [], modes = new Set(), phases = []
  let started = 0, previousPhase = '', lastHeartbeat = 0, lastSnapshot = null
  let notesCaptured = false, finalNotesCaptured = false, pauseProof = null, viewingProof = false
  page.on('pageerror', error => errors.push(error.message))
  await context.addInitScript(() => {
    window.realLessonTrace = { micRequests: 0, media: [], progress: [], cursorMoves: 0, penMoves: 0 }
    window.realLessonAudio = []
    const acquire = navigator.mediaDevices?.getUserMedia.bind(navigator.mediaDevices)
    if (acquire) navigator.mediaDevices.getUserMedia = constraints => { if (constraints.audio) window.realLessonTrace.micRequests++; return acquire(constraints) }
    const play = HTMLMediaElement.prototype.play
    const records = new WeakMap()
    HTMLMediaElement.prototype.play = function (...args) {
      if (this instanceof HTMLAudioElement) {
        let record = records.get(this)
        if (!record) {
          record = { index: window.realLessonTrace.media.length, source: this.currentSrc || this.src, startMs: performance.now(), duration: 0, maximumTime: 0, timeupdates: 0, rates: [this.playbackRate], plays: 0, pauses: 0, ended: false, errors: [], phase: document.querySelector('.guided-lesson-label')?.textContent || '' }
          records.set(this, record); window.realLessonTrace.media.push(record); window.realLessonAudio.push(this)
          this.addEventListener('loadedmetadata', () => { if (Number.isFinite(this.duration)) record.duration = this.duration })
          this.addEventListener('timeupdate', () => { record.timeupdates++; record.maximumTime = Math.max(record.maximumTime, this.currentTime) })
          this.addEventListener('ratechange', () => record.rates.push(this.playbackRate))
          this.addEventListener('pause', () => record.pauses++)
          this.addEventListener('error', () => record.errors.push(this.error?.message || 'Media decode/playback error'))
          this.addEventListener('ended', () => { record.ended = true; record.endMs = performance.now(); if (Number.isFinite(this.duration)) record.duration = this.duration; record.maximumTime = Math.max(record.maximumTime, this.currentTime) })
        }
        record.plays++
      }
      // Observe native playback. Never modify playbackRate, time, animation speed or motion preference.
      return play.apply(this, args)
    }
  })
  await page.route('**/api/**', route => {
    const { pathname } = new URL(route.request().url())
    if (pathname === '/api/session') return route.fulfill({ json: { authenticated: true, configured: true, requiresCode: false, csrfToken: 'prepared-realistic-fixture', gemini: true, live: true } })
    if (pathname === '/api/live-token' && route.request().method() === 'GET') return route.fulfill({ json: { configured: true } })
    if (/gemini|live[-/]?token|generat|interpret|transcrib|speech|\/tts/i.test(pathname)) { generationRequests.push({ pathname, method: route.request().method() }); return route.abort('blockedbyclient') }
    return route.continue()
  })
  await page.route('**/generativelanguage.googleapis.com/**', route => { generationRequests.push({ pathname: 'direct-provider', method: route.request().method() }); return route.abort('blockedbyclient') })
  await page.routeWebSocket(/wss:\/\/generativelanguage\.googleapis\.com\//, socket => { generationRequests.push({ pathname: 'provider-live-websocket', method: 'WS' }); socket.close() })
  // Ignore development hot reloads, not product execution. Every route has its own browser,
  // so parallel runs never trigger background-tab lesson pausing.
  await page.routeWebSocket(url => url.host === new URL(base).host && url.pathname === '/', socket => socket.close())
  try {
    console.log(`[${id}] Opening Home → notebook at native 1× playback`)
    await page.goto(base, { waitUntil: 'networkidle' })
    await page.locator('.tl-container, button[aria-label="Open My science notebook"]').first().waitFor({ state: 'visible' })
    const homeCard = page.getByRole('button', { name: 'Open My science notebook', exact: true })
    if (await homeCard.isVisible()) await homeCard.click()
    const welcome = page.getByRole('button', { name: 'Start with a blank page', exact: true })
    if (await welcome.isVisible()) await welcome.click()
    await findEditor(page)
    const initial = await page.evaluate(() => ({ pages: window.realLessonEditor.getPages().map(page => ({ name: page.name, id: page.meta.guidedLesson?.id, revision: page.meta.guidedLesson?.revision })), first: window.realLessonEditor.getCurrentPage().meta.guidedLesson?.id }))
    assert.deepEqual(initial.pages.map(page => page.id), ['pendulum', 'dijkstra', 'gears', 'piston', 'engine'])
    assert(initial.pages.every(page => page.revision === 2), 'Fresh pages must carry the revised authored storyboard')
    assert.equal(initial.first, 'pendulum')
    const expected = await page.evaluate(async id => { const { LESSONS } = await import('/src/lessons/definitions.ts'); return { actions: LESSONS[id].segments.reduce((total, segment) => total + segment.actions.length, 0), clips: LESSONS[id].segments.length + 1 } }, id)
    const expectedActions = expected.actions, expectedClips = expected.clips
    const targetIndex = initial.pages.findIndex(page => page.id === id)
    for (let index = 0; index < targetIndex; index++) await page.getByRole('button', { name: 'Next page', exact: true }).click()
    if (id === 'gears') {
      await page.locator('#ask-chalk-trigger').click()
      await page.getByRole('button', { name: 'Blue conversation', exact: true }).click()
      await page.locator('#ask-chalk-trigger').click()
    }
    const source = await page.evaluate(() => {
      const editor = window.realLessonEditor
      window.realLessonUnsubscribe = editor.store.listen(({ changes }) => {
        for (const [before, after] of Object.values(changes.updated)) if (after.typeName === 'shape' && after.type === 'chalk-mark' && before.props.progress !== after.props.progress) window.realLessonTrace.progress.push(after.props.progress)
      }, { scope: 'document' })
      let previous = ''
      new MutationObserver(records => {
        for (const record of records) {
          if (!(record.target instanceof HTMLElement) || record.target.dataset.guidedCursor !== 'true') continue
          const transform = record.target.style.transform
          if (transform === previous) continue
          previous = transform; window.realLessonTrace.cursorMoves++
          if (editor.getCurrentPageShapes().some(shape => shape.type === 'chalk-mark' && shape.meta.markKind === 'note' && shape.props.progress > 0 && shape.props.progress < 1)) window.realLessonTrace.penMoves++
        }
      }).observe(document.body, { attributes: true, subtree: true, attributeFilter: ['style'] })
      return editor.getCurrentPageShapes().filter(shape => !shape.meta.ai && !['attachment', 'widget', 'chalk-mark'].includes(shape.type)).map(shape => JSON.stringify(shape)).sort()
    })
    started = Date.now()
    await page.locator('[data-lesson-action="start"]').click()
    await page.waitForFunction(() => document.querySelector('[data-lesson-state]')?.dataset.lessonState === 'playing')
    console.log(`[${id}] Native narration and normal handwriting started`)
    while (Date.now() - started < routeLimit) {
      const actual = await inspect(page, id); lastSnapshot = actual
      if (actual.mode) modes.add(actual.mode)
      if (actual.phase !== previousPhase) { previousPhase = actual.phase; phases.push({ elapsedMs: Date.now() - started, phase: actual.phase, marks: actual.marks.length }); console.log(`[${id}] ${actual.phase || actual.state}`) }
      if (Date.now() - lastHeartbeat > 30000) { lastHeartbeat = Date.now(); console.log(`[${id}] ${Math.round((Date.now() - started) / 1000)}s · ${actual.marks.filter(mark => mark.progress === 1).length} completed marks · ${actual.media.filter(clip => clip.ended).length} native clips ended`) }
      if (actual.state === 'error') throw new Error(actual.error || `${id} lesson failed`)
      if (await page.locator('[data-lesson-action="continue"]').isVisible()) throw new Error(`${id} unexpectedly used caption fallback instead of its packaged narration`)
      if (id === 'pendulum' && !viewingProof && actual.marks.some(mark => mark.progress === 1) && !actual.workspace) {
        const viewing = await page.locator('.notebook-canvas').boundingBox(); await page.mouse.move(viewing.x + viewing.width * .62, viewing.y + viewing.height * .38); await page.mouse.wheel(0, 70)
        await page.waitForTimeout(120)
        assert.equal(await page.locator('[data-lesson-state]').getAttribute('data-lesson-state'), 'playing', 'Normal viewing must not cancel the lesson')
        await page.getByRole('button', { name: 'Follow tutor', exact: true }).click()
        viewingProof = true; console.log('[pendulum] Manual wheel viewing preserved playback; Follow tutor restored')
      }
      const midNote = actual.marks.find(mark => mark.kind === 'note' && mark.progress > .03 && mark.progress < .7)
      if (id === 'pendulum' && !pauseProof && midNote && !actual.workspace) {
        await page.locator('[data-lesson-action="pause"]').click({ force: true })
        await page.waitForFunction(() => document.querySelector('[data-lesson-state]')?.dataset.lessonState === 'paused')
        const before = await page.evaluate(markId => ({ progress: window.realLessonEditor.getShape(markId)?.props.progress, cursor: document.querySelector('[data-guided-cursor]')?.style.transform, audio: window.realLessonAudio.map(audio => audio.currentTime) }), midNote.id)
        await page.waitForTimeout(350)
        const after = await page.evaluate(markId => ({ progress: window.realLessonEditor.getShape(markId)?.props.progress, cursor: document.querySelector('[data-guided-cursor]')?.style.transform, audio: window.realLessonAudio.map(audio => audio.currentTime) }), midNote.id)
        assert.equal(after.progress, before.progress, 'Paused pen must freeze')
        assert.equal(after.cursor, before.cursor, 'Paused cursor must freeze')
        assert(after.audio.every((time, index) => Math.abs(time - before.audio[index]) < .08), 'Paused native audio must freeze')
        pauseProof = { before, after, heldMs: 350, attemptedAtProgress: midNote.progress }
        await page.locator('[data-lesson-action="resume"]').click({ force: true })
        await page.waitForFunction(() => document.querySelector('[data-lesson-state]')?.dataset.lessonState === 'playing')
        console.log('[pendulum] Explicit mid-note Pause/Resume froze audio, pen and cursor')
      }
      if (!notesCaptured && !actual.workspace && actual.marks.filter(mark => mark.progress === 1).length >= 20) {
        await page.screenshot({ path: resolve(directory, 'notebook.png'), timeout: 20000 })
        notesCaptured = true; console.log(`[${id}] Captured substantial on-paper teaching`)
      }
      if (!finalNotesCaptured && !actual.workspace && actual.marks.filter(mark => mark.progress === 1).length >= expectedActions) {
        await page.screenshot({ path: resolve(directory, 'notebook-final.png'), timeout: 20000 })
        finalNotesCaptured = true; console.log(`[${id}] Captured all ${expectedActions} authored teaching marks before model launch`)
      }
      if (actual.state === 'complete') break
      await page.waitForTimeout(220)
    }
    const actual = await inspect(page, id), elapsedMs = Date.now() - started
    if (actual.state === 'complete' && actual.workspace?.ready === 'true') await page.screenshot({ path: resolve(directory, 'experiment.png'), timeout: 30000 })
    assert.equal(actual.state, 'complete', `${id} timed out or stopped: ${actual.error}`)
    assert.match(actual.phase, /Your turn/, 'The student must receive control')
    assert(actual.workspace?.ready === 'true' && actual.attachment, `${id} never opened its actual ready model`)
    assert(actual.marks.length >= 20, `${id} needs substantial meaningful ink`)
    assert(actual.marks.filter(mark => mark.kind === 'note').length >= 6, `${id} needs at least six handwritten notes`)
    assert(actual.marks.every(mark => mark.progress === 1 && mark.paths > 0), 'No unfinished or empty marks')
    assert(actual.marks.every(mark => mark.color === (id === 'gears' ? '#436a9d' : '#c87838')), 'Every mark must use the selected colour')
    assert(actual.intermediateProgressUpdates > 20 && actual.cursorMoves > 8, 'Progressive ink and concept-level pointer movement must be observed')
    assert.deepEqual(actual.studentSource, source, 'Prepared playback changed student records')
    assert(notesCaptured, 'No notebook screenshot was captured before the workspace opened')
    assert(finalNotesCaptured, 'No complete notebook screenshot was captured before the workspace opened')
    assert.equal(actual.media.length, expectedClips, 'Every narration segment plus result must use its packaged audio')
    assert(actual.media.every(clip => clip.ended && clip.duration > 0 && clip.timeupdates > 0 && clip.rates.every(rate => Math.abs(rate - 1) < 1e-6) && clip.errors.length === 0), 'Every packaged narration clip must play at actual native 1× and end')
    const narrationSeconds = actual.media.reduce((sum, clip) => sum + clip.duration, 0)
    assert(elapsedMs >= narrationSeconds * 1000 - 1200, `Playback was shorter than real narration duration: ${elapsedMs}ms vs ${narrationSeconds}s`)
    assert(actual.media.at(-1).ended, 'Result narration did not end')
    assert(modes.has('Audio explanation') && !modes.has('Device voice'), 'A route fell back from packaged Gemini audio; initial Loading labels are not fallback')
    assert.equal(actual.microphoneRequests, 0)
    assert.deepEqual(generationRequests, [])
    assert.deepEqual(errors, [])
    if (id === 'pendulum') {
      assert.equal(actual.runtime?.parameters.find(parameter => parameter.id === 'length-rod-1')?.value, 4)
      assert.equal(actual.attachment.scene.parameters.find(parameter => parameter.id === 'length-rod-1')?.value, 4)
      assert(viewingProof && pauseProof, 'Pendulum viewing and mid-note pause checks were not exercised')
    } else if (id === 'gears') {
      assert.equal(actual.runtime?.parameters.find(parameter => parameter.id === 'input-rpm')?.value, 120)
      assert.equal(actual.runtime?.parameters.find(parameter => parameter.id === 'driven-teeth')?.value, 60)
      assert.equal(actual.runtime?.measurements['output-speed'], -40)
    } else if (id === 'dijkstra') {
      assert.equal(Number(actual.graphWeight), 20); assert.match(actual.graphResult, /total cost 12/); assert.match(actual.graphResult, /A → C → E/)
    } else if (id === 'piston') assert(Math.abs(Number(actual.workspace.explode) - .75) < .025)
    else assert(Math.abs(Number(actual.workspace.section) - .42) < .01)
    const result = { id, passed: true, provider: 'Real packaged Gemini WAV playback; cloud generation blocked; bootstrap session fixture only', elapsedMs, narrationSeconds, viewport, normalMotion: true, expectedActions, expectedClips, finalNotesCaptured, initial, modes: [...modes], viewingProof, pauseProof, phases, generationRequests, errors, ...actual, studentSource: undefined }
    writeFileSync(resolve(directory, 'result.json'), JSON.stringify(result, null, 2))
    console.log(`[${id}] PASSED in ${(elapsedMs / 1000).toFixed(1)}s · ${actual.marks.length} marks/${actual.marks.filter(mark => mark.kind === 'note').length} notes · ${narrationSeconds.toFixed(1)}s native narration`)
    return result
  } catch (error) {
    const failure = { id, passed: false, error: error.message, elapsedMs: started ? Date.now() - started : 0, errors, generationRequests, phases, lastSnapshot, current: await inspect(page, id).catch(() => null), controls: await page.locator('.guided-lesson-controls').innerText().catch(() => ''), body: await page.locator('body').innerText().catch(() => '') }
    writeFileSync(resolve(directory, 'failure.json'), JSON.stringify(failure, null, 2))
    await page.screenshot({ path: resolve(directory, 'failure.png'), timeout: 15000 }).catch(() => {})
    console.error(`[${id}] FAILED: ${error.message}`)
    return failure
  } finally { await context.close(); await browser.close() }
}
const results = []
if (parallel) results.push(...await Promise.all(ids.map(runRoute)))
else for (const id of ids) results.push(await runRoute(id))
writeFileSync(resolve(output, 'result.json'), JSON.stringify({ passed: results.every(route => route.passed), parallel, playbackRate: 1, reducedMotion: false, results }, null, 2))
if (!results.every(route => route.passed)) process.exitCode = 1
