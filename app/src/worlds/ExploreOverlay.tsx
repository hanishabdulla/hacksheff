import { HoldToTalk } from '../ai/HoldToTalk'
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import {
  Mic,
  Send,
  Square,
  X,
  Keyboard,
  Box as BoxIcon,
  Play,
  MessageCircle,
  LoaderCircle,
  Volume2,
} from 'lucide-react'
import { Box, useValue, type Editor, type TLPageId, type TLShapeId, type VecLike } from 'tldraw'
import {
  captureSelection,
  collectDiagramShapes,
  getLassoBounds,
  getTextSwipeBounds,
  type DiagramSelection,
} from './selection'
import './explore.css'

export interface ExploreOverlayProps {
  editor: Editor
  active: boolean
  selection: DiagramSelection | null
  onSelection: (selection: DiagramSelection) => void
  onActiveChange: (active: boolean) => void
  onPrompt: (text: string) => void
  onRecordStart: () => void
  onRecordEnd: () => void
  onRecordCancel?: () => void
  recording: boolean
  busy: boolean
  message?: string
  disabled?: boolean
  compact?: boolean
  onDismiss?: () => void
  speaking?: boolean
}

type Bounds = DiagramSelection['bounds']
type OverlayPointerEvent = ReactPointerEvent<HTMLElement>

interface LassoStroke {
  id: number
  kind: string
  target: HTMLElement
  points: VecLike[]
}

const CARD_MARGIN = 12
const HOLD_TIME = 250
const SAMPLE_DISTANCE = 3

function sameBounds(a: Bounds | null | undefined, b: Bounds | null | undefined) {
  return Boolean(a && b && a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h)
}

function releasePointer(target: HTMLElement, pointerId: number) {
  if (target.hasPointerCapture(pointerId)) target.releasePointerCapture(pointerId)
}

export function ExploreOverlay({
  editor,
  active,
  selection,
  onSelection,
  onActiveChange,
  disabled,
  onDismiss,
  ...promptProps
}: ExploreOverlayProps) {
  const stroke = useRef<LassoStroke | null>(null)
  const pendingCapture = useRef<symbol | null>(null)
  const [draft, setDraft] = useState<VecLike[] | null>(null)
  const [outline, setOutline] = useState<{
    pageId: TLPageId
    bounds: Bounds
    points: VecLike[]
  } | null>(null)
  const [dismissed, setDismissed] = useState<Bounds | null>(null)
  const [notice, setNotice] = useState('')
  const [capturing, setCapturing] = useState(false)
  const pageId = useValue('Explore page', () => editor.getCurrentPageId(), [editor])
  const view = useValue(
    'Explore projection',
    () => {
      const viewport = editor.getViewportScreenBounds()
      const bounds = selection?.bounds
      const ownOutline = outline && sameBounds(outline.bounds, bounds) ? outline : null
      const onPage = ownOutline
        ? ownOutline.pageId === pageId
        : selection?.shapeIds.some((id) => editor.getCurrentPageShapeIds().has(id as TLShapeId))
      const showSelection = !active && bounds && onPage && !sameBounds(dismissed, bounds)
      const points = active
        ? draft
        : showSelection &&
          (ownOutline?.points ?? new Box(bounds.x, bounds.y, bounds.w, bounds.h).corners)

      return {
        width: viewport.w,
        height: Math.max(180, viewport.h - 48), // Keep the prompt clear of the drawing toolbar.
        points: points ? points.map((point) => editor.pageToViewport(point)) : [],
        anchor: showSelection
          ? editor.pageToViewport({
              x: bounds.x + bounds.w,
              y: bounds.y + bounds.h,
            })
          : null,
      }
    },
    [editor, pageId, active, draft, outline, selection, dismissed]
  )

  const endStroke = () => {
    const current = stroke.current
    stroke.current = null
    if (current) releasePointer(current.target, current.id)
  }

  useLayoutEffect(() => {
    setNotice('')
    setDraft(null)
    setCapturing(false)
    return () => {
      endStroke()
      pendingCapture.current = null
    }
  }, [active, disabled, editor, pageId])

  const cancelExplore = useEffectEvent(() => onActiveChange(false))
  const cancelStrokeOnBlur = useEffectEvent(() => {
    if (!stroke.current) return
    endStroke()
    setDraft(null)
  })
  useEffect(() => {
    if (!active || disabled) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') cancelExplore()
    }
    const onBlur = () => cancelStrokeOnBlur()
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('blur', onBlur)
    }
  }, [active, disabled])

  const pointerDown = (event: OverlayPointerEvent) => {
    if (!event.isPrimary || event.button !== 0 || pendingCapture.current) return
    const current = stroke.current
    // A palm can touch first. Let Pencil take over that touch stroke.
    if (current) {
      if (event.pointerType !== 'pen' || current.kind !== 'touch') return
      endStroke()
    }

    event.preventDefault()
    event.stopPropagation()
    const target = event.currentTarget
    target.setPointerCapture(event.pointerId)
    const points = [editor.screenToPage({ x: event.clientX, y: event.clientY })]
    stroke.current = { id: event.pointerId, kind: event.pointerType, target, points }
    setNotice('')
    setDraft(points)
  }

  const pointerMove = (event: OverlayPointerEvent) => {
    const current = stroke.current
    if (!current || current.id !== event.pointerId) return
    const point = editor.screenToPage({ x: event.clientX, y: event.clientY })
    const last = current.points[current.points.length - 1]
    if (Math.hypot(point.x - last.x, point.y - last.y) * editor.getZoomLevel() < SAMPLE_DISTANCE)
      return
    current.points = [...current.points, point]
    setDraft(current.points)
  }

  const pointerCancel = (event: OverlayPointerEvent) => {
    if (stroke.current?.id !== event.pointerId) return
    endStroke()
    setDraft(null)
  }

  const pointerUp = async (event: OverlayPointerEvent) => {
    const current = stroke.current
    if (!current || current.id !== event.pointerId) return
    const points = [...current.points, editor.screenToPage({ x: event.clientX, y: event.clientY })]
    endStroke()

    const swipe = getTextSwipeBounds(points, editor.getZoomLevel())
    const bounds = getLassoBounds(points, editor.getZoomLevel()) || swipe
    if (!bounds) {
      setDraft(null)
      setNotice('Draw a larger loop around your diagram.')
      return
    }

    const shapeIds = collectDiagramShapes(editor, swipe || points)
    if (shapeIds.length === 0) {
      setDraft(null)
      setNotice('No drawing inside that loop. Try circling part of your diagram.')
      return
    }

    const request = Symbol()
    pendingCapture.current = request
    setCapturing(true)
    setDraft(points)
    let captured: DiagramSelection
    try {
      captured = await captureSelection(editor, { shapeIds, bounds, imageDataUrl: '' })
    } catch {
      if (pendingCapture.current !== request) return
      pendingCapture.current = null
      setCapturing(false)
      setDraft(null)
      setNotice('Couldn’t capture the diagram. Try circling it again.')
      return
    }

    if (pendingCapture.current !== request || editor.getCurrentPageId() !== pageId) return
    pendingCapture.current = null
    setCapturing(false)
    setDraft(null)
    setDismissed(null)
    setOutline({
      pageId,
      bounds,
      points: swipe ? new Box(bounds.x, bounds.y, bounds.w, bounds.h).corners : points,
    })
    onSelection(captured)
    onActiveChange(false)
  }

  const path = view.points.map(({ x, y }, i) => `${i === 0 ? 'M' : 'L'}${x} ${y}`).join(' ')
  const listeningForLasso = active && !disabled

  return (
    <div className="chalk-explore">
      {listeningForLasso && (
        <div
          className="chalk-explore-lasso-target"
          onPointerDown={pointerDown}
          onPointerMove={pointerMove}
          onPointerUp={pointerUp}
          onPointerCancel={pointerCancel}
          onLostPointerCapture={pointerCancel}
          onContextMenu={(event) => event.preventDefault()}
        />
      )}
      {path && (
        <svg className="chalk-explore-outline" aria-hidden="true">
          <path
            className={!active ? 'chalk-explore-outline-selected' : undefined}
            d={active && !capturing ? path : `${path} Z`}
          />
        </svg>
      )}
      {listeningForLasso && (
        <div className="chalk-explore-hint" role="status">
          {notice || (capturing ? 'Preparing your diagram…' : 'Draw a loop around your diagram')}
        </div>
      )}
      {view.anchor && selection && (
        <ExplorePrompt
          {...promptProps}
          editor={editor}
          shapeIds={selection.shapeIds}
          disabled={disabled}
          anchor={view.anchor}
          width={view.width}
          height={view.height}
          onDismiss={() => {
            setDismissed(selection.bounds)
            onDismiss?.()
          }}
        />
      )}
    </div>
  )
}

type ExplorePromptProps = Pick<
  ExploreOverlayProps,
  | 'onPrompt'
  | 'onRecordStart'
  | 'onRecordEnd'
  | 'onRecordCancel'
  | 'recording'
  | 'busy'
  | 'message'
  | 'disabled'
  | 'speaking'
> & {
  editor: Editor
  shapeIds: string[]
  anchor: VecLike
  width: number
  height: number
  onDismiss: () => void
}
function ExplorePrompt({
  editor,
  shapeIds,
  anchor,
  width,
  height,
  onPrompt,
  onRecordStart,
  onRecordEnd,
  onRecordCancel,
  onDismiss,
  recording,
  busy,
  message,
  disabled,
  speaking,
}: ExplorePromptProps) {
  const [text, setText] = useState('')
  const [typing, setTyping] = useState(false)
  const w = 244,
    h = (typing ? 124 : 74) + (message && !speaking ? 54 : 0)
  const clamp = (v: number, max: number) => Math.max(12, Math.min(v, max - 12))
  const candidates = [
    { left: anchor.x + 16, top: anchor.y - 56 },
    { left: anchor.x - w - 16, top: anchor.y + 16 },
    { left: width - w - 18, top: height - h - 20 },
    { left: 12, top: 16 },
  ]
  const scored = candidates
    .map((p) => {
      const left = clamp(p.left, width - w),
        top = clamp(p.top, height - h)
      const viewport = editor.getViewportScreenBounds()
      const polygon = new Box(left, top, w, h).corners.map((p) =>
        editor.screenToPage({ x: p.x + viewport.x, y: p.y + viewport.y })
      )
      const hits = [...editor.getCurrentPageShapeIds()].reduce((count, id) => {
        const s = editor.getShape(id as TLShapeId)
        return (
          count +
          Number(
            !!s &&
              editor
                .getShapeGeometry(s)
                .transform(editor.getShapePageTransform(s))
                .overlapsPolygon(polygon)
          )
        )
      }, 0)
      return { left, top, score: hits * 10000 + Math.hypot(left - anchor.x, top - anchor.y) }
    })
    .sort((a, b) => a.score - b.score)
  const { left, top } = scored[0]
  return (
    <div
      className="context-explore"
      style={{ left, top }}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Escape') {
          onRecordCancel?.()
          onDismiss()
        }
      }}
    >
      <div className="context-main">
        <HoldToTalk
          className={`context-mic ${recording ? 'listening' : ''}`}
          label="Tap to ask about selection"
          aria-pressed={recording}
          disabled={busy || disabled}
          recording={recording} onPress={onRecordStart} onRelease={onRecordEnd} onCancel={() => onRecordCancel?.()}
        >
          {recording ? (
            <Square size={16} />
          ) : busy ? (
            <LoaderCircle size={19} className="spin" />
          ) : speaking ? (
            <Volume2 size={19} />
          ) : (
            <Mic size={19} />
          )}
        </HoldToTalk>
        <span className="context-state" role="status">
          {recording
            ? 'Recording · tap again to send'
            : busy
              ? 'Thinking…'
              : speaking
                ? 'Speaking…'
                : 'Ask about this'}
        </span>
        <button
          title="Type a question"
          aria-label="Type a question"
          onClick={() => {
            onRecordCancel?.()
            setTyping((v) => !v)
          }}
        >
          <Keyboard size={17} />
        </button>
        <button
          aria-label="Dismiss Explore prompt"
          onClick={() => {
            onRecordCancel?.()
            onDismiss()
          }}
        >
          <X size={15} />
        </button>
      </div>
      <div className="context-actions">
        <button
          disabled={busy || recording}
          onClick={() => onPrompt('Explain this selection briefly.')}
        >
          <MessageCircle size={12} />
          Explain
        </button>
        <button data-lesson-action="simulate"
          disabled={busy || recording}
          onClick={() =>
            onPrompt('Create an interactive simulation faithful to the selected diagram.')
          }
        >
          <Play size={12} />
          Simulate
        </button>
        <button data-lesson-action="3d"
          disabled={busy || recording}
          onClick={() =>
            onPrompt('Open this selection for 3D inspection and component exploration in Pearce.')
          }
        >
          <BoxIcon size={12} />
          3D
        </button>
      </div>
      {typing && (
        <form
          className="context-form"
          onSubmit={(e) => {
            e.preventDefault()
            if (text.trim()) {
              onPrompt(text)
              setText('')
            }
          }}
        >
          <input
            autoFocus
            aria-label="Ask about your diagram"
            placeholder="What would you like to know?"
            value={text}
            onChange={(e) => setText(e.target.value)}
            disabled={busy}
          />
          <button aria-label="Send question" disabled={busy || !text.trim()}>
            <Send size={15} />
          </button>
        </form>
      )}
      {message && !busy && !speaking && (
        <p className="context-message" role="status">
          {message}
        </p>
      )}
    </div>
  )
}
