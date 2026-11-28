import { Box, createShapeId, toRichText, type Editor, type IndexKey } from 'tldraw'

/** An explicit sample drawing, placed alongside existing notes without clearing them. */
export function loadPendulumSketch(editor: Editor) {
  const bounds = editor.getCurrentPageShapes().map(s => editor.getShapePageBounds(s)).filter(Boolean)
  const x = bounds.length ? Math.max(...bounds.map(b => b!.maxX)) + 100 : editor.getViewportPageBounds().x + 160
  const y = editor.getViewportPageBounds().y + 150
  const common = { color: 'black' as const, size: 'm' as const, dash: 'draw' as const }
  editor.run(() => {
    editor.createShape({ id: createShapeId(), type: 'line', x, y, props: { ...common, points: {
      a: { id: 'a', index: 'a1' as IndexKey, x: 0, y: 0 }, b: { id: 'b', index: 'a2' as IndexKey, x: 180, y: 0 },
    } } })
    editor.createShape({ id: createShapeId(), type: 'line', x: x + 90, y, props: { ...common, points: {
      a: { id: 'a', index: 'a1' as IndexKey, x: 0, y: 0 }, b: { id: 'b', index: 'a2' as IndexKey, x: 100, y: 210 },
    } } })
    editor.createShape({ id: createShapeId(), type: 'geo', x: x + 165, y: y + 188,
      props: { ...common, geo: 'ellipse', w: 50, h: 50, fill: 'none' } })
    editor.createShape({ id: createShapeId(), type: 'text', x: x + 220, y: y + 198,
      props: { richText: toRichText('m'), font: 'draw', size: 'm', color: 'blue' } })
  })
  editor.zoomToBounds(new Box(x - 80, y - 75, 440, 430), { inset: 90, animation: { duration: 400 } })
}
