import { LESSON_TARGETS, type LessonRect } from './targets'
export { LESSON_TARGETS, type LessonRect } from './targets'
import { Box, PageRecordType, renderPlaintextFromRichText, type Editor, type TLPageId, type TLShape, type TLShapeId } from 'tldraw'
import { identifyBuiltInLesson, isLessonActivation } from './definitions'
import { pageLayers, selectLayer } from '../notebook/layers/sessions'
import { createGuidedLessonPage } from '../notebook/sample'

export type LessonId = 'pendulum' | 'dijkstra' | 'gears' | 'piston' | 'engine'
export const LESSON_REVISION = 2
export const LESSON_PAGE_NAMES: Record<LessonId, string> = {
  pendulum: 'Pendulum notes', dijkstra: "Dijkstra's algorithm", gears: 'Gear train',
  piston: 'Piston & crankshaft assembly', engine: 'Two-cylinder engine',
}
const ORDER: LessonId[] = ['pendulum', 'dijkstra', 'gears', 'piston', 'engine']
const isStudent = (shape: TLShape) => !shape.meta.ai && !['chalk-mark', 'attachment', 'widget'].includes(shape.type)
export function lessonSourceIds(editor: Editor, pageId: TLPageId, bounds?: LessonRect): TLShapeId[] {
  const area = bounds ? new Box(bounds.x, bounds.y, bounds.w, bounds.h) : null
  return [...editor.getPageShapeIds(pageId)].filter(id => {
    const shape = editor.getShape(id)
    if (!shape || !isStudent(shape)) return false
    const box = editor.getShapePageBounds(shape)
    return !area || !!box && area.collides(box)
  })
}
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, entry]) => [key, canonical(entry)]))
  return value
}
/** Content hash excludes generated IDs, annotation metadata and AI/model overlays. */
export function sourceFingerprint(editor: Editor, pageId: TLPageId): string {
  const content = lessonSourceIds(editor, pageId).map(id => {
    const shape = editor.getShape(id)!
    return JSON.stringify(canonical({ type: shape.type, x: shape.x, y: shape.y, rotation: shape.rotation, opacity: shape.opacity, props: shape.props }))
  }).sort().join('\n')
  let hash = 2166136261
  for (let i = 0; i < content.length; i++) hash = Math.imul(hash ^ content.charCodeAt(i), 16777619)
  return `v1-${(hash >>> 0).toString(16)}-${content.length}`
}
export function resolveLessonPage(editor: Editor, pageId: TLPageId): { id: LessonId; revision: number; valid: boolean } | null {
  const meta = editor.getPage(pageId)?.meta.guidedLesson as { id?: unknown; revision?: unknown; fingerprint?: unknown } | undefined
  if (!meta || !ORDER.includes(meta.id as LessonId) || typeof meta.revision !== 'number') return null
  return { id: meta.id as LessonId, revision: meta.revision, valid: meta.revision === LESSON_REVISION && meta.fingerprint === sourceFingerprint(editor, pageId) }
}
/** Older samples and copied pages can predate guidedLesson page metadata. */
export function lessonForPage(editor: Editor, pageId = editor.getCurrentPageId()): LessonId | null {
  const identified = resolveLessonPage(editor, pageId)
  if (identified) return identified.id
  const texts = lessonSourceIds(editor, pageId).flatMap(id => {
    const shape = editor.getShape(id)!
    const props = shape.props as { richText?: Parameters<typeof renderPlaintextFromRichText>[1]; text?: string }
    return props.richText ? [renderPlaintextFromRichText(editor, props.richText)] : typeof props.text === 'string' ? [props.text] : []
  })
  return identifyBuiltInLesson(texts)
}
/** Shared by Ask markr and Explore: consume before Live can generate a short ordinary answer. */
export function requestGuidedLesson(editor: Editor, text: string): boolean {
  if (!isLessonActivation(text) || !lessonForPage(editor)) return false
  window.dispatchEvent(new CustomEvent('markr-start-guided-lesson', { detail: { pageId: editor.getCurrentPageId() } }))
  return true
}
/** Explicit lesson requests upgrade by opening a valid copy, never by replacing student content. */
export function prepareLessonStart(editor: Editor, pageId = editor.getCurrentPageId()) {
  const id = lessonForPage(editor, pageId)
  if (!id) return null
  if (resolveLessonPage(editor, pageId)?.valid) return { id, pageId, copied: false }
  const existing = editor.getPages().find(page => page.id !== pageId && resolveLessonPage(editor, page.id)?.id === id && resolveLessonPage(editor, page.id)?.valid)
  const target = existing?.id ?? ensureDemoPages(editor, { only: id, force: true })[0]
  selectLayer(editor, target, pageLayers(editor, pageId).active)
  editor.setCurrentPage(target)
  return { id, pageId: target, copied: true }
}

function identify(editor: Editor, pageId: TLPageId, id: LessonId) {
  const page = editor.getPage(pageId)!
  const targets = Object.entries(LESSON_TARGETS[id]).map(([key, bounds]) => ({ key, box: new Box(bounds.x, bounds.y, bounds.w, bounds.h) }))
  for (const shapeId of lessonSourceIds(editor, pageId)) {
    const shape = editor.getShape(shapeId)!, box = editor.getShapePageBounds(shape)
    if (!box) continue
    const matches = targets.filter(target => target.box.collides(box)).sort((a, b) => a.box.w * a.box.h - b.box.w * b.box.h)
    if (matches.length) editor.updateShape({ id: shapeId, type: shape.type, meta: { ...shape.meta, lessonTarget: `${id}:${matches[0].key}`, lessonTargets: matches.map(target => `${id}:${target.key}`) } })
  }
  editor.updatePage({ id: pageId, name: LESSON_PAGE_NAMES[id], meta: { ...page.meta, guidedLesson: { id, revision: LESSON_REVISION, fingerprint: sourceFingerprint(editor, pageId) } } })
}
/** Adds only missing stable lessons. force adds an original copy without modifying existing work. */
function addDemoPages(editor: Editor, options: { only?: LessonId; force?: boolean }, reuseInitialBlank: boolean): TLPageId[] {
  const current = editor.getCurrentPageId(), result: TLPageId[] = []
  editor.run(() => {
    // Sample helpers may reuse a sole empty page. Explicit restore must preserve even
    // that user's blank page; use a temporary new empty page as a non-destructive guard.
    const guard = !reuseInitialBlank && editor.getPages().length === 1 && editor.getCurrentPageShapes().length === 0 ? PageRecordType.createId() : null
    if (guard) editor.createPage({ id: guard, name: 'Preparing pages' })
    for (const id of options.only ? [options.only] : ORDER) {
      const existing = editor.getPages().find(page => {const meta=page.meta.guidedLesson as {id?:unknown;revision?:unknown}|undefined;return meta?.id===id&&meta.revision===LESSON_REVISION})
      if (existing && !options.force) { result.push(existing.id); continue }
      const pageId = createGuidedLessonPage(editor, id)
      identify(editor, pageId, id)
      result.push(pageId)
    }
    if (guard) editor.deletePage(guard)
    if(reuseInitialBlank&&editor.getPage(current)&&editor.getPageShapeIds(current).size===0&&!result.includes(current))editor.deletePage(current)
  })
  if (editor.getPage(current)) editor.setCurrentPage(current)
  return result
}
export function ensureDemoPages(editor: Editor, options: { only?: LessonId; force?: boolean } = {}): TLPageId[] {
  return addDemoPages(editor, options, false)
}
/** A persisted one-time marker prevents restoring demo pages over an existing user's notebook. */
export function initializeDemoNotebook(editor: Editor): void {
  const document = editor.getDocumentSettings()
  if (document.meta.markrDemoInitialized) return
  const fresh = editor.getPages().length === 1 && lessonSourceIds(editor, editor.getCurrentPageId()).length === 0 && editor.getCurrentPageShapes().length === 0
  editor.run(() => {
    editor.updateDocumentSettings({ meta: { ...document.meta, markrDemoInitialized: 1 } })
    if (fresh) {
      const [first] = addDemoPages(editor, {}, true)
      if (first) editor.setCurrentPage(first)
    }
  }, { history: 'ignore' })
}
