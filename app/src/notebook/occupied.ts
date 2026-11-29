import { getFontFamily, renderPlaintextFromRichText, type Editor, type TLRichText, type TLShape } from 'tldraw'
import type { Rect } from './placement'

/* ------------------------------------------------------------------------------------------------
 * What part of the page is actually used, for placing 3D models, cards and AI notes.
 *
 * Fixed-width text boxes are often far wider than their words (the original demo pages stretched
 * every line to the right edge of the paper), so a text shape's page bounds would claim empty paper
 * and placement reported "no clear space". Text is measured by its widest line instead.
 * ---------------------------------------------------------------------------------------------- */

const SIZE_FACTORS: Record<string, number> = { s: 1.125, m: 1.5, l: 2.25, xl: 2.75 }
let measure: CanvasRenderingContext2D | null | undefined

function textInkWidth(editor: Editor, shape: TLShape): number | null {
  const props = shape.props as {
    richText?: TLRichText
    font?: string
    size?: string
    scale?: number
  }
  if (!props.richText) return null
  if (measure === undefined) measure = typeof document !== 'undefined' ? document.createElement('canvas').getContext('2d') : null
  if (!measure) return null
  const theme = editor.getCurrentTheme()
  const fontSize = theme.fontSize * (SIZE_FACTORS[props.size || 'm'] ?? 1.5)
  measure.font = `${fontSize}px ${getFontFamily(theme, (props.font || 'draw') as 'draw')}`
  const text = renderPlaintextFromRichText(editor, props.richText)
  let widest = 0
  for (const line of text.split('\n')) widest = Math.max(widest, measure.measureText(line).width)
  // Small safety margin for glyph overhang and the label's own padding.
  return (widest * 1.12 + 18) * (props.scale ?? 1)
}

/** Page-space rectangle a shape visibly occupies (tight for text, page bounds otherwise). */
export function inkRect(editor: Editor, shape: TLShape): Rect | null {
  const bounds = editor.getShapePageBounds(shape)
  if (!bounds) return null
  const rect = { x: bounds.x, y: bounds.y, w: bounds.w, h: bounds.h }
  if (shape.type !== 'text' || shape.rotation) return rect
  try {
    const ink = textInkWidth(editor, shape)
    if (ink !== null && ink < rect.w) {
      const align = (shape.props as { textAlign?: string }).textAlign
      if (align === 'middle') rect.x += (rect.w - ink) / 2
      else if (align === 'end') rect.x += rect.w - ink
      rect.w = ink
    }
  } catch {
    /* Fall back to the full text box. */
  }
  return rect
}

/** Every occupied rectangle on the current page. */
export function occupiedInk(editor: Editor, exclude: Iterable<string> = []): Rect[] {
  const skip = new Set(exclude)
  const out: Rect[] = []
  for (const shape of editor.getCurrentPageShapes()) {
    if (skip.has(shape.id) || shape.type === 'group') continue
    const rect = inkRect(editor, shape)
    if (rect) out.push(rect)
  }
  return out
}
