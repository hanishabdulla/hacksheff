import { Component, lazy, Suspense, useEffect, useRef, useState, type ReactNode } from 'react'
import { AlertTriangle, LoaderCircle } from 'lucide-react'
import { useValue, type Editor } from 'tldraw'
import type { AttachmentShape, AttachmentOpenDetail } from './AttachmentShape'
import type { PartQuestionContext } from '../pearce/spatialPresets'
import type { ScientificScene } from '../simulation/contracts'
import { normalizeScene } from '../simulation/validation'
import { updateAttachmentScene } from './attachments'
import { recordAttachmentParameterOverride } from '../simulation/associations'
const GraphWorkshop = lazy(() => import('../lessons/GraphWorkshop').then(m => ({default:m.GraphWorkshop})))
const WorldPanel = lazy(() =>
  import('../worlds/WorldPanel').then((m) => ({ default: m.WorldPanel }))
)
const PearcePanel = lazy(() =>
  import('../pearce/PearcePanel').then((m) => ({ default: m.PearcePanel }))
)

class ViewerErrorBoundary extends Component<
  { children: ReactNode; onClose: () => void; onRetry: () => void },
  { error: string }
> {
  state = { error: '' }
  static getDerivedStateFromError(error: Error) {
    return { error: error?.message || 'Unable to initialize the 3D workspace on this device.',
    }
  }
  render() {
    if (!this.state.error) return this.props.children
    const moduleLoadFailed = /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|Loading chunk/i.test(this.state.error)
    return (
      <div className="viewer-error" role="alert">
        <AlertTriangle size={26} />
        <p>The 3D workspace could not open.</p>
        <small>{this.state.error}</small>
        {moduleLoadFailed && <p>A workspace file could not load. Check that the app is reachable, then reload. Your saved notebooks stay on this device.</p>}
        <div className="viewer-error-actions">
          <button
            type="button"
            onClick={() => {
              if (moduleLoadFailed) { window.location.reload(); return }
              this.setState({ error: '' })
              this.props.onRetry()
            }}
          >
            {moduleLoadFailed ? 'Reload app' : 'Try again'}
          </button>
          <button type="button" onClick={this.props.onClose}>
            Return to notebook
          </button>
        </div>
      </div>
    )
  }
}

export function Viewer({
  editor,
  detail,
  onClose,
  onAnnotationSpeak,
  onSnapshot,
  onAskChalkPart,
  apiKey,
  tutorStyle,
}: {
  editor: Editor
  detail: AttachmentOpenDetail
  onClose: () => void
  onAnnotationSpeak?: (text: string) => void
  onSnapshot: (snapshot: any) => void
  onAskChalkPart?: (context: PartQuestionContext, signal?: AbortSignal) => Promise<string> | string
  apiKey?: string
  tutorStyle?: 'tutor' | 'explain'
}) {
  const shape = useValue(
    'expanded attachment',
    () => editor.getShape<AttachmentShape>(detail.id),
    [editor, detail.id]
  )
  const [closing, setClosing] = useState(false)
  const [retryKey, setRetryKey] = useState(0)
  const panel = useRef<HTMLDivElement>(null)
  const oldFocus = useRef(document.activeElement as HTMLElement | null)
  const backdropTap = useRef<{
    pointerId: number
    x: number
    y: number
    time: number
  } | null>(null)
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  const close = () => {
    if (closing) return
    setClosing(true)
    const bounds = editor.getShapePageBounds(detail.id)
    const start = bounds ? editor.pageToScreen(bounds) : detail.bounds
    const r = panel.current?.getBoundingClientRect()
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    if (r && !reduced) {
      const targetScale = Math.max(
        0.15,
        Math.min(
          0.95,
          ((bounds ? bounds.w * editor.getZoomLevel() : detail.bounds.width) / Math.max(1, r.width) +
            (bounds ? bounds.h * editor.getZoomLevel() : detail.bounds.height) /
              Math.max(1, r.height)) *
            0.5
        )
      )
      panel.current?.animate(
        [
          { transform: 'none', opacity: 1 },
          {
            transform: `translate(${start.x - r.x}px,${start.y - r.y}px) scale(${targetScale})`,
            opacity: 0,
          },
        ],
        { duration: 240, easing: 'cubic-bezier(.4,0,1,1)', fill: 'forwards' }
      )
    }
    setTimeout(() => closeRef.current(), reduced ? 0 : 240)
  }
  useEffect(() => {
    // End any in-flight tldraw drag/selection before handing interaction to the 3D modal.
    editor.cancel()
    editor.complete()
    const node = panel.current
    node?.focus({ preventScroll: true })
    const r = node?.getBoundingClientRect()
    let animation: Animation | undefined
    if (r && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      // Animate with a gentle uniform scale so WebKit WebGL layers never distort or clip.
      const dx = Math.max(
        -120,
        Math.min(120, detail.bounds.x + detail.bounds.width / 2 - (r.x + r.width / 2))
      )
      const dy = Math.max(
        -120,
        Math.min(120, detail.bounds.y + detail.bounds.height / 2 - (r.y + r.height / 2))
      )
      animation = node?.animate(
        [
          {
            transform: `translate(${dx * 0.25}px,${dy * 0.25}px) scale(0.95)`,
            opacity: 0.25,
          },
          { transform: 'none', opacity: 1 },
        ],
        { duration: 240, easing: 'cubic-bezier(.22,1,.36,1)' }
      )
      void animation?.finished
        .then(() => window.dispatchEvent(new Event('resize')))
        .catch(() => {})
    }
    return () => {
      animation?.cancel()
      oldFocus.current?.focus({ preventScroll: true })
    }
  }, [editor])
  useEffect(() => {
    if (!shape) onClose()
  }, [shape, onClose])
  let scene: ScientificScene | null = null
  let sceneParseError = false
  try {
    if (shape?.props.scene) scene = normalizeScene(JSON.parse(shape.props.scene))
  } catch {
    sceneParseError = true
  }
  return (
    <div
      className={`viewer-backdrop ${closing ? 'is-closing' : ''}`}
      onPointerDown={(e) => {
        if (e.target !== e.currentTarget || !e.isPrimary) {
          backdropTap.current = null
          return
        }
        // Ignore broad resting-palm contacts on iPad edge padding.
        if (e.pointerType === 'touch' && (e.width > 44 || e.height > 44)) {
          backdropTap.current = null
          return
        }
        backdropTap.current = {
          pointerId: e.pointerId,
          x: e.clientX,
          y: e.clientY,
          time: performance.now(),
        }
      }}
      onPointerUp={(e) => {
        const tap = backdropTap.current
        backdropTap.current = null
        if (!tap || tap.pointerId !== e.pointerId || e.target !== e.currentTarget) return
        if (
          Math.hypot(e.clientX - tap.x, e.clientY - tap.y) < 10 &&
          performance.now() - tap.time < 420
        ) {
          close()
        }
      }}
      onPointerCancel={() => {
        backdropTap.current = null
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
              'button:not([disabled]),a,input,select,iframe,[tabindex="0"]'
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
        <ViewerErrorBoundary onClose={close} onRetry={() => setRetryKey((k) => k + 1)}>
          {shape?.meta.guidedGraph ? <Suspense fallback={<div className="viewer-loading">Opening graph…</div>}><GraphWorkshop onClose={close} /></Suspense> : scene ? (
            <Suspense
              fallback={
                <div className="viewer-loading">
                  <LoaderCircle className="spin" />
                  Opening your simulation…<button onClick={close}>Close</button>
                </div>
              }
            >
              <WorldPanel
                key={`world-${detail.id}-${retryKey}`}
                scene={scene}
                onClose={close}
                onSceneChange={(value) => {
                  // Parameter edits target this attachment, independently of the last Explore selection.
                  let before: ScientificScene | null = null
                  try {
                    const saved = editor.getShape<AttachmentShape>(detail.id)
                    if (saved?.props.scene)
                      before = normalizeScene(JSON.parse(saved.props.scene))
                  } catch {
                    /* Invalid cache can be recovered by a valid edit. */
                  }
                  for (const parameter of value.parameters) {
                    const previous = before?.parameters.find((p) => p.id === parameter.id)
                    if (previous && previous.value !== parameter.value)
                      recordAttachmentParameterOverride(
                        editor,
                        detail.id,
                        parameter.id,
                        parameter.value
                      )
                  }
                  void updateAttachmentScene(editor, detail.id, value).catch(() => {})
                }}
                onAnnotationSpeak={onAnnotationSpeak}
                onSnapshot={onSnapshot}
                apiKey={apiKey}
                tutorStyle={tutorStyle}
              />
            </Suspense>
          ) : sceneParseError && shape?.props.mode === 'simulation' ? (
            <div className="viewer-error" role="alert">
              <AlertTriangle size={26} />
              <p>This saved simulation could not be read.</p>
              <small>
                Your notebook drawing is untouched. Re-circle the diagram and tap Simulate to
                rebuild it.
              </small>
              <div className="viewer-error-actions">
                <button type="button" onClick={close}>
                  Return to notebook
                </button>
              </div>
            </div>
          ) : (
            <Suspense
              fallback={
                <div className="viewer-loading">
                  <LoaderCircle className="spin" />
                  Opening Pearce 3D workspace…
                  <button onClick={close}>Close</button>
                </div>
              }
            >
              <PearcePanel
                key={`pearce-${detail.id}-${retryKey}`}
                title={shape?.props.title || 'Inspect in 3D'}
                initialPreview={shape?.props.preview}
                initialAssetsJson={shape?.props.assets}
                initialCadState={shape?.meta.chalkCadState}
                onClose={close}
                onAskChalkPart={onAskChalkPart}
                apiKey={apiKey}
                tutorStyle={tutorStyle}
                onUpdateAttachment={(update) => {
                  editor.run(
                    () =>
                      editor.updateShape({
                        id: detail.id,
                        type: 'attachment',
                        ...(update.cadState !== undefined
                          ? {
                              meta: {
                                ...editor.getShape(detail.id)?.meta,
                                chalkCadState: JSON.parse(JSON.stringify(update.cadState)),
                              },
                            }
                          : {}),
                        props: {
                          ...(update.preview ? { preview: update.preview } : {}),
                          ...(update.title ? { title: update.title } : {}),
                          ...(update.assets ? { assets: JSON.stringify(update.assets) } : {}),
                          ...(update.status ? { status: update.status } : {}),
                        },
                      }),
                    { ignoreShapeLock: true }
                  )
                }}
              />
            </Suspense>
          )}
        </ViewerErrorBoundary>
      </div>
    </div>
  )
}
