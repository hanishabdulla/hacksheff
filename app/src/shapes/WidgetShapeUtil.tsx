import { useEffect, useMemo, useRef } from 'react'
import {
  injectWidgetSecurityAndBridge,
  isSafeWidgetImage,
  widgetDescriptorForContent,
  WIDGET_STATE_MESSAGE,
} from './widgetSecurity'
import { validateWidgetDescriptor } from './widgetSubset'
import {
  BaseBoxShapeUtil,
  HTMLContainer,
  RecordProps,
  T,
  TLShape,
  stopEventPropagation,
  type Editor,
} from 'tldraw'

declare module 'tldraw' {
  export interface TLGlobalShapePropsMap {
    widget: {
      w: number
      h: number
      title: string
      html: string
      imageUrl: string
      status: 'loading' | 'ready' | 'error'
      errorText: string
    }
  }
}

export type WidgetShape = TLShape<'widget'>

export { injectErrorBridge, injectWidgetSecurityAndBridge } from './widgetSecurity'

/** Chalk notebook palette: warm paper, slate-blue chrome and graphite ink. */
const UI = {
  paper: '#fffefa',
  toolbar: '#f4f5f7',
  slate: '#465675',
  ink: '#30343b',
  accent: '#8799b5',
  line: '#d6dae0',
  ready: '#5c8a6b',
  error: '#b5483b',
  loading: '#c08a2e',
}

export class WidgetShapeUtil extends BaseBoxShapeUtil<WidgetShape> {
  static override type = 'widget' as const
  static override props: RecordProps<WidgetShape> = {
    w: T.number,
    h: T.number,
    title: T.string,
    html: T.string,
    imageUrl: T.string,
    status: T.literalEnum('loading', 'ready', 'error'),
    errorText: T.string,
  }

  getDefaultProps(): WidgetShape['props'] {
    return {
      w: 520,
      h: 390,
      title: 'Visual Explainer',
      html: '',
      imageUrl: '',
      status: 'loading',
      errorText: '',
    }
  }

  override canResize() {
    return true
  }

  component(shape: WidgetShape) {
    const { w, h, title, html, imageUrl, status, errorText } = shape.props
    const isImage = Boolean(imageUrl && isSafeWidgetImage(imageUrl))
    const isDiagram = isImage || widgetDescriptorForContent(html)?.kind === 'illustration'
    const isLocal = (shape.meta as Record<string, unknown>)?.source === 'local'
    const badge = isDiagram
      ? 'Diagram · draw on top'
      : isLocal
        ? 'Local reference · offline'
        : status === 'loading'
          ? 'Building…'
          : 'Live · touch'

    return (
      <HTMLContainer
        id={shape.id}
        className="chalk-widget"
        style={{
          width: w,
          height: h,
          // Diagrams let Apple Pencil draw straight on top when using pen tool; widgets capture touch for sliders/buttons
          pointerEvents: isDiagram ? 'none' : 'all',
          borderRadius: 14,
          overflow: 'hidden',
          background: UI.paper,
          border: `1px solid ${UI.line}`,
          boxShadow: '0 2px 4px rgba(48, 52, 59, 0.05), 0 10px 26px rgba(48, 52, 59, 0.12)',
          display: 'flex',
          flexDirection: 'column',
          color: UI.ink,
        }}
      >
        {/* Drag handle header */}
        <div
          className="chalk-widget-header"
          style={{
            height: 36,
            minHeight: 36,
            padding: '0 8px 0 12px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            background: UI.toolbar,
            borderBottom: `1px solid ${UI.line}`,
            borderTop: `3px solid ${UI.slate}`,
            cursor: 'grab',
            userSelect: 'none',
            WebkitUserSelect: 'none',
            pointerEvents: 'all',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, overflow: 'hidden' }}>
            <span
              aria-hidden
              style={{
                width: 7,
                height: 7,
                borderRadius: '50%',
                background:
                  status === 'ready' ? UI.ready : status === 'error' ? UI.error : UI.loading,
                flexShrink: 0,
              }}
            />
            <span
              style={{
                fontSize: 12.5,
                fontWeight: 600,
                color: UI.ink,
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                letterSpacing: '-0.01em',
              }}
            >
              {title || 'Interactive Sim'}
            </span>
          </div>
          <div
            style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}
            onPointerDown={stopEventPropagation}
            onTouchStart={stopEventPropagation}
          >
            <span
              style={{
                fontSize: 10,
                fontWeight: 600,
                color: UI.slate,
                textTransform: 'uppercase',
                letterSpacing: '0.06em',
                padding: '3px 7px',
                borderRadius: 999,
                background: 'rgba(70, 86, 117, 0.08)',
              }}
            >
              {badge}
            </span>
            <button
              title="Close visual"
              aria-label="Close visual"
              onClick={() => this.editor.deleteShape(shape.id)}
              style={{
                width: 24,
                height: 24,
                borderRadius: '50%',
                border: `1px solid ${UI.line}`,
                background: UI.paper,
                color: UI.ink,
                fontSize: 14,
                lineHeight: 1,
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              ×
            </button>
          </div>
        </div>

        {/* Body */}
        <div
          className="chalk-widget-body"
          style={{
            flex: 1,
            position: 'relative',
            width: '100%',
            height: 'calc(100% - 36px)',
            background: UI.paper,
          }}
          onPointerDown={isDiagram ? undefined : stopEventPropagation}
          onTouchStart={isDiagram ? undefined : stopEventPropagation}
          onWheel={isDiagram ? undefined : stopEventPropagation}
        >
          {status === 'loading' && (
            <div
              style={{
                width: '100%',
                height: '100%',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 12,
                color: UI.slate,
                background: `linear-gradient(110deg, ${UI.paper} 8%, ${UI.toolbar} 20%, ${UI.paper} 36%)`,
                backgroundSize: '200% 100%',
                animation: 'chalk-shimmer 1.4s linear infinite',
              }}
            >
              <div
                style={{
                  width: 28,
                  height: 28,
                  borderRadius: '50%',
                  border: `3px solid rgba(70, 86, 117, 0.18)`,
                  borderTopColor: UI.slate,
                  animation: 'chalk-spin 0.8s linear infinite',
                }}
              />
              <div style={{ fontSize: 13, fontWeight: 600 }}>Building interactive simulation…</div>
            </div>
          )}

          {status === 'error' && (
            <div
              role="alert"
              style={{
                width: '100%',
                height: '100%',
                padding: 16,
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                textAlign: 'center',
                color: UI.error,
                fontSize: 12,
                gap: 6,
              }}
            >
              <strong>Visual failed to render</strong>
              <span style={{ color: UI.ink, opacity: 0.75 }}>{errorText || 'Unknown error'}</span>
            </div>
          )}

          {status === 'ready' && isImage && (
            <img
              src={imageUrl}
              alt={title}
              draggable={false}
              style={{
                width: '100%',
                height: '100%',
                objectFit: 'contain',
                display: 'block',
                background: '#ffffff',
                pointerEvents: 'none',
                userSelect: 'none',
                WebkitUserSelect: 'none',
              }}
            />
          )}

          {status === 'ready' && !isImage && (
            <SafeWidgetFrame
              shape={shape}
              editor={this.editor}
              html={html || (imageUrl ? 'unsupported-external-image' : '')}
              title={title}
            />
          )}
        </div>
      </HTMLContainer>
    )
  }

  override getIndicatorPath(shape: WidgetShape): Path2D {
    const path = new Path2D()
    path.roundRect(0, 0, shape.props.w, shape.props.h, 14)
    return path
  }
}

/** Saves validated control state without reloading the iframe on every slider movement. */
function SafeWidgetFrame({
  shape,
  editor,
  html,
  title,
}: {
  shape: WidgetShape
  editor: Editor
  html: string
  title: string
}) {
  const frame = useRef<HTMLIFrameElement>(null)
  const source = useMemo(() => {
    const state = shape.meta.widgetState as { source?: string; descriptor?: unknown } | undefined
    let content = html
    if (state?.source === html && widgetDescriptorForContent(html)) {
      try {
        const d = validateWidgetDescriptor(state.descriptor)
        if (d.kind === widgetDescriptorForContent(html)?.kind) content = JSON.stringify(d)
      } catch {
        /* Invalid persisted UI state falls back to the original validated descriptor. */
      }
    }
    return injectWidgetSecurityAndBridge(shape.id, content)
  }, [html, shape.id])
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (
        e.source !== frame.current?.contentWindow ||
        !e.data ||
        e.data.type !== WIDGET_STATE_MESSAGE
      )
        return
      const original = widgetDescriptorForContent(html)
      if (!original) return
      try {
        const descriptor = validateWidgetDescriptor(e.data.descriptor)
        if (descriptor.kind !== original.kind) return
        const current = editor.getShape(shape.id)
        if (!current || current.type !== 'widget' || current.props.html !== html) return
        editor.updateShape({
          id: shape.id,
          type: 'widget',
          meta: {
            ...current.meta,
            widgetState: { source: html, descriptor: JSON.parse(JSON.stringify(descriptor)) },
          },
        })
      } catch {
        /* Unrecognized messages never reach notebook storage. */
      }
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [editor, html, shape.id])
  return (
    <iframe
      ref={frame}
      title={title}
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      data-chalk-widget={shape.id}
      srcDoc={source}
      style={{
        width: '100%',
        height: '100%',
        border: 0,
        display: 'block',
        background: UI.paper,
        pointerEvents: widgetDescriptorForContent(html)?.kind === 'illustration' ? 'none' : 'auto',
      }}
    />
  )
}
