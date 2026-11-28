import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { ExternalLink, LoaderCircle, X } from 'lucide-react'
import { useValue, type Editor } from 'tldraw'
import type { AttachmentShape, AttachmentOpenDetail } from './AttachmentShape'
import type { WorldScene } from '../worlds/contracts'
import { validateScene } from '../worlds/validation'
const WorldPanel = lazy(() =>
  import('../worlds/WorldPanel').then((m) => ({ default: m.WorldPanel }))
)
const PEARCE_URL = 'https://pearce.cydev.cfd'
export function Viewer({
  editor,
  detail,
  onClose,
  onSceneChange,
  onSnapshot,
}: {
  editor: Editor
  detail: AttachmentOpenDetail
  onClose: () => void
  onSceneChange: (scene: WorldScene) => void
  onSnapshot: (snapshot: any) => void
}) {
  const shape = useValue('expanded attachment', () => editor.getShape<AttachmentShape>(detail.id), [
    editor,
    detail.id,
  ])
  const [closing, setClosing] = useState(false)
  const panel = useRef<HTMLDivElement>(null)
  const oldFocus = useRef(document.activeElement as HTMLElement | null)
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  const close = () => {
    if (closing) return
    setClosing(true)
    const bounds = editor.getShapePageBounds(detail.id)
    const start = bounds ? editor.pageToScreen(bounds) : detail.bounds
    const r = panel.current?.getBoundingClientRect()
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    if (r && !reduced)
      panel.current?.animate(
        [
          { transform: 'none', opacity: 1 },
          {
            transform: `translate(${start.x - r.x}px,${start.y - r.y}px) scale(${(bounds ? bounds.w * editor.getZoomLevel() : detail.bounds.width) / r.width},${(bounds ? bounds.h * editor.getZoomLevel() : detail.bounds.height) / r.height})`,
            opacity: 0,
          },
        ],
        { duration: 280, easing: 'cubic-bezier(.4,0,1,1)', fill: 'forwards' }
      )
    setTimeout(() => closeRef.current(), reduced ? 0 : 280)
  }
  useEffect(() => {
    const node = panel.current
    node?.focus({ preventScroll: true })
    const r = node?.getBoundingClientRect()
    if (r && !window.matchMedia('(prefers-reduced-motion: reduce)').matches)
      node?.animate(
        [
          {
            transform: `translate(${detail.bounds.x - r.x}px,${detail.bounds.y - r.y}px) scale(${detail.bounds.width / r.width},${detail.bounds.height / r.height})`,
            opacity: 0.2,
          },
          { transform: 'none', opacity: 1 },
        ],
        { duration: 400, easing: 'cubic-bezier(.22,1,.36,1)' }
      )
    return () => oldFocus.current?.focus({ preventScroll: true })
  }, [])
  useEffect(() => {
    if (!shape) onClose()
  }, [shape, onClose])
  let scene: WorldScene | null = null
  try {
    if (shape?.props.scene) scene = validateScene(JSON.parse(shape.props.scene))
  } catch {
    /* Corrupt saved model is recoverable without breaking the notebook. */
  }
  return (
    <div
      className={`viewer-backdrop ${closing ? 'is-closing' : ''}`}
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) close()
      }}
    >
      <div
        ref={panel}
        className="expanded-viewer"
        role="dialog"
        aria-modal="true"
        aria-label={shape?.props.title || '3D viewer'}
        tabIndex={-1}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation()
            close()
          }
          if (e.key === 'Tab') {
            const nodes = panel.current?.querySelectorAll<HTMLElement>(
              'button:not([disabled]),a,input,iframe,[tabindex="0"]'
            )
            if (!nodes?.length) return
            const first = nodes[0],
              last = nodes[nodes.length - 1]
            if (e.shiftKey && document.activeElement === first) {
              e.preventDefault()
              last.focus()
            } else if (!e.shiftKey && document.activeElement === last) {
              e.preventDefault()
              first.focus()
            }
          }
        }}
      >
        {scene ? (
          <Suspense
            fallback={
              <div className="viewer-loading">
                <LoaderCircle className="spin" />
                Opening your simulation…<button onClick={close}>Close</button>
              </div>
            }
          >
            <WorldPanel
              scene={scene}
              onClose={close}
              onSceneChange={(value) => {
                editor.run(
                  () =>
                    editor.updateShape({
                      id: detail.id,
                      type: 'attachment',
                      props: { scene: JSON.stringify(value) },
                    }),
                  { ignoreShapeLock: true }
                )
                onSceneChange(value)
              }}
              onSnapshot={onSnapshot}
            />
          </Suspense>
        ) : (
          <PearceViewer title={shape?.props.title || 'Inspect in 3D'} close={close} />
        )}
      </div>
    </div>
  )
}
function PearceViewer({ title, close }: { title: string; close: () => void }) {
  const [status, setStatus] = useState<'loading' | 'loaded' | 'unavailable'>('loading')
  useEffect(() => {
    const timeout = setTimeout(() => setStatus((s) => (s === 'loading' ? 'unavailable' : s)), 12000)
    return () => clearTimeout(timeout)
  }, [])
  return (
    <div className="pearce-viewer">
      <header>
        <span>{title}</span>
        <a href={PEARCE_URL} target="_blank" rel="noopener noreferrer">
          Open Pearce <ExternalLink size={15} />
        </a>
        <button onClick={close} aria-label="Close viewer">
          <X size={20} />
        </button>
      </header>
      <div className="integration-note">
        Pearce inspection workspace · selected model transfer is awaiting integration.
      </div>
      {status !== 'loaded' && (
        <div className="pearce-status" role="status">
          {status === 'loading' ? (
            <>
              <LoaderCircle className="spin" />
              Loading Pearce…
            </>
          ) : (
            <>
              The embedded viewer could not be confirmed.{' '}
              <a href={PEARCE_URL} target="_blank" rel="noopener noreferrer">
                Open in a new tab
              </a>
            </>
          )}
        </div>
      )}
      <iframe
        src={PEARCE_URL}
        title="Pearce model inspection workspace"
        referrerPolicy="no-referrer"
        allow="fullscreen"
        onLoad={() => setStatus('loaded')}
        onError={() => setStatus('unavailable')}
      />
    </div>
  )
}
