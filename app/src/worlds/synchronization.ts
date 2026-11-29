import type { Editor, TLRecord, TLShape, TLShapeId } from 'tldraw'
import type { DiagramSelection } from './contracts'

type Bounds = DiagramSelection['bounds']
const attachmentGap = 18

function isStudentShape(record: TLRecord): record is TLShape {
  return record.typeName === 'shape' && !record.meta.ai && record.type !== 'attachment' && record.type !== 'widget'
}

function isDiagramShape(record: TLRecord): record is TLShape {
  return isStudentShape(record) && !['text', 'note', 'highlight'].includes(record.type)
}

function contains(outer: Bounds, inner: Bounds, padding = 0) {
  return inner.x >= outer.x - padding && inner.y >= outer.y - padding &&
    inner.x + inner.w <= outer.x + outer.w + padding &&
    inner.y + inner.h <= outer.y + outer.h + padding
}

function touches(a: Bounds, b: Bounds) {
  const x = Math.max(0, a.x - (b.x + b.w), b.x - (a.x + a.w))
  const y = Math.max(0, a.y - (b.y + b.h), b.y - (a.y + a.h))
  return Math.hypot(x, y) <= attachmentGap
}

function union(bounds: Bounds[]): Bounds | undefined {
  if (bounds.length === 0) return undefined
  let left = Infinity
  let top = Infinity
  let right = -Infinity
  let bottom = -Infinity
  for (const { x, y, w, h } of bounds) {
    left = Math.min(left, x)
    top = Math.min(top, y)
    right = Math.max(right, x + w)
    bottom = Math.max(bottom, y + h)
  }
  return { x: left, y: top, w: right - left, h: bottom - top }
}

function captureBounds(bounds: Bounds): Bounds {
  // A straight stroke can have zero width or height in tldraw's geometry.
  const w = Math.max(1, bounds.w)
  const h = Math.max(1, bounds.h)
  return { x: bounds.x - (w - bounds.w) / 2, y: bounds.y - (h - bounds.h) / 2, w, h }
}

function drawingChanged(before: TLShape, after: TLShape) {
  return before.props !== after.props || before.x !== after.x || before.y !== after.y ||
    before.rotation !== after.rotation || before.parentId !== after.parentId ||
    before.opacity !== after.opacity || before.index !== after.index || before.type !== after.type
}

/** Tracks one diagram. Each emitted selection needs a new image capture before interpretation. */
export function createDiagramSynchronizer(
  editor: Editor,
  initial: DiagramSelection,
  onChange: (selection: DiagramSelection) => void,
  { debounceMs = 550, onInvalidate, originalSourceIds, referenceBounds: restoredBounds }: { debounceMs?: number; onInvalidate?: () => void; originalSourceIds?: string[]; referenceBounds?: Bounds } = {},
): { dispose(): void; updateSelection(selection: DiagramSelection): void } {
  let pageId = editor.getCurrentPageId()
  let selection = initial
  let selectedIds = new Set(initial.shapeIds)
  let originalIds = originalSourceIds ? new Set(originalSourceIds) : selectedIds
  let referenceBounds = restoredBounds || initial.bounds
  // Keep the student's original selection available for replacement labels after erasure.
  // Surviving geometry may shrink; that must not erase the admitted source region on reload.
  let sourceEnvelope = { ...(restoredBounds || initial.bounds) }
  let expansion = Math.max(96, Math.max(referenceBounds.w, referenceBounds.h) * 1.25)
  const addedIds = new Set<TLShapeId>()
  let selectedChanged = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let disposed = false
  let invalidatedSinceFlush = false

  function invalidate() {
    invalidatedSinceFlush = true
    onInvalidate?.()
  }

  function resetPending() {
    clearTimeout(timer)
    addedIds.clear()
    selectedChanged = false
    invalidatedSinceFlush = false
  }

  function onPage(id: TLShapeId) {
    const shape = editor.getShape(id)
    return shape && editor.isShapeInPage(shape, pageId) ? shape : undefined
  }

  function flush() {
    if (editor.getCurrentPageId() !== pageId) {
      resetPending()
      return
    }
    if (editor.inputs.isPointing) {
      timer = setTimeout(flush, Math.max(40, debounceMs))
      return
    }

    const members = new Map<string, Bounds>()
    const diagramBounds: Bounds[] = []
    const originalBounds: Bounds[] = []
    for (const id of selectedIds) {
      const shape = onPage(id as TLShapeId)
      if (!shape || !isStudentShape(shape)) continue
      const bounds = editor.getShapePageBounds(shape)
      if (!bounds) continue
      members.set(id, bounds)
      if (isDiagramShape(shape)) {
        diagramBounds.push(bounds)
        if (originalIds.has(id)) originalBounds.push(bounds)
      }
    }

    const activeBounds = selectedChanged ? union([...members.values()]) ?? selection.bounds : selection.bounds
    referenceBounds = union(originalBounds) ?? referenceBounds
    const candidates = new Map<TLShapeId, Bounds>()
    for (const id of addedIds) {
      if (members.has(id)) continue
      const shape = onPage(id)
      const bounds = shape && isDiagramShape(shape) && editor.getShapePageBounds(shape)
      if (bounds) candidates.set(id, bounds)
    }

    let admitted = 0
    let foundAttachment: boolean
    // One stroke can connect another from the same edit, regardless of store order.
    do {
      foundAttachment = false
      for (const [id, bounds] of candidates) {
        const attached = contains(referenceBounds, bounds, expansion) &&
          diagramBounds.some(member => touches(member, bounds))
        if (contains(activeBounds, bounds) || contains(sourceEnvelope, bounds) || attached) {
          members.set(id, bounds)
          diagramBounds.push(bounds)
          candidates.delete(id)
          foundAttachment = true
          admitted++
        }
      }
    } while (foundAttachment && candidates.size > 0)

    // A canceled or overlong stroke can invalidate a request without joining the diagram.
    const shouldNotify = selectedChanged || admitted > 0 || invalidatedSinceFlush
    resetPending()
    if (!shouldNotify) return

    const shapeIds = [...members.keys()]
    selection = {
      shapeIds,
      bounds: captureBounds(union([...members.values()]) ?? selection.bounds),
      imageDataUrl: '',
    }
    selectedIds = new Set(shapeIds)
    onChange(selection)
  }

  function isSelectedBinding(record: TLRecord) {
    if (record.typeName !== 'binding' || !selectedIds.has(record.fromId)) return false
    const shape = onPage(record.fromId)
    return !!shape && isDiagramShape(shape)
  }

  function potentiallyRelevant(shape: TLShape) {
    if (selectedIds.has(shape.id)) return true
    const bounds = editor.getShapePageBounds(shape)
    if (!bounds || !contains(referenceBounds, bounds, expansion)) return false
    return contains(selection.bounds, bounds) || contains(sourceEnvelope, bounds) || [...selectedIds].some(id => {
      const member = onPage(id as TLShapeId)
      const memberBounds = member && editor.getShapePageBounds(member)
      return !!memberBounds && touches(memberBounds, bounds)
    })
  }

  // Store listeners flush on the next frame. Side effects run synchronously inside
  // document transactions, closing the window in which an old Promise could apply.
  const immediate = (record: TLRecord, source: string) => {
    if (source !== 'user' || editor.getCurrentPageId() !== pageId) return
    if ((isStudentShape(record) && (selectedIds.has(record.id) || isDiagramShape(record)) && potentiallyRelevant(record)) || isSelectedBinding(record)) invalidate()
  }
  const sideEffects = editor.sideEffects
  const synchronousDisposers = sideEffects ? [
    sideEffects.registerAfterCreateHandler('shape', immediate),
    sideEffects.registerAfterChangeHandler('shape', (before, after, source) => {
      if (drawingChanged(before, after)) { immediate(before, source); immediate(after, source) }
    }),
    sideEffects.registerBeforeDeleteHandler('shape', (shape, source) => { immediate(shape, source) }),
    sideEffects.registerAfterCreateHandler('binding', immediate),
    sideEffects.registerAfterChangeHandler('binding', (before, after, source) => { immediate(before, source); immediate(after, source) }),
    sideEffects.registerBeforeDeleteHandler('binding', (binding, source) => { immediate(binding, source) }),
  ] : []

  const unsubscribe = editor.store.listen(({ changes }) => {
    if (editor.getCurrentPageId() !== pageId) return
    let changed = false
    let invalidatesCapture = false
    for (const record of Object.values(changes.added)) {
      if (isDiagramShape(record) && editor.isShapeInPage(record, pageId)) {
        addedIds.add(record.id)
        changed = true
        invalidatesCapture ||= potentiallyRelevant(record)
      } else if (isSelectedBinding(record)) {
        selectedChanged = changed = true
      }
    }
    for (const [before, after] of Object.values(changes.updated)) {
      if (isStudentShape(before) && after.typeName === 'shape' && drawingChanged(before, after)) {
        if (selectedIds.has(after.id)) { selectedChanged = changed = true; invalidatesCapture = true }
        else if (addedIds.has(after.id)) { changed = true; invalidatesCapture ||= potentiallyRelevant(after) }
      } else if (isSelectedBinding(before) || isSelectedBinding(after)) {
        selectedChanged = changed = true
      }
    }
    for (const record of Object.values(changes.removed)) {
      if ((isStudentShape(record) && selectedIds.has(record.id)) || isSelectedBinding(record)) {
        selectedChanged = changed = true
        invalidatesCapture = true
      }
    }
    if (changed) {
      if (invalidatesCapture || selectedChanged) invalidate()
      clearTimeout(timer)
      timer = setTimeout(flush, debounceMs)
    }
  }, { source: 'user', scope: 'document' })

  return {
    updateSelection(next) {
      if (disposed) return
      resetPending()
      pageId = editor.getCurrentPageId()
      selection = next
      selectedIds = new Set(next.shapeIds)
      originalIds = selectedIds
      referenceBounds = next.bounds
      sourceEnvelope = { ...next.bounds }
      expansion = Math.max(96, Math.max(next.bounds.w, next.bounds.h) * 1.25)
    },
    dispose() {
      disposed = true
      unsubscribe()
      synchronousDisposers.forEach(dispose => dispose())
      resetPending()
    },
  }
}

/** Start a revision before capturing its image, then check it before applying each async result. */
export class LatestRequestGate {
  private revision = 0
  private controller: AbortController | undefined

  next(): { revision: number; signal: AbortSignal } {
    const previous = this.controller
    const controller = new AbortController()
    const revision = ++this.revision
    this.controller = controller
    previous?.abort()
    return { revision, signal: controller.signal }
  }

  isCurrent(revision: number): boolean {
    return this.controller !== undefined && this.revision === revision
  }

  cancel(): void {
    const previous = this.controller
    this.controller = undefined
    previous?.abort()
  }
}
