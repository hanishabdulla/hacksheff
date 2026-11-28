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
  const editor = {
    inputs,
    getCurrentPageId: () => page,
    getShape: (id: string) => shapes.get(id),
    isShapeInPage: (record: Shape, pageId: string) => record.parentId === pageId,
    getShapePageBounds: ({ x, y, props: { w, h } }: Shape) => ({ x, y, w, h }),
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
    edit({ add = [], update = [], remove = [] }: { add?: Shape[]; update?: Shape[]; remove?: Shape[] }) {
      const changes: Changes = { added: {}, updated: {}, removed: {} }
      for (const record of add) {
        shapes.set(record.id, record)
        changes.added[record.id] = record as unknown as TLRecord
      }
      for (const record of update) {
        changes.updated[record.id] = [shapes.get(record.id), record] as unknown as [TLRecord, TLRecord]
        shapes.set(record.id, record)
      }
      for (const record of remove) {
        shapes.delete(record.id)
        changes.removed[record.id] = record as unknown as TLRecord
      }
      listener?.({ changes })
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
