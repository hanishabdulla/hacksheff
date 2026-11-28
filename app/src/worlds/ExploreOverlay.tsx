import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import { Mic, Send, Square, X } from 'lucide-react'
import { Box, useValue, type Editor, type TLPageId, type TLShapeId, type VecLike } from 'tldraw'
import { captureSelection, collectDiagramShapes, getLassoBounds, type DiagramSelection } from './selection'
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
  const view = useValue('Explore projection', () => {
    const viewport = editor.getViewportScreenBounds()
    const bounds = selection?.bounds
    const ownOutline = outline && sameBounds(outline.bounds, bounds) ? outline : null
    const onPage = ownOutline
      ? ownOutline.pageId === pageId
      : selection?.shapeIds.some((id) => editor.getCurrentPageShapeIds().has(id as TLShapeId))
    const showSelection = !active && bounds && onPage && !sameBounds(dismissed, bounds)
    const points = active
      ? draft
      : showSelection && (ownOutline?.points ?? new Box(bounds.x, bounds.y, bounds.w, bounds.h).corners)

    return {
      width: viewport.w,
      height: Math.max(180, viewport.h - 96), // Keep the prompt clear of the drawing toolbar.
      points: points ? points.map((point) => editor.pageToViewport(point)) : [],
      anchor: showSelection ? editor.pageToViewport({
        x: bounds.x + bounds.w,
        y: bounds.y + bounds.h,
      }) : null,
    }
  }, [editor, pageId, active, draft, outline, selection, dismissed])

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
    if (Math.hypot(point.x - last.x, point.y - last.y) * editor.getZoomLevel() < SAMPLE_DISTANCE) return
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

    const bounds = getLassoBounds(points, editor.getZoomLevel())
    if (!bounds) {
      setDraft(null)
      setNotice('Draw a larger loop around your diagram.')
      return
    }

    const shapeIds = collectDiagramShapes(editor, points)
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
    setOutline({ pageId, bounds, points })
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
          onDismiss={() => setDismissed(selection.bounds)}
        />
      )}
    </div>
  )
}

type ExplorePromptProps = Pick<
  ExploreOverlayProps,
  'onPrompt' | 'onRecordStart' | 'onRecordEnd' | 'onRecordCancel' | 'recording' | 'busy' | 'message' | 'disabled' | 'compact'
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
  compact,
}: ExplorePromptProps) {
  const card = useRef<HTMLDivElement>(null)
  const micPress = useRef<{
    id: number
    target: HTMLButtonElement
    startedAt: number
    wasRecording: boolean
  } | null>(null)
  const recordingHere = useRef(false)
  const [size, setSize] = useState({ w: 0, h: 0 })
  const [text, setText] = useState('')
  const placement = useRef(0)

  useLayoutEffect(() => {
    const element = card.current
    if (!element) return
    const measure = () => setSize({ w: element.offsetWidth, h: element.offsetHeight })
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  const cancelRecording = () => {
    const press = micPress.current
    micPress.current = null
    if (press) releasePointer(press.target, press.id)
    if (!recordingHere.current) return
    recordingHere.current = false
    onRecordCancel?.()
  }
  const cancelAfterInterruption = useEffectEvent(cancelRecording)
  useEffect(() => {
    if (!recording) recordingHere.current = false
  }, [recording])
  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.hidden) cancelAfterInterruption()
    }
    const onBlur = () => cancelAfterInterruption()
    window.addEventListener('blur', onBlur)
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      window.removeEventListener('blur', onBlur)
      document.removeEventListener('visibilitychange', onVisibilityChange)
      cancelAfterInterruption()
    }
  }, [])

  const startRecording = () => {
    recordingHere.current = true
    onRecordStart()
  }
  const endRecording = () => {
    recordingHere.current = false
    onRecordEnd()
  }
  const micDisabled = Boolean((disabled || busy) && !recording)
  const promptDisabled = Boolean(disabled || busy || recording)

  const micDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (!event.isPrimary || event.button !== 0 || micPress.current || micDisabled) return
    event.currentTarget.setPointerCapture(event.pointerId)
    const wasRecording = recording || recordingHere.current
    micPress.current = {
      id: event.pointerId,
      target: event.currentTarget,
      startedAt: event.timeStamp,
      wasRecording,
    }
    if (!wasRecording) startRecording()
  }
  const micUp = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const press = micPress.current
    if (!press || press.id !== event.pointerId) return
    micPress.current = null
    releasePointer(event.currentTarget, event.pointerId)
    if (press.wasRecording || event.timeStamp - press.startedAt >= HOLD_TIME) endRecording()
  }
  const micCancel = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (micPress.current?.id === event.pointerId) cancelRecording()
  }

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (promptDisabled || !text.trim()) return
    onPrompt(text.trim())
    setText('')
  }

  const clampLeft = (value: number) => Math.max(CARD_MARGIN, Math.min(value, width - size.w - CARD_MARGIN))
  const clampTop = (value: number) => Math.max(CARD_MARGIN, Math.min(value, height - size.h - CARD_MARGIN))
  const preferredLeft = clampLeft(anchor.x + 8)
  const preferredTop = anchor.y + 8 + size.h + CARD_MARGIN <= height
    ? anchor.y + 8
    : anchor.y - size.h - 8
  const candidates = [
    { left: preferredLeft, top: clampTop(preferredTop) },
    { left: CARD_MARGIN, top: clampTop(preferredTop) },
    { left: CARD_MARGIN, top: clampTop(height - size.h - CARD_MARGIN) },
    { left: preferredLeft, top: clampTop(70) },
    { left: CARD_MARGIN, top: clampTop(70) },
  ]
  const scored = candidates.map((position, index) => {
    const { left, top } = position
    const viewport = editor.getViewportScreenBounds()
    const polygon = new Box(left, top, size.w, size.h).corners.map(point => editor.screenToPage({ x: point.x + viewport.x, y: point.y + viewport.y }))
    const hits = shapeIds.reduce((total, id) => {
      const shape = editor.getShape(id as TLShapeId)
      if (!shape) return total
      return total + Number(editor.getShapeGeometry(shape).transform(editor.getShapePageTransform(shape)).overlapsPolygon(polygon))
    }, 0)
    const distance = Math.hypot(left + size.w / 2 - anchor.x, top + size.h / 2 - anchor.y)
    return { ...position, index, score: hits * 10000 + distance * .1 - (placement.current === index ? 20 : 0) }
  }).sort((a, b) => a.score - b.score)
  const { left, top, index } = scored[0]
  placement.current = index
  const originX = Math.max(0, Math.min(anchor.x - left, size.w))
  const originY = Math.max(0, Math.min(anchor.y - top, size.h))

  return (
    <div
      className="chalk-explore-card-position"
      ref={card}
      style={{ left, top }}
      onPointerDown={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        event.stopPropagation()
        if (event.key === 'Escape') {
          cancelRecording()
          onDismiss()
        }
      }}
    >
      <section
        className="chalk-explore-card"
        aria-label="Explore your diagram"
        aria-busy={busy}
        style={{
          maxHeight: Math.max(0, height - 2 * CARD_MARGIN),
          transformOrigin: `${originX}px ${originY}px`,
        }}
      >
        <button
          className="chalk-explore-close"
          type="button"
          aria-label="Dismiss Explore prompt"
          onClick={onDismiss}
        >
          <X size={16} aria-hidden="true" />
        </button>
        <div className="chalk-explore-card-header">
          <button
            className="chalk-explore-mic"
            type="button"
            aria-label={recording ? 'Stop recording' : 'Record a question'}
            aria-pressed={recording}
            disabled={micDisabled}
            onPointerDown={micDown}
            onPointerUp={micUp}
            onPointerCancel={micCancel}
            onLostPointerCapture={micCancel}
            onContextMenu={(event) => event.preventDefault()}
            onClick={(event) => {
              if (event.detail !== 0) return
              if (recording || recordingHere.current) endRecording()
              else startRecording()
            }}
          >
            {recording ? <Square size={17} aria-hidden="true" /> : <Mic size={20} aria-hidden="true" />}
          </button>
          <div>
            <h2>{compact ? 'Ask about this world' : 'What would you like to explore?'}</h2>
            <p>{recording ? 'Listening…' : 'Hold or tap to ask'}</p>
          </div>
        </div>
        <form className="chalk-explore-form" onSubmit={submit}>
          <input
            aria-label="Ask about your diagram"
            placeholder="Type a question"
            value={text}
            onChange={(event) => setText(event.target.value)}
            disabled={promptDisabled}
          />
          <button type="submit" disabled={promptDisabled || !text.trim()} aria-label="Send question">
            <Send size={16} aria-hidden="true" />
          </button>
        </form>
        <div className="chalk-explore-suggestions">
          <button type="button" disabled={promptDisabled} onClick={() => onPrompt('Explain this diagram.')}>
            Explain
          </button>
          <button
            type="button"
            disabled={promptDisabled}
            onClick={() => onPrompt('Build an interactive simulation of this diagram.')}
          >
            Simulate
          </button>
        </div>
        {(message || busy) && <p className="chalk-explore-message" role="status">{message || 'Working on it…'}</p>}
      </section>
    </div>
  )
}
