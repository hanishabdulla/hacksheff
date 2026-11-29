import { Box, type Editor, type TLShape, type TLShapeId, type VecLike } from 'tldraw'
import { arrayBufferToBase64 } from '../ai/audioEngine'
import type { SelectedDiagram as DiagramSelection } from './contracts'

export type { SelectedDiagram as DiagramSelection } from './contracts'

type Bounds = DiagramSelection['bounds']

const MIN_LASSO_AREA = 64
const MIN_LASSO_SIDE = 4
const MAX_CAPTURE_SIZE = 1280

export function getLassoBounds(points: VecLike[], zoom: number): Bounds | null {
  if (points.length < 3 || !Number.isFinite(zoom) || zoom <= 0) return null

  const bounds = Box.FromPoints(points)
  if (bounds.w * zoom < MIN_LASSO_SIDE || bounds.h * zoom < MIN_LASSO_SIDE) return null

  // Shift to the first point to avoid precision loss far from the page origin.
  const origin = points[0]
  let doubleArea = 0
  for (let i = 1; i < points.length - 1; i++) {
    const a = points[i]
    const b = points[i + 1]
    doubleArea += (a.x - origin.x) * (b.y - origin.y) - (a.y - origin.y) * (b.x - origin.x)
  }
  if (Math.abs(doubleArea) * zoom ** 2 < 2 * MIN_LASSO_AREA) return null

  return { x: bounds.x, y: bounds.y, w: bounds.w, h: bounds.h }
}

function isStudentShape(editor: Editor, shape: TLShape) {
  // Exporting a container also exports every child, including unrelated ink and annotations.
  return (
    !shape.meta.ai &&
    shape.type !== 'attachment' &&
    shape.type !== 'widget' &&
    shape.type !== 'group' &&
    !editor.isShapeHidden(shape) &&
    editor.getSortedChildIdsForParent(shape.id).length === 0 &&
    !editor.getShapeAncestors(shape).some((ancestor) => ancestor.meta.ai || ancestor.type === 'attachment' || ancestor.type === 'widget')
  )
}

/** Find student shapes that overlap page-space lasso points or a previously captured region. */
export function collectDiagramShapes(editor: Editor, region: VecLike[] | Bounds): string[] {
  const polygon = Array.isArray(region)
    ? region
    : new Box(region.x, region.y, region.w, region.h).corners
  if (polygon.length < 3) return []

  const bounds = Box.FromPoints(polygon)
  return editor.getCurrentPageShapes().filter((shape) => {
    if (!isStudentShape(editor, shape)) return false
    const shapeBounds = editor.getShapeMaskedPageBounds(shape)
    if (!shapeBounds || !Box.Collides(bounds, shapeBounds)) return false

    // tldraw tests transformed vertices, filled interiors, and paths crossing the polygon.
    return editor.getShapeGeometry(shape)
      .transform(editor.getShapePageTransform(shape))
      .overlapsPolygon(polygon)
  }).map((shape) => shape.id)
}

/** Capture the listed shapes at the exact page bounds supplied by the caller. */
export async function captureSelection(
  editor: Editor,
  selection: DiagramSelection,
): Promise<DiagramSelection> {
  const { x, y, w, h } = selection.bounds
  if (![x, y, w, h].every(Number.isFinite) || w <= 0 || h <= 0) {
    throw new Error('Circle a larger area of the notebook to explore it.')
  }

  const pageShapeIds = editor.getCurrentPageShapeIds()
  const ids = [...new Set(selection.shapeIds)].filter((id): id is TLShapeId => {
    const shapeId = id as TLShapeId
    if (!pageShapeIds.has(shapeId)) return false
    const shape = editor.getShape(shapeId)
    return shape !== undefined && isStudentShape(editor, shape)
  })
  // An empty ID list instructs tldraw to export the whole page.
  if (ids.length === 0) throw new Error('Circle some of your drawing to explore it.')

  const exportImage = editor.toImage(ids, {
    format: 'png',
    bounds: new Box(x, y, w, h),
    padding: 0,
    background: true,
    pixelRatio: 1,
    scale: Math.min(2, MAX_CAPTURE_SIZE / Math.max(w, h)),
  })
  let timeout: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<never>((_, reject) => {
    timeout = setTimeout(() => reject(new Error('The drawing capture took too long. Try again when notebook assets finish loading.')), 12_000)
  })
  let result: Awaited<typeof exportImage>
  try { result = await Promise.race([exportImage, deadline]) }
  finally { clearTimeout(timeout) }
  const { blob } = result
  if (blob.size === 0) throw new Error('The diagram capture was empty.')

  return {
    shapeIds: ids,
    bounds: selection.bounds,
    imageDataUrl: `data:${blob.type};base64,${arrayBufferToBase64(await blob.arrayBuffer())}`,
  }
}

/** A thin, mostly horizontal swipe is a temporary text-selection region. */
export function getTextSwipeBounds(points: VecLike[], zoom: number): Bounds | null {
  if (points.length < 3 || zoom <= 0) return null
  const b = Box.FromPoints(points)
  const first=points[0], last=points[points.length-1]
  if (b.w*zoom < 36 || b.h*zoom > 18 || Math.abs(last.x-first.x)*zoom < 28) return null
  const pad=10/zoom
  return {x:b.x-pad,y:b.y-pad,w:b.w+pad*2,h:Math.max(b.h,1)+pad*2}
}
