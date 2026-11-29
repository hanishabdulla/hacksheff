import { useEffect, useRef, useState, type SyntheticEvent } from 'react'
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
    pointerId: number
    pointerType: string
    x: number
    y: number
    startedAt: number
    timer: ReturnType<typeof setTimeout> | null
    opened: boolean
    cleanup: (() => void) | null
  } | null>(null)
  const [pressing, setPressing] = useState(false)

  const clearGesture = () => {
    const g = gesture.current
    if (!g) return
    if (g.timer) clearTimeout(g.timer)
    g.cleanup?.()
    gesture.current = null
    setPressing(false)
  }

  useEffect(() => clearGesture, [])

  const open = () => {
    if (!host.current) return
    editor.cancel()
    editor.complete()
    const r = host.current.getBoundingClientRect()
    window.dispatchEvent(
      new CustomEvent<AttachmentOpenDetail>('chalk-open-attachment', {
        detail: { id: shape.id, bounds: { x: r.x, y: r.y, width: r.width, height: r.height } },
      })
    )
  }

  // tldraw's canvas handler calls preventDefault() on bubbling touchend events, which suppresses
  // click events on WebKit/iPadOS for both touch and Apple Pencil. Mark tool controls as handled.
  const markToolEvent = (e: SyntheticEvent) => {
    editor.markEventAsHandled(e.nativeEvent)
    e.stopPropagation()
  }

  return (
    <HTMLContainer
      style={{ width: shape.props.w, height: shape.props.h, pointerEvents: 'none' }}
    >
      <div
        ref={host}
        className={`notebook-attachment ${pressing ? 'is-pressing' : ''}`}
        style={{
          pointerEvents: 'all',
          touchAction: selectable ? 'none' : 'pan-y',
          cursor: selectable ? 'grab' : 'default',
        }}
        onPointerDown={(e) => {
          if (!e.isPrimary || e.button !== 0) return
          // In non-select modes (e.g. default draw mode), keep pen and mouse free to draw on the
          // page, while allowing a quick finger tap on the 3D card to open it without blocking
          // native vertical scrolling.
          if (!selectable) {
            if (e.pointerType !== 'touch') return
            editor.markEventAsHandled(e.nativeEvent)
            e.stopPropagation()
          }
          clearGesture()
          const pointerId = e.pointerId
          const pointerType = e.pointerType
          const startX = e.clientX
          const startY = e.clientY
          const startedAt = performance.now()

          const startShape = editor.getShape(shape.id)
          const startShapeX = startShape?.x ?? 0
          const startShapeY = startShape?.y ?? 0
          const shapeMoved = () => {
            const cur = editor.getShape(shape.id)
            return !!cur && Math.hypot(cur.x - startShapeX, cur.y - startShapeY) > 4
          }

          // Listen on window (capture) because tldraw calls setPointerCapture on .tl-canvas in
          // select mode, which redirects subsequent pointermove/up/cancel away from this element.
          const onMove = (ev: PointerEvent) => {
            const g = gesture.current
            if (!g || ev.pointerId !== g.pointerId) return
            if (Math.hypot(ev.clientX - g.x, ev.clientY - g.y) > 7 || shapeMoved()) {
              clearGesture()
            }
          }
          const onUp = (ev: PointerEvent) => {
            const g = gesture.current
            if (!g || ev.pointerId !== g.pointerId) return
            const moved = Math.hypot(ev.clientX - g.x, ev.clientY - g.y)
            const elapsed = performance.now() - g.startedAt
            const alreadyOpened = g.opened
            const dragged = shapeMoved()
            clearGesture()
            if (!alreadyOpened && !dragged && moved < 7 && elapsed < 450) {
              open()
            }
          }
          const onCancel = (ev: PointerEvent) => {
            if (gesture.current?.pointerId === ev.pointerId) clearGesture()
          }
          const cleanup = () => {
            window.removeEventListener('pointermove', onMove, true)
            window.removeEventListener('pointerup', onUp, true)
            window.removeEventListener('pointercancel', onCancel, true)
          }
          window.addEventListener('pointermove', onMove, true)
          window.addEventListener('pointerup', onUp, true)
          window.addEventListener('pointercancel', onCancel, true)

          const entry = {
            pointerId,
            pointerType,
            x: startX,
            y: startY,
            startedAt,
            timer: null as ReturnType<typeof setTimeout> | null,
            opened: false,
            cleanup,
          }
          gesture.current = entry

          if (selectable && pointerType === 'touch') {
            setPressing(true)
            entry.timer = setTimeout(() => {
              if (gesture.current !== entry) return
              // Note: tldraw's PointingShape enters select.translating at 500ms even for a
              // stationary touch hold, so check actual displacement rather than tool state.
              if (shapeMoved()) {
                clearGesture()
                return
              }
              entry.opened = true
              clearGesture()
              open()
            }, 550)
          }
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
          onPointerDown={markToolEvent}
          onPointerUp={markToolEvent}
          onTouchStart={markToolEvent}
          onTouchEnd={markToolEvent}
        >
          <button data-lesson-attachment={shape.id} aria-label={`Open ${shape.props.title}`} onClick={open}>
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
          {synchronization?.status === 'paused' && <span aria-label="Model update paused" title="Waiting for connectivity or demo access">Update pending · </span>}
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
