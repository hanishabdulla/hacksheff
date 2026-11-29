import type { WidgetDescriptor } from './widgetSubset'
import { WIDGET_RUNTIME_SOURCE } from './widgetPrograms.generated'

/** Exact reviewed bytes are authorized by a CSP hash; model data never enters script source. */
export function trustedWidgetRuntime(descriptor: WidgetDescriptor): string {
  const data = JSON.stringify(descriptor)
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
  return `<script type="application/json" id="widget-data">${data}</script><script>${WIDGET_RUNTIME_SOURCE}</script>`
}
