import { BaseBoxShapeUtil, SVGContainer, T, type RecordProps, type TLShape } from 'tldraw'
import { pathData, pathLength, type PenPath } from './handwriting'

declare module 'tldraw' {
  export interface TLGlobalShapePropsMap {
    'chalk-mark': { w: number; h: number; paths: string; color: string; width: number; progress: number }
  }
}
export type ChalkMarkShape = TLShape<'chalk-mark'>
function strokes(shape: ChalkMarkShape, glowing = false) {
  let paths: PenPath[] = []
  try { paths = JSON.parse(shape.props.paths) } catch { return null }
  if (!Array.isArray(paths) || paths.length > 1600 || paths.some(p => !Array.isArray(p) || p.length > 1024 || p.some(point => !Array.isArray(point) || point.length !== 2 || point.some(n => !Number.isFinite(n))))) return null
  if (['underline', 'highlight', 'arrow'].includes(String(shape.meta.markKind))) paths = paths.map(p => p.length > 1 ? [p[0], p[p.length - 1]] : p)
  if (shape.meta.markKind === 'box') paths = [[[3, 3], [shape.props.w - 3, 3], [shape.props.w - 3, shape.props.h - 3], [3, shape.props.h - 3], [3, 3]]]
  if (shape.meta.markKind === 'circle') {
    const rx = (shape.props.w - 6) / 2, ry = (shape.props.h - 6) / 2
    paths = [Array.from({ length: 81 }, (_, i) => {
      const t = i / 80 * Math.PI * 2
      return [3 + rx + Math.cos(t) * rx * (1 + Math.sin(3 * t + .4) * .008), 3 + ry + Math.sin(t) * ry * (1 + Math.cos(4 * t + .8) * .008)]
    })]
  }
  const lengths = paths.map(pathLength), total = lengths.reduce((a, b) => a + b, 0)
  let remaining = total * Math.max(0, Math.min(1, shape.props.progress))
  return <g style={glowing ? { filter: `drop-shadow(0 0 2px ${shape.props.color}66) drop-shadow(0 0 4px ${shape.props.color}33)` } : undefined} fill="none" stroke={shape.props.color} strokeWidth={shape.props.width} strokeLinecap="round" strokeLinejoin="round">
    {paths.map((path, i) => {
      const visible = Math.max(0, Math.min(lengths[i], remaining))
      remaining -= lengths[i]
      return <path key={i} d={pathData(path)} pathLength={Math.max(.01, lengths[i])} strokeWidth={shape.meta.markKind === 'highlight' ? Math.max(16, shape.props.width) : shape.meta.markKind === 'note' ? Math.max(1.8, shape.props.width * 1.28) : Math.max(3.5, shape.props.width)}
        strokeDasharray={`${visible} ${Math.max(.01, lengths[i]) + 1}`} visibility={visible > 0 ? 'visible' : 'hidden'} />
    })}
  </g>
}
export class ChalkMarkShapeUtil extends BaseBoxShapeUtil<ChalkMarkShape> {
  static override type = 'chalk-mark' as const
  static override props: RecordProps<ChalkMarkShape> = {
    w: T.number, h: T.number, paths: T.string, color: T.string, width: T.number, progress: T.number,
  }
  getDefaultProps() { return { w: 1, h: 1, paths: '[]', color: '#c87838', width: 2, progress: 1 } }
  override canResize() { return false }
  override canEdit() { return false }
  override canBind() { return false }
  override hideSelectionBoundsBg() { return true }
  override hideSelectionBoundsFg() { return true }
  component(shape: ChalkMarkShape) {
    return <SVGContainer style={{ pointerEvents: 'none', overflow: 'visible' }} data-chalk-mark={shape.id}>
      {strokes(shape, true)}
    </SVGContainer>
  }
  toSvg(shape: ChalkMarkShape) { return strokes(shape) }
  getIndicatorPath() { return new Path2D() }
  indicator() { return null }
}
