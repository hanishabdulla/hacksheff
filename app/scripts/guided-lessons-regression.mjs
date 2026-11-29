import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
const output = process.env.ARTIFACT_DIR || 'artifacts/guided-lessons-v2/regression'
mkdirSync(output, { recursive: true })
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', args: ['--autoplay-policy=no-user-gesture-required'] })
const errors = [], generationRequests = [], contexts = []
async function notebook({ missingAudio = false } = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 1000 } }); contexts.push(context)
  await context.addInitScript(() => { try { speechSynthesis.getVoices = () => [] } catch {} })
  const page = await context.newPage()
  const localHost = new URL(process.env.BASE_URL || 'http://localhost:5188').host
  await page.routeWebSocket(url => url.host === localHost && url.pathname === '/', socket => socket.close())
  page.on('pageerror', error => errors.push(error.message))
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname
    if (/gemini|live[-/]?token|generate|interpret|transcrib|speech|\/tts/i.test(path)) { generationRequests.push(path); return route.abort('blockedbyclient') }
    return route.continue()
  })
  if (missingAudio) await page.route('**/lessons/audio/**', route => route.fulfill({ status: 404, contentType: 'text/plain', body: 'Intentionally unavailable prepared narration fixture' }))
  await page.goto(process.env.BASE_URL || 'http://localhost:5188/', { waitUntil: 'networkidle' })
  const note = page.getByText('My science notebook', { exact: true }).last()
  if (await note.isVisible()) await note.click()
  const blank = page.getByRole('button', { name: 'Start with a blank page', exact: true }); if (await blank.isVisible()) await blank.click()
  await page.waitForFunction(() => {
    let fiber = document.querySelector('.tl-container'); if (!fiber) return false
    fiber = fiber[Object.keys(fiber).find(key => key.startsWith('__reactFiber'))]
    for (; fiber; fiber = fiber.return) for (const editor of [fiber.memoizedProps?.editor, fiber.memoizedProps?.value, fiber.memoizedProps?.value?.editor]) if (editor?.getCurrentPageShapes) { window.regressionEditor = editor; return true }
    return false
  }, null, { timeout: 15000 })
  return { context, page }
}
async function stroke(page, x = 72, y = 1230) {
  const before = await page.evaluate(() => window.regressionEditor.getCurrentPageShapes().map(s => s.id))
  await page.getByRole('button', { name: 'Pen', exact: true }).click()
  const point = await page.evaluate(({ x, y }) => { const point = window.regressionEditor.pageToScreen({ x, y }); return { ...point, onPaper: !!document.elementFromPoint(point.x, point.y)?.closest('.notebook-canvas') } }, { x, y })
  assert(point.onPaper, 'The native pen fixture must target paper rather than a caption/control overlay')
  await page.mouse.move(point.x, point.y); await page.mouse.down(); await page.mouse.move(point.x + 45, point.y + 7, { steps: 9 }); await page.mouse.up()
  const added = await page.evaluate(before => window.regressionEditor.getCurrentPageShapes().filter(s => !before.includes(s.id) && s.type === 'draw').map(s => ({ id: s.id, record: JSON.stringify(s) })), before)
  assert.equal(added.length, 1, 'Native student pen stroke must be recorded')
  return added[0]
}
const sourceRecords = page => page.evaluate(() => [...window.regressionEditor.getPageShapeIds(window.regressionEditor.getCurrentPageId())].map(id => window.regressionEditor.getShape(id)).filter(s => !s.meta.ai && !['attachment', 'widget', 'chalk-mark'].includes(s.type)).map(s => JSON.stringify(s)).sort())
const result = { fixture: 'Actual notebook UI/IndexedDB. Missing-audio context deliberately returns404 and reports no local device voices. No provider calls.', preservation: null, playback: null, fallback: null, ordinaryRouting: null }
try {
  const { page, context } = await notebook()
  const legacyId = await page.evaluate(async () => {
    const editor = window.regressionEditor, { createSampleNotebook } = await import('/src/notebook/sample.ts')
    return createSampleNotebook(editor, { only: 'pendulum' })
  })
  const legacyInk = await stroke(page)
  const legacy = await page.evaluate(async legacyId => {
    const editor = window.regressionEditor, { sourceFingerprint } = await import('/src/lessons/pages.ts')
    editor.updatePage({ id: legacyId, name: 'My edited revision1 pendulum', meta: { guidedLesson: { id: 'pendulum', revision: 1, fingerprint: sourceFingerprint(editor, legacyId) } } })
    window.legacyBefore = { page: JSON.stringify(editor.getPage(legacyId)), shapes: [...editor.getPageShapeIds(legacyId)].map(id => JSON.stringify(editor.getShape(id))).sort() }
    return { count: editor.getPages().length, id: legacyId }
  }, legacyId)
  await page.locator('[data-lesson-action="restore-v2"]').click()
  await page.waitForFunction(() => document.querySelector('[data-lesson-state]')?.dataset.lessonState === 'playing', null, { timeout: 15000 })
  const restored = await page.evaluate(async legacyId => {
    const editor = window.regressionEditor, { resolveLessonPage } = await import('/src/lessons/pages.ts'), current = editor.getCurrentPageId()
    return { oldPageEqual: JSON.stringify(editor.getPage(legacyId)) === window.legacyBefore.page, oldShapesEqual: JSON.stringify([...editor.getPageShapeIds(legacyId)].map(id => JSON.stringify(editor.getShape(id))).sort()) === JSON.stringify(window.legacyBefore.shapes), newId: current, source: resolveLessonPage(editor, current), count: editor.getPages().length }
  }, legacyId)
  assert(restored.oldPageEqual && restored.oldShapesEqual); assert.notEqual(restored.newId, legacy.id); assert.equal(restored.count, legacy.count + 1); assert.equal(restored.source.revision, 2); assert(restored.source.valid)
  result.preservation = { legacyId, nativeStudentInk: legacyInk.id, ...restored }
  await page.mouse.move(850, 500); await page.mouse.wheel(0, 70); await page.waitForTimeout(200)
  assert.equal(await page.locator('[data-lesson-state]').getAttribute('data-lesson-state'), 'playing', 'Ordinary viewing must not cancel the lesson')
  await page.getByRole('button', { name: 'Pause', exact: true }).click()
  await page.waitForFunction(() => document.querySelector('[data-lesson-state]')?.dataset.lessonState === 'paused')
  const frozen = async () => page.evaluate(() => ({ caption: document.querySelector('.guided-caption')?.textContent, count: document.querySelector('[data-lesson-state]')?.dataset.lessonActions, marks: window.regressionEditor.getCurrentPageShapes().filter(s => s.type === 'chalk-mark').map(s => [s.id, s.props.progress]).sort() }))
  const beforePause = await frozen(); await page.waitForTimeout(550); const afterPause = await frozen(); assert.deepEqual(afterPause, beforePause, 'Shared playback clock must freeze captions and ink')
  await page.getByRole('button', { name: 'Resume', exact: true }).click()
  await page.waitForFunction(() => document.querySelector('[data-lesson-state]')?.dataset.lessonState === 'playing')
  const beforeEdit = await sourceRecords(page), newInk = await stroke(page, 90, 240)
  await page.waitForFunction(() => document.querySelector('[data-lesson-state]')?.dataset.lessonState === 'paused', null, { timeout: 5000 })
  assert.match(await page.locator('.guided-pause-reason').innerText(), /source|edit/i)
  await page.getByRole('button', { name: 'Resume', exact: true }).click(); await page.waitForTimeout(150)
  assert.equal(await page.locator('[data-lesson-state]').getAttribute('data-lesson-state'), 'paused', 'Invalid edited source cannot silently resume the original script')
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()
  const preserved = await page.evaluate(({ id, record }) => JSON.stringify(window.regressionEditor.getShape(id)) === record, newInk)
  const afterEdit = await sourceRecords(page); assert(preserved); assert.deepEqual(afterEdit.filter(s => JSON.parse(s).id !== newInk.id), beforeEdit)
  const oldStillPreserved = await page.evaluate(legacyId => JSON.stringify(window.regressionEditor.getPage(legacyId)) === window.legacyBefore.page && JSON.stringify([...window.regressionEditor.getPageShapeIds(legacyId)].map(id => JSON.stringify(window.regressionEditor.getShape(id))).sort()) === JSON.stringify(window.legacyBefore.shapes), legacyId)
  assert(oldStillPreserved)
  result.playback = { viewingContinues: true, pauseFrozenForMs: 550, sharedClockFrozen: true, resumed: true, sourceEditPaused: true, invalidSourceResumeBlocked: true, canceledStudentInkPreserved: preserved, originalSourceUnchanged: true, legacyStillPreserved: oldStillPreserved }
  await page.screenshot({ path: `${output}/student-edit-preserved.png` }); await context.close()

  const fallback = await notebook({ missingAudio: true }), started = Date.now()
  await fallback.page.locator('[data-lesson-action="start"]').click()
  await fallback.page.locator('[data-lesson-action="continue"]').waitFor({ state: 'visible', timeout: 18000 })
  const first = await fallback.page.locator('.guided-caption').innerText()
  assert.match(await fallback.page.locator('.guided-narration-mode').innerText(), /caption/i)
  await fallback.page.waitForTimeout(350); assert.equal(await fallback.page.locator('.guided-caption').innerText(), first)
  await fallback.page.locator('[data-lesson-action="continue"]').click()
  await fallback.page.waitForFunction(before => document.querySelector('.guided-caption')?.textContent !== before, first, { timeout: 6000 })
  const second = await fallback.page.locator('.guided-caption').innerText(); assert(second && second !== first)
  await fallback.page.getByRole('button', { name: 'Cancel', exact: true }).click()
  result.fallback = { unavailableWavMock: true, unavailableDeviceVoiceMock: true, explicitNextTeachingBeat: true, heldUntilExplicitAdvance: true, nextSentenceAdvanced: true, elapsedMs: Date.now() - started }
  await fallback.context.close()

  // Scope-limited code checks: normal utterances still take the existing shared PTT/Live path.
  const ask = readFileSync(new URL('../src/notebook/layers/AskChalk.tsx', import.meta.url), 'utf8'), live = readFileSync(new URL('../src/ai/live3dSession.ts', import.meta.url), 'utf8'), hook = readFileSync(new URL('../src/ai/useLive3DVoice.ts', import.meta.url), 'utf8'), language = readFileSync(new URL('../src/ai/language.ts', import.meta.url), 'utf8')
  assert.match(ask, /if \(!isLessonActivation\(text\) \|\| !resolveLessonPage\(editor, pageId\)\) return false/)
  assert.match(live, /if \(consumed\) [\s\S]*?else this\.sendTextMessage\(text\)/)
  assert.match(live, /audio\.releaseMic\(\)/); assert.match(live, /ENGLISH_ONLY/)
  assert.match(hook, /pushToTalk: opts\.pushToTalk !== false/); assert.match(hook, /endPushToTalk\(\)/); assert.match(language, /English/)
  result.ordinaryRouting = { classification: 'Code-inspected, not a live-provider or physical-microphone test', exactActivationOnly: true, otherQuestionsFallThroughToLive: true, sharedPushToTalkStillDefault: true, releaseStopsCapture: true, englishPolicyRetained: true }
  assert.deepEqual(generationRequests, []); assert.deepEqual(errors, [])
  result.generationRequests = generationRequests; result.pageErrors = errors; result.passed = true
  writeFileSync(`${output}/result.json`, JSON.stringify(result, null, 2)); console.log(JSON.stringify(result, null, 2))
} catch (error) {
  writeFileSync(`${output}/failure.json`, JSON.stringify({ error: error.message, result, errors, generationRequests }, null, 2)); throw error
} finally { await browser.close() }
