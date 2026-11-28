import { useRef, useState } from 'react'
import {
  BaseBoxShapeUtil,
  HTMLContainer,
  T,
  useEditor,
  useValue,
  type TLShape,
  type RecordProps,
} from 'tldraw'
import {
  Expand,
  LockKeyhole,
  LockKeyholeOpen,
  Trash2,
  Box,
  LoaderCircle,
  AlertCircle,
} from 'lucide-react'

declare module 'tldraw' {
  export interface TLGlobalShapePropsMap {
    attachment: {
      w: number
      h: number
      title: string
      mode: 'simulation' | 'inspection'
      preview: string
      scene: string
      sourceIds: string
      status: 'ready' | 'pending'
      assets: string
    }
  }
}
export type AttachmentShape = TLShape<'attachment'>
export interface AttachmentOpenDetail {
  id: AttachmentShape['id']
  bounds: { x: number; y: number; width: number; height: number }
}
export class AttachmentShapeUtil extends BaseBoxShapeUtil<AttachmentShape> {
  static override type = 'attachment' as const
  static override props: RecordProps<AttachmentShape> = {
    w: T.number,
    h: T.number,
    title: T.string,
    mode: T.literalEnum('simulation', 'inspection'),
    preview: T.string,
    scene: T.string,
    sourceIds: T.string,
    status: T.literalEnum('ready', 'pending'),
    assets: T.string,
  }
  getDefaultProps(): AttachmentShape['props'] {
    return {
      w: 240,
      h: 280,
      title: '3D attachment',
      mode: 'inspection',
      preview: '',
      scene: '',
      sourceIds: '[]',
      status: 'pending',
      assets: '[]',
    }
  }
  toSvg(shape: AttachmentShape) {
    return (
      <image
        href={shape.props.preview}
        width={shape.props.w}
        height={shape.props.h - 22}
        preserveAspectRatio="xMidYMid meet"
      />
    )
  }
  component(shape: AttachmentShape) {
    return <Attachment shape={shape} />
  }
  getIndicatorPath(shape: AttachmentShape) {
    const path = new Path2D()
    path.rect(0, 0, shape.props.w, shape.props.h)
    return path
  }
  indicator(shape: AttachmentShape) {
    return <rect width={shape.props.w} height={shape.props.h} rx={4} />
  }
}
function Attachment({ shape }: { shape: AttachmentShape }) {
  const editor = useEditor()
  const selectable = useValue(
    'attachment interaction',
    () => editor.getCurrentToolId() === 'select',
    [editor]
  )
  const locked = useValue('attachment pin', () => !!editor.getShape(shape.id)?.isLocked, [
    editor,
    shape.id,
  ])
  const synchronization = useValue(
    'attachment synchronization',
    () =>
      editor.getShape(shape.id)?.meta.chalkSync as
        { status?: string; error?: string } | undefined,
    [editor, shape.id]
  )
  const zoom = useValue('attachment zoom', () => editor.getZoomLevel(), [editor])
  const host = useRef<HTMLDivElement>(null)
  const gesture = useRef<{
    x: number
    y: number
    timer: ReturnType<typeof setTimeout> | null
    opened: boolean
  } | null>(null)
  const [pressing, setPressing] = useState(false)
  const cancel = () => {
    if (gesture.current?.timer) clearTimeout(gesture.current.timer)
    setPressing(false)
  }
  const open = () => {
    if (!host.current) return
    const r = host.current.getBoundingClientRect()
    window.dispatchEvent(
      new CustomEvent<AttachmentOpenDetail>('chalk-open-attachment', {
        detail: { id: shape.id, bounds: { x: r.x, y: r.y, width: r.width, height: r.height } },
      })
    )
  }
  return (
    <HTMLContainer
      style={{ width: shape.props.w, height: shape.props.h, pointerEvents: 'none' }}
    >
      <div
        ref={host}
        className={`notebook-attachment ${pressing ? 'is-pressing' : ''}`}
        style={{ pointerEvents: selectable ? 'all' : 'none' }}
        onPointerDown={(e) => {
          if (!selectable || e.pointerType === 'pen') return
          gesture.current = { x: e.clientX, y: e.clientY, timer: null, opened: false }
          if (e.pointerType === 'touch') {
            setPressing(true)
            gesture.current.timer = setTimeout(() => {
              if (gesture.current) {
                gesture.current.opened = true
                setPressing(false)
                open()
              }
            }, 550)
          }
        }}
        onPointerMove={(e) => {
          if (
            gesture.current &&
            Math.hypot(e.clientX - gesture.current.x, e.clientY - gesture.current.y) > 7
          )
            cancel()
        }}
        onPointerCancel={() => {
          cancel()
          gesture.current = null
        }}
        onPointerUp={(e) => {
          const g = gesture.current
          cancel()
          gesture.current = null
          if (
            g &&
            !g.opened &&
            e.pointerType === 'mouse' &&
            Math.hypot(e.clientX - g.x, e.clientY - g.y) < 6
          )
            open()
        }}
        onContextMenu={(e) => {
          if (selectable) e.preventDefault()
        }}
      >
        {shape.props.preview ? (
          <img src={shape.props.preview} draggable={false} alt={shape.props.title} />
        ) : (
          <div className="attachment-empty">
            <Box size={44} />
            <span>
              {shape.props.mode === 'simulation'
                ? 'Creating model preview…'
                : 'Model awaiting connection'}
            </span>
          </div>
        )}
        <div
          className="attachment-tools"
          style={{ transform: `scale(${1 / zoom})`, transformOrigin: 'top right' }}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <button aria-label={`Open ${shape.props.title}`} onClick={open}>
            <Expand size={16} />
          </button>
          <button
            aria-label={locked ? 'Unpin attachment' : 'Pin attachment'}
            aria-pressed={locked}
            onClick={() =>
              editor.updateShape({ id: shape.id, type: 'attachment', isLocked: !locked })
            }
          >
            {locked ? <LockKeyhole size={16} /> : <LockKeyholeOpen size={16} />}
          </button>
          <button
            aria-label="Delete attachment"
            onClick={() => {
              editor.updateShape({ id: shape.id, type: 'attachment', isLocked: false })
              editor.deleteShape(shape.id)
            }}
          >
            <Trash2 size={16} />
          </button>
        </div>
        <div
          className="attachment-caption"
          title={synchronization?.error || undefined}
          role="status"
        >
          {['waiting', 'syncing', 'preview'].includes(synchronization?.status || '') && (
            <LoaderCircle className="spin" size={11} aria-label="Syncing model" />
          )}
          {synchronization?.status === 'error' && (
            <AlertCircle size={11} aria-label="Model update needs attention" />
          )}
          {(() => {
            if (shape.props.assets && shape.props.assets !== '[]') {
              try {
                const list = JSON.parse(shape.props.assets)
                if (Array.isArray(list) && list.length > 0) {
                  return list.length > 1 || shape.props.mode === 'simulation'
                    ? '3D assembly · Pearce'
                    : '3D model · Pearce'
                }
              } catch {
                /* Ignore malformed metadata */
              }
            }
            return shape.props.mode === 'simulation'
              ? 'Interactive simulation'
              : 'Inspect with Pearce'
          })()}
          {locked && <LockKeyhole size={11} />}
        </div>
      </div>
    </HTMLContainer>
  )
}
