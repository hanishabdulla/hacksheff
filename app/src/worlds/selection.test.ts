import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  Box,
  Mat,
  Polyline2d,
  Rectangle2d,
  Vec,
  createShapeId,
  type Editor,
  type Geometry2d,
  type TLShape,
} from 'tldraw'
import { captureSelection, collectDiagramShapes, getLassoBounds } from './selection'

const lasso = [
  { x: -40, y: 60 },
  { x: 40, y: 60 },
  { x: 40, y: 80 },
  { x: -20, y: 80 },
  { x: -20, y: 140 },
  { x: -40, y: 140 },
]
const bounds = { x: -40, y: 60, w: 80, h: 80 }

function shapeFixture(id: string, geometry: Geometry2d, transform = Mat.Identity(), meta: TLShape['meta'] = {}) {
  return {
    shape: { id: createShapeId(id), type: 'draw', meta } as TLShape,
    geometry,
    transform,
  }
}

function editorFixture(
  shapes: ReturnType<typeof shapeFixture>[],
  children: Record<string, TLShape[]> = {},
  hidden: TLShape[] = [],
) {
  const byId = new Map(shapes.map((entry) => [entry.shape.id, entry]))
  const exportCalls: Parameters<Editor['toImage']>[] = []
  const editor = {
    getCurrentPageShapeIds: () => new Set(byId.keys()),
    getCurrentPageShapes: () => shapes.map(({ shape }) => shape),
    getShape: (id: TLShape['id']) => byId.get(id)?.shape,
    isShapeHidden: (shape: TLShape) => hidden.includes(shape),
    getSortedChildIdsForParent: (id: TLShape['id']) => children[id]?.map((shape) => shape.id) ?? [],
    getShapeAncestors: (shape: TLShape) =>
      shapes.filter((entry) => children[entry.shape.id]?.includes(shape)).map((entry) => entry.shape),
    getShapeMaskedPageBounds: (shape: TLShape) => {
      const entry = byId.get(shape.id)!
      return entry.geometry.transform(entry.transform).bounds
    },
    getShapeGeometry: (shape: TLShape) => byId.get(shape.id)!.geometry,
    getShapePageTransform: (shape: TLShape) => byId.get(shape.id)!.transform,
    toImage: async (...args: Parameters<Editor['toImage']>) => {
      exportCalls.push(args)
      return { blob: new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' }) }
    },
  } as unknown as Editor
  return { editor, exportCalls }
}

test('lasso bounds preserve the exact page origin and crop dimensions at any valid zoom', () => {
  assert.deepEqual(getLassoBounds(lasso, 1), bounds)
  assert.deepEqual(getLassoBounds([...lasso].reverse(), 2.5), bounds)
  assert.equal(getLassoBounds(lasso, 0.01), null)
})

test('lasso rejects taps, tiny loops and collinear points', () => {
  assert.equal(getLassoBounds([lasso[0]], 1), null)
  assert.equal(getLassoBounds(new Box(3, 7, 5, 5).corners, 1), null)
  assert.equal(getLassoBounds([{ x: 0, y: 0 }, { x: 50, y: 50 }, { x: 100, y: 100 }], 1), null)
})

test('lasso finds crossing paths and rotated geometry while respecting the concave boundary', () => {
  const crossing = shapeFixture(
    'crossing',
    new Polyline2d({ points: [new Vec(-60, 0), new Vec(60, 0)] }),
    Mat.Translate(0, 70),
  )
  const localLine = new Polyline2d({ points: [new Vec(-20, 0), new Vec(20, 0)] })
  const rotated = shapeFixture('rotated', localLine, Mat.Translate(-30, 110).rotate(Math.PI / 2))
  const outside = shapeFixture(
    'concavity',
    new Rectangle2d({ width: 5, height: 5, isFilled: true }),
    Mat.Translate(10, 100),
  )
  const { editor } = editorFixture([crossing, rotated, outside])

  assert.deepEqual(collectDiagramShapes(editor, lasso), [crossing.shape.id, rotated.shape.id])
  assert.deepEqual(collectDiagramShapes(editor, bounds), [crossing.shape.id, rotated.shape.id, outside.shape.id])
})

test('capture exports unique current student IDs at the exact page-space crop', async () => {
  const geometry = new Rectangle2d({ width: 5, height: 5, isFilled: true })
  const transform = Mat.Translate(-30, 70)
  const student = shapeFixture('student', geometry, transform)
  const annotation = shapeFixture('annotation', geometry, transform, { ai: true })
  const nestedAnnotation = shapeFixture('nested-annotation', geometry, transform)
  const container = shapeFixture('container', geometry, transform)
  const hidden = shapeFixture('hidden', geometry, transform)
  const { editor, exportCalls } = editorFixture(
    [student, annotation, nestedAnnotation, container, hidden],
    { [annotation.shape.id]: [nestedAnnotation.shape], [container.shape.id]: [student.shape] },
    [hidden.shape],
  )

  assert.deepEqual(collectDiagramShapes(editor, lasso), [student.shape.id])
  const selected = {
    shapeIds: [student.shape.id, student.shape.id, annotation.shape.id, nestedAnnotation.shape.id,
      container.shape.id, hidden.shape.id, createShapeId('deleted')],
    bounds,
    imageDataUrl: '',
  }
  const captured = await captureSelection(editor, selected)
  assert.deepEqual(captured, {
    shapeIds: [student.shape.id],
    bounds,
    imageDataUrl: 'data:image/png;base64,iVBORw==',
  })
  assert.equal(exportCalls.length, 1)
  const [[ids, options]] = exportCalls
  assert.deepEqual(ids, [student.shape.id])
  assert.deepEqual(options?.bounds, new Box(bounds.x, bounds.y, bounds.w, bounds.h))
  assert.equal(options?.padding, 0)
  assert.equal(options?.format, 'png')
})

test('capture never falls back to whole-notebook export for an empty or invalid selection', async () => {
  const { editor, exportCalls } = editorFixture([])
  await assert.rejects(captureSelection(editor, { shapeIds: [], bounds, imageDataUrl: '' }), /some of your drawing/)
  await assert.rejects(
    captureSelection(editor, { shapeIds: [], bounds: { ...bounds, w: 0 }, imageDataUrl: '' }),
    /larger area/,
  )
  assert.equal(exportCalls.length, 0)
})

test('generated attachments and widgets never contaminate a neighbouring student source crop', async () => {
  const geometry = new Rectangle2d({ width: 5, height: 5, isFilled: true }), transform = Mat.Translate(-30, 70)
  const student = shapeFixture('student', geometry, transform)
  const model = shapeFixture('model', geometry, transform), widget = shapeFixture('widget', geometry, transform)
  model.shape = { ...model.shape, type: 'attachment' } as TLShape
  widget.shape = { ...widget.shape, type: 'widget' } as TLShape
  const { editor, exportCalls } = editorFixture([student, model, widget])
  assert.deepEqual(collectDiagramShapes(editor, lasso), [student.shape.id])
  await captureSelection(editor, { shapeIds: [student.shape.id, model.shape.id, widget.shape.id], bounds, imageDataUrl: '' })
  assert.deepEqual(exportCalls[0][0], [student.shape.id])
})

test('capture recovers when notebook asset export never settles', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const student = shapeFixture('student', new Rectangle2d({ width: 5, height: 5, isFilled: true }))
  const { editor } = editorFixture([student])
  editor.toImage = () => new Promise(() => {})
  const pending = captureSelection(editor, { shapeIds: [student.shape.id], bounds, imageDataUrl: '' })
  const rejection = assert.rejects(pending, /capture took too long/)
  t.mock.timers.tick(12_000)
  await rejection
})
