import { buildLocalSimulation, LOCAL_SIMULATION_IDS } from '../notebook/localSimulations'
import { parseWidgetDescriptor, type WidgetDescriptor } from './widgetSubset'
import { trustedWidgetRuntime } from './widgetRuntime'
import {
  WIDGET_BRIDGE_SOURCE,
  WIDGET_BRIDGE_HASH,
  WIDGET_RUNTIME_HASH,
} from './widgetPrograms.generated'

/** Defence in depth. Full isolation comes from never executing model-authored HTML/JavaScript. */
export const WIDGET_CSP = `default-src 'none'; script-src '${WIDGET_BRIDGE_HASH}' '${WIDGET_RUNTIME_HASH}'; style-src 'unsafe-inline'; img-src data:; font-src 'none'; connect-src 'none'; media-src 'none'; frame-src 'none'; worker-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none';`

export const WIDGET_CSP_META = `<meta http-equiv="Content-Security-Policy" content="${WIDGET_CSP}">`

export const WIDGET_ERROR_MESSAGE = 'chalk-widget-error'
export const WIDGET_SCROLL_MESSAGE = 'chalk-widget-scroll-intent'
export const WIDGET_STATE_MESSAGE = 'chalk-widget-state'
const TRUSTED_LOCAL_DOCUMENTS = new Map(
  LOCAL_SIMULATION_IDS.map((id) => [buildLocalSimulation(id).html, id])
)

export function isTrustedLocalWidget(html: string): boolean {
  return TRUSTED_LOCAL_DOCUMENTS.has(html)
}
function localWidgetDescriptor(html: string): WidgetDescriptor | null {
  switch (TRUSTED_LOCAL_DOCUMENTS.get(html)) {
    case 'calculus-derivative':
      return {
        version: 1,
        kind: 'graph',
        title: 'Derivative and tangent',
        coefficients: [0, 2, -3, 1],
        domain: [-0.6, 2.6],
        tangent: true,
      }
    case 'wave-oscillation':
      return {
        version: 1,
        kind: 'wave',
        title: 'Wave and harmonic oscillation',
        amplitude: 1,
        frequency: 1,
        wavelength: 2,
        phase: 0,
      }
    case 'spur-gears':
      return {
        version: 1,
        kind: 'gear-ratio',
        title: 'Ideal gear ratios',
        driverTeeth: 20,
        drivenTeeth: 40,
        rpm: 30,
      }
    default:
      return null
  }
}
export function widgetDescriptorForContent(content: string): WidgetDescriptor | null {
  return parseWidgetDescriptor(content) || localWidgetDescriptor(content)
}
export function isSafeWidgetImage(value: string): boolean {
  return (
    value.length <= 12_000_000 && /^data:image\/(?:png|jpeg|webp);base64,[a-z0-9+/=]+$/i.test(value)
  )
}

const BASE_STYLE =
  '<style>html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:#fffefa;color:#30343b;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;}</style>'

function bridgeScript(shapeId: string): string {
  const data = JSON.stringify({ shapeId }).replace(/</g, '\\u003c')
  return `<script type="application/json" id="widget-host">${data}</script><script>${WIDGET_BRIDGE_SOURCE}</script>`
}

/** Untrusted HTML is not a supported execution format, including saved/repair-generated HTML. */
export function injectWidgetSecurityAndBridge(shapeId: string, html: string): string {
  if (!html || !html.trim()) return ''
  const head = `<meta charset="utf-8">${WIDGET_CSP_META}`
  const bridge = bridgeScript(shapeId)
  const descriptor = widgetDescriptorForContent(html)
  if (descriptor)
    return `<!doctype html><html><head>${head}${BASE_STYLE}</head><body>${bridge}${trustedWidgetRuntime(descriptor)}</body></html>`
  // No bytes from the legacy payload are interpolated, even as markup or URLs.
  return `<!doctype html><html><head>${head}${BASE_STYLE}</head><body><div style="padding:24px;font-size:13px;line-height:1.6"><strong>Saved visual needs an upgrade</strong><p>Executable HTML is disabled. Rebuild this visual using the supported local educational runtime.</p><button id="upgrade" style="min-height:38px">Upgrade visual</button></div>${bridge}</body></html>`
}

/** Backwards-compatible name: the error bridge is never injected without the CSP. */
export const injectErrorBridge = injectWidgetSecurityAndBridge

/** Resolves a postMessage source to its widget iframe so one widget cannot speak for another. */
export function findWidgetFrame(
  source: MessageEventSource | null,
  root: ParentNode = document
): HTMLIFrameElement | null {
  if (!source) return null
  for (const frame of root.querySelectorAll<HTMLIFrameElement>('iframe[data-chalk-widget]')) {
    if (frame.contentWindow === source) return frame
  }
  return null
}

/** Widget messages are only trusted when they come from the iframe rendered for that shape. */
export function readWidgetMessage(
  event: Pick<MessageEvent, 'data' | 'source'>,
  type: string,
  root?: ParentNode
): { shapeId: string; data: Record<string, unknown> } | null {
  const data = event.data as Record<string, unknown> | null
  if (
    !data ||
    typeof data !== 'object' ||
    Array.isArray(data) ||
    data.type !== type ||
    typeof data.shapeId !== 'string' ||
    data.shapeId.length > 200
  )
    return null
  if (![WIDGET_ERROR_MESSAGE, WIDGET_SCROLL_MESSAGE].includes(type)) return null
  if (type === WIDGET_ERROR_MESSAGE && (typeof data.error !== 'string' || data.error.length > 400))
    return null
  if (type === WIDGET_SCROLL_MESSAGE && !['wheel', 'touch'].includes(String(data.kind))) return null
  const frame = findWidgetFrame(event.source, root)
  if (!frame || frame.dataset.chalkWidget !== data.shapeId) return null
  return { shapeId: data.shapeId, data }
}
