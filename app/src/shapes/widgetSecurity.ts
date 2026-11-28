/**
 * Pure helpers for sandboxed notebook widgets. Kept free of tldraw/React imports so they can be
 * unit-tested in Node and reused by both the shape renderer and the App-level message listener.
 */

/** Blocks every network fetch, external script/style/font, eval and frame from widget documents. */
export const WIDGET_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:;"

export const WIDGET_CSP_META = `<meta http-equiv="Content-Security-Policy" content="${WIDGET_CSP}">`

export const WIDGET_ERROR_MESSAGE = 'chalk-widget-error'
export const WIDGET_SCROLL_MESSAGE = 'chalk-widget-scroll-intent'

const BASE_STYLE =
  '<style>html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:#fffefa;color:#30343b;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;}</style>'

function bridgeScript(shapeId: string): string {
  // Escape `<` so an ID can never close the bridge's <script> element.
  const id = JSON.stringify(shapeId).replace(/</g, '\\u003c')
  // Reports only the first failure per document so an erroring animation loop cannot flood the
  // parent with repair requests. Wheel/touch intents let the notebook accept chained scrolling.
  return `<script>
(function () {
  var reported = false;
  function report(error) {
    if (reported) return;
    reported = true;
    try { parent.postMessage({ type: '${WIDGET_ERROR_MESSAGE}', shapeId: ${id}, error: String(error).slice(0, 400) }, '*'); } catch (e) {}
  }
  window.onerror = function (msg, src, line) { report(String(msg) + ' (line ' + line + ')'); };
  window.addEventListener('unhandledrejection', function (ev) { report(ev && ev.reason); });
  document.addEventListener('securitypolicyviolation', function (ev) {
    if (String(ev.effectiveDirective || ev.violatedDirective).indexOf('script-src') === 0) {
      report('Blocked by the offline sandbox: ' + ev.effectiveDirective + ' ' + (ev.blockedURI || '') + '. Use only inline vanilla JavaScript with no external resources or eval.');
    }
  });
  var lastIntent = 0;
  function intent(kind) {
    var now = Date.now();
    if (now - lastIntent < 120) return;
    lastIntent = now;
    try { parent.postMessage({ type: '${WIDGET_SCROLL_MESSAGE}', shapeId: ${id}, kind: kind }, '*'); } catch (e) {}
  }
  window.addEventListener('wheel', function () { intent('wheel'); }, { passive: true, capture: true });
  window.addEventListener('touchmove', function () { intent('touch'); }, { passive: true, capture: true });
})();
</script>`
}

/**
 * Prepends a strict CSP and the error/scroll bridge before any author markup.
 *
 * The policy is emitted ahead of the widget's own `<html>`/`<head>` so it governs every later
 * script, even when a generated document places scripts before its head. HTML parsing merges the
 * widget's own `<html>` attributes and ignores its redundant `<head>` tag in that position.
 */
export function injectWidgetSecurityAndBridge(shapeId: string, html: string): string {
  if (!html || !html.trim()) return ''
  const head = `<meta charset="utf-8">${WIDGET_CSP_META}${bridgeScript(shapeId)}`
  const body = html.trim().replace(/^<!doctype[^>]*>/i, '')
  if (/<(?:html|head|body)[\s>]/i.test(body)) return `<!doctype html>${head}${body}`
  return `<!doctype html><html><head>${head}${BASE_STYLE}</head><body>${body}</body></html>`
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
  if (!data || typeof data !== 'object' || data.type !== type || typeof data.shapeId !== 'string')
    return null
  const frame = findWidgetFrame(event.source, root)
  if (!frame || frame.dataset.chalkWidget !== data.shapeId) return null
  return { shapeId: data.shapeId, data }
}
