import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Editor, TLRecord } from 'tldraw'
import type { DiagramSelection } from './contracts'
import { createDiagramSynchronizer, LatestRequestGate } from './synchronization'

const selection: DiagramSelection = {
  shapeIds: ['shape:pivot', 'shape:bob'],
  bounds: { x: 0, y: 0, w: 100, h: 100 },
  imageDataUrl: 'data:image/png;base64,old',
}

function shape(id: string, x: number, y: number, w: number, h: number, type = 'draw', ai = false) {
  return { id: `shape:${id}`, typeName: 'shape', type, meta: { ai }, x, y, props: { w, h }, parentId: 'page:main' }
}

type Shape = ReturnType<typeof shape>

function mockEditor(...initial: Shape[]) {
  const shapes = new Map(initial.map(record => [record.id, record]))
  const inputs = { isPointing: false }
  let page = 'page:main'
  type Changes = { added: Record<string, TLRecord>; updated: Record<string, [TLRecord, TLRecord]>; removed: Record<string, TLRecord> }
  let listener: ((entry: { changes: Changes }) => void) | undefined
  const hooks = new Map<string, Set<(...args: any[]) => void>>()
  const pendingEntries: Changes[] = []
  function register(kind: string, type: string, callback: (...args: any[]) => void) {
    const key = `${kind}:${type}`
    if (!hooks.has(key)) hooks.set(key, new Set())
    hooks.get(key)!.add(callback)
    return () => { hooks.get(key)!.delete(callback) }
  }
  function fire(kind: string, type: string, ...args: unknown[]) {
    hooks.get(`${kind}:${type}`)?.forEach(callback => callback(...args, 'user'))
  }
  const editor = {
    inputs,
    getCurrentPageId: () => page,
    getShape: (id: string) => shapes.get(id),
    isShapeInPage: (record: Shape, pageId: string) => record.parentId === pageId,
    getShapePageBounds: ({ x, y, props: { w, h } }: Shape) => ({ x, y, w, h }),
    sideEffects: {
      registerAfterCreateHandler: (type: string, callback: (...args: any[]) => void) => register('create', type, callback),
      registerAfterChangeHandler: (type: string, callback: (...args: any[]) => void) => register('change', type, callback),
      registerBeforeDeleteHandler: (type: string, callback: (...args: any[]) => void) => register('delete', type, callback),
    },
    store: {
      listen(callback: typeof listener, filter: unknown) {
        assert.deepEqual(filter, { source: 'user', scope: 'document' })
        listener = callback
        return () => { listener = undefined }
      },
    },
  } as unknown as Editor
  return {
    editor,
    inputs,
    switchPage(next: string) { page = next },
    flushListener() { pendingEntries.splice(0).forEach(changes => listener?.({ changes })) },
    edit({ add = [], update = [], remove = [], deferListener = false }: { add?: Shape[]; update?: Shape[]; remove?: Shape[]; deferListener?: boolean }) {
      const changes: Changes = { added: {}, updated: {}, removed: {} }
      for (const record of add) {
        shapes.set(record.id, record)
        changes.added[record.id] = record as unknown as TLRecord
        fire('create', 'shape', record)
      }
      for (const record of update) {
        const before = shapes.get(record.id)
        changes.updated[record.id] = [before, record] as unknown as [TLRecord, TLRecord]
        shapes.set(record.id, record)
        fire('change', 'shape', before, record)
      }
      for (const record of remove) {
        fire('delete', 'shape', record)
        shapes.delete(record.id)
        changes.removed[record.id] = record as unknown as TLRecord
      }
      if (deferListener) pendingEntries.push(changes)
      else listener?.({ changes })
    },
  }
}

const pivot = shape('pivot', 10, 8, 25, 18)
const bob = shape('bob', 70, 75, 20, 20)
const debounceMs = 20

test('debounces until the pointer is up and admits in-bounds and attached strokes', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const board = mockEditor(pivot, bob)
  const changes: DiagramSelection[] = []
  const sync = createDiagramSynchronizer(board.editor, selection, next => changes.push(next), { debounceMs })
  t.after(sync.dispose)

  board.inputs.isPointing = true
  board.edit({ add: [
    shape('second-bob', 75, 158, 12, 12),
    shape('new-link', 80, 98, 3, 61),
    shape('inside', 49, 48, 4, 4),
    shape('by-empty-edge', 29, 100, 7, 7),
    shape('overextended', 86, 96, 2, 600),
    shape('ai-highlight', 14, 10, 8, 8, 'geo', true),
    shape('highlight', 71, 90, 9, 9, 'highlight'),
    shape('note', 49, 48, 8, 8, 'note'),
  ] })
  t.mock.timers.tick(40)
  assert.equal(changes.length, 0)

  board.inputs.isPointing = false
  t.mock.timers.tick(60)
  assert.equal(changes.length, 1)
  assert.deepEqual(new Set(changes[0].shapeIds), new Set([
    'shape:pivot', 'shape:bob', 'shape:new-link', 'shape:second-bob', 'shape:inside',
  ]))
  assert.deepEqual(changes[0].bounds, { x: 10, y: 8, w: 80, h: 162 })
  assert.equal(changes[0].imageDataUrl, '')
})

test('recalculates the union after moves or deletions and ignores annotation-only updates', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const highlight = shape('ai', 10, 10, 5, 5, 'geo', true)
  const board = mockEditor(pivot, bob, highlight)
  const changes: DiagramSelection[] = []
  const sync = createDiagramSynchronizer(board.editor, selection, next => changes.push(next), { debounceMs })
  t.after(sync.dispose)

  board.edit({ add: [shape('unrelated', 400, 400, 10, 10)], update: [
    { ...highlight, x: 8 }, { ...bob, meta: { ai: false, extra: true } } as Shape,
  ] })
  t.mock.timers.tick(debounceMs)
  assert.equal(changes.length, 0)

  board.edit({ update: [{ ...bob, x: 82 }] })
  t.mock.timers.tick(10)
  board.edit({ remove: [pivot] })
  t.mock.timers.tick(10)
  assert.equal(changes.length, 0)
  t.mock.timers.tick(10)
  assert.equal(changes.length, 1)
  assert.deepEqual(changes[0].shapeIds, [bob.id])
  assert.deepEqual(changes[0].bounds, { x: 82, y: 75, w: 20, h: 20 })

  board.edit({ remove: [bob] })
  t.mock.timers.tick(debounceMs)
  assert.deepEqual(changes[1].shapeIds, [])
  assert.deepEqual(changes[1].bounds, changes[0].bounds)
})

test('keeps automatic additions near the original diagram over multiple edits', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const board = mockEditor(pivot, bob)
  const changes: DiagramSelection[] = []
  const sync = createDiagramSynchronizer(board.editor, selection, next => changes.push(next), { debounceMs })
  t.after(sync.dispose)

  board.edit({ add: [shape('attached', 85, 94, 4, 115)] })
  t.mock.timers.tick(debounceMs)
  assert.equal(changes.length, 1)
  board.edit({ add: [shape('drift', 85, 205, 4, 40)] })
  t.mock.timers.tick(debounceMs)
  assert.equal(changes.length, 1)
})

test('clears pending work after reselection, page changes, or disposal', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const board = mockEditor(pivot, bob)
  const changes: DiagramSelection[] = []
  const sync = createDiagramSynchronizer(board.editor, selection, next => changes.push(next), { debounceMs })

  board.edit({ update: [{ ...pivot, y: 14 }] })
  sync.updateSelection({ ...selection, shapeIds: [bob.id] })
  t.mock.timers.tick(debounceMs)
  assert.deepEqual(changes, [])

  board.edit({ update: [{ ...bob, y: 84 }] })
  board.switchPage('page:elsewhere')
  t.mock.timers.tick(debounceMs)
  assert.deepEqual(changes, [])

  board.switchPage('page:main')
  board.edit({ update: [{ ...bob, y: 99 }] })
  sync.dispose()
  t.mock.timers.tick(debounceMs)
  assert.deepEqual(changes, [])
})

test('only the newest capture or interpretation can apply after rapid revisions', () => {
  const gate = new LatestRequestGate()
  const first = gate.next()
  assert.equal(gate.isCurrent(first.revision), true)
  const second = gate.next()
  const third = gate.next()
  assert.equal(first.signal.aborted, true)
  assert.equal(second.signal.aborted, true)
  assert.equal(gate.isCurrent(first.revision), false)
  assert.equal(gate.isCurrent(second.revision), false)
  assert.equal(gate.isCurrent(third.revision), true)

  gate.cancel()
  assert.equal(third.signal.aborted, true)
  assert.equal(gate.isCurrent(third.revision), false)
  assert.ok(gate.next().revision > third.revision)
})

test('invalidates in-flight capture immediately on relevant ink, before the stroke debounce', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const board = mockEditor(pivot, bob)
  const gate = new LatestRequestGate()
  const request = gate.next()
  let notifications = 0
  const sync = createDiagramSynchronizer(board.editor, selection, () => notifications++, {
    debounceMs, onInvalidate: () => gate.cancel(),
  })
  t.after(sync.dispose)
  board.edit({ add: [shape('distant', 500, 500, 10, 10)] })
  assert.equal(gate.isCurrent(request.revision), true)
  board.inputs.isPointing = true
  board.edit({ add: [shape('new-link', 80, 98, 3, 61)] })
  assert.equal(gate.isCurrent(request.revision), false)
  assert.equal(request.signal.aborted, true)
  assert.equal(notifications, 0)
  board.inputs.isPointing = false
  t.mock.timers.tick(debounceMs)
  assert.equal(notifications, 1)
})

test('changes to a selected typed mass label trigger a new interpretation', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const label = shape('mass', 80, 78, 12, 10, 'text')
  const board = mockEditor(pivot, bob, label)
  let notifications = 0
  const sync = createDiagramSynchronizer(board.editor, { ...selection, shapeIds: [...selection.shapeIds, label.id] }, () => notifications++, { debounceMs })
  t.after(sync.dispose)
  board.edit({ update: [{ ...label, props: { ...label.props, text: '2 kg' } } as Shape] })
  t.mock.timers.tick(debounceMs)
  assert.equal(notifications, 1)
})

test('synchronous side effects cancel stale work before the deferred store listener flushes', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const board = mockEditor(pivot, bob)
  const gate = new LatestRequestGate()
  const request = gate.next()
  let notifications = 0
  const sync = createDiagramSynchronizer(board.editor, selection, () => notifications++, { debounceMs, onInvalidate: () => gate.cancel() })
  t.after(sync.dispose)
  board.edit({ update: [{ ...bob, x: 72 }], deferListener: true })
  assert.equal(request.signal.aborted, true)
  assert.equal(gate.isCurrent(request.revision), false)
  assert.equal(notifications, 0)
  board.flushListener()
  t.mock.timers.tick(debounceMs)
  assert.equal(notifications, 1)
})

test('a canceled attached stroke still settles the invalidated selection', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const board = mockEditor(pivot, bob)
  const changes: DiagramSelection[] = []
  const sync = createDiagramSynchronizer(board.editor, selection, value => changes.push(value), { debounceMs })
  t.after(sync.dispose)
  const contact = shape('canceled', 82, 90, 1, 1)
  const overlong = { ...contact, props: { w: 1, h: 800 } }
  board.inputs.isPointing = true
  board.edit({ add: [contact] })
  board.edit({ update: [overlong] })
  board.edit({ remove: [overlong] })
  board.inputs.isPointing = false
  t.mock.timers.tick(debounceMs)
  assert.equal(changes.length, 1)
  assert.deepEqual(new Set(changes[0].shapeIds), new Set(selection.shapeIds))
})


test('restored source IDs keep the original admission envelope instead of drifting after reload', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const restoredLink = shape('restored-link', 80, 96, 3, 110)
  const board = mockEditor(pivot, bob, restoredLink)
  const changes: DiagramSelection[] = []
  const restored = { ...selection, shapeIds: [...selection.shapeIds, restoredLink.id], bounds: { x: 10, y: 8, w: 80, h: 198 } }
  const sync = createDiagramSynchronizer(board.editor, restored, next => changes.push(next), {
    debounceMs, originalSourceIds: selection.shapeIds, referenceBounds: selection.bounds,
  })
  t.after(sync.dispose)
  board.edit({ add: [shape('drift-after-reload', 80, 207, 3, 40)] })
  t.mock.timers.tick(debounceMs)
  assert.equal(changes.length, 0)
  board.edit({ add: [shape('near-source', 96, 80, 8, 12)] })
  t.mock.timers.tick(debounceMs)
  assert.equal(changes.length, 1)
  assert.ok(changes[0].shapeIds.includes('shape:near-source'))
  assert.ok(!changes[0].shapeIds.includes('shape:drift-after-reload'))
})

test('erased mass labels can be replaced inside the original source envelope after reload', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const mass = shape('old-mass-label', 10, 170, 40, 12, 'line')
  const board = mockEditor(pivot, bob, mass), changes: DiagramSelection[] = []
  const original = { ...selection, shapeIds: [...selection.shapeIds, mass.id], bounds: { x: 0, y: 0, w: 100, h: 200 } }
  const sync = createDiagramSynchronizer(board.editor, original, next => changes.push(next), {
    debounceMs, originalSourceIds: original.shapeIds, referenceBounds: original.bounds,
  })
  t.after(sync.dispose)
  board.edit({ remove: [mass] })
  t.mock.timers.tick(debounceMs)
  assert.equal(changes[0].bounds.y + changes[0].bounds.h, 95)
  board.edit({ add: [shape('new-mass-label', 10, 170, 45, 12, 'line'), shape('unrelated-note', 400, 400, 30, 12)] })
  t.mock.timers.tick(debounceMs)
  assert.ok(changes[1].shapeIds.includes('shape:new-mass-label'))
  assert.ok(!changes[1].shapeIds.includes('shape:unrelated-note'))
})
