import {
  BaseBoxShapeUtil,
  HTMLContainer,
  RecordProps,
  T,
  TLShape,
  stopEventPropagation,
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

function injectErrorBridge(shapeId: string, html: string): string {
  const bridge = `<script>
window.onerror = function(msg, src, line) {
  try {
    parent.postMessage({ type: 'chalk-widget-error', shapeId: ${JSON.stringify(shapeId)}, error: String(msg) + ' (line ' + line + ')' }, '*');
  } catch (e) {}
};
window.addEventListener('unhandledrejection', function(ev) {
  try {
    parent.postMessage({ type: 'chalk-widget-error', shapeId: ${JSON.stringify(shapeId)}, error: String(ev.reason) }, '*');
  } catch (e) {}
});
</script>`

  if (!html) return ''
  if (html.includes('<head>')) {
    return html.replace('<head>', `<head>${bridge}`)
  }
  if (html.includes('<html>')) {
    return html.replace('<html>', `<html><head>${bridge}</head>`)
  }
  return `<!doctype html><html><head><meta charset="utf-8" /><style>html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:transparent;font-family:-apple-system,BlinkMacSystemFont,sans-serif;}</style>${bridge}</head><body>${html}</body></html>`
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
    const isDiagram = Boolean(imageUrl)
    const srcDoc = status === 'ready' && html && !isDiagram ? injectErrorBridge(shape.id, html) : ''

    return (
      <HTMLContainer
        id={shape.id}
        style={{
          width: w,
          height: h,
          // Diagrams let Apple Pencil draw straight on top when using pen tool; widgets capture touch for sliders/buttons
          pointerEvents: isDiagram ? 'none' : 'all',
          borderRadius: 18,
          overflow: 'hidden',
          background: 'rgba(255, 255, 255, 0.98)',
          border: '1.5px solid rgba(124, 58, 237, 0.28)',
          boxShadow: '0 14px 36px rgba(15, 23, 42, 0.14), 0 2px 6px rgba(124, 58, 237, 0.08)',
          display: 'flex',
          flexDirection: 'column',
        }}
      >
        {/* Drag handle header */}
        <div
          style={{
            height: 36,
            minHeight: 36,
            padding: '0 10px 0 12px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            background: isDiagram
              ? 'linear-gradient(90deg, rgba(124,58,237,0.10), rgba(59,130,246,0.08))'
              : 'linear-gradient(90deg, #1e1b4b, #0f172a)',
            borderBottom: isDiagram
              ? '1px solid rgba(124, 58, 237, 0.14)'
              : '1px solid rgba(139, 92, 246, 0.28)',
            cursor: 'grab',
            userSelect: 'none',
            WebkitUserSelect: 'none',
            pointerEvents: 'all',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, overflow: 'hidden' }}>
            <span
              style={{
                width: 8,
                height: 8,
                borderRadius: '50%',
                background: status === 'ready' ? '#22c55e' : status === 'error' ? '#ef4444' : '#f59e0b',
                boxShadow: status === 'loading' ? '0 0 8px #f59e0b' : '0 0 6px rgba(34,197,94,0.6)',
                flexShrink: 0,
              }}
            />
            <span
              style={{
                fontSize: 12.5,
                fontWeight: 600,
                color: isDiagram ? '#1e1b4b' : '#f8fafc',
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
                color: isDiagram ? '#6d28d9' : '#a78bfa',
                textTransform: 'uppercase',
                letterSpacing: '0.06em',
                opacity: 0.9,
              }}
            >
              {isDiagram ? 'AI Diagram · Draw on top' : 'Live Sim · Touch'}
            </span>
            <button
              title="Close visual"
              onClick={() => this.editor.deleteShape(shape.id)}
              style={{
                width: 22,
                height: 22,
                borderRadius: '50%',
                border: 'none',
                background: isDiagram ? 'rgba(15,23,42,0.08)' : 'rgba(255,255,255,0.12)',
                color: isDiagram ? '#475569' : '#cbd5e1',
                fontSize: 13,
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
          style={{
            flex: 1,
            position: 'relative',
            width: '100%',
            height: 'calc(100% - 36px)',
            background: isDiagram ? '#ffffff' : '#0b1120',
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
                color: '#e2e8f0',
                background:
                  'linear-gradient(110deg, #0f172a 8%, #1e1b4b 20%, #0f172a 36%)',
                backgroundSize: '200% 100%',
                animation: 'chalk-shimmer 1.4s linear infinite',
              }}
            >
              <div
                style={{
                  width: 32,
                  height: 32,
                  borderRadius: '50%',
                  border: '3px solid rgba(167, 139, 250, 0.25)',
                  borderTopColor: '#38bdf8',
                  animation: 'chalk-spin 0.8s linear infinite',
                }}
              />
              <div style={{ fontSize: 13, fontWeight: 600 }}>Building interactive simulation…</div>
            </div>
          )}

          {status === 'error' && (
            <div
              style={{
                width: '100%',
                height: '100%',
                padding: 16,
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                textAlign: 'center',
                color: '#991b1b',
                fontSize: 12,
                gap: 6,
              }}
            >
              <strong>Visual failed to render</strong>
              <span style={{ opacity: 0.75 }}>{errorText || 'Unknown error'}</span>
            </div>
          )}

          {status === 'ready' && isDiagram && (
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

          {status === 'ready' && !isDiagram && (
            <iframe
              title={title}
              sandbox="allow-scripts"
              srcDoc={srcDoc}
              style={{
                width: '100%',
                height: '100%',
                border: 0,
                display: 'block',
                background: 'transparent',
              }}
            />
          )}
        </div>
      </HTMLContainer>
    )
  }

  override getIndicatorPath(shape: WidgetShape): Path2D {
    const path = new Path2D()
    path.roundRect(0, 0, shape.props.w, shape.props.h, 18)
    return path
  }
}
