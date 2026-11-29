import { Box, getFontFamily, renderPlaintextFromRichText, type Editor, type TLShapeId, type TLTextShape } from 'tldraw'
import { groundTargets, type CanvasSnapshot } from '../../ai/canvasActions'
import { AI_MODELS, createAIClient } from '../../ai/service'
import type { LayerMark } from './annotations'

/** Use the browser's actual notebook text layout for exact quotes, including offscreen lines. */
function quoteBox(editor: Editor, mark: LayerMark): Box | null {
  if (!mark.quote) return null
  const matches: Box[] = []
  for (const shape of editor.getCurrentPageShapes()) {
    if (shape.type !== 'text' || shape.meta.ai || shape.rotation || (mark.targetId && mark.targetId !== shape.id)) continue
    const p = (shape as TLTextShape).props, source = renderPlaintextFromRichText(editor, p.richText)
    const at = source.toLowerCase().indexOf(mark.quote.toLowerCase())
    if (at < 0 || source.toLowerCase().indexOf(mark.quote.toLowerCase(), at + 1) >= 0) continue
    const bounds = editor.getShapePageBounds(shape)!, theme = editor.getCurrentTheme(), scale = p.scale || 1
    const factors = { s: 1.125, m: 1.5, l: 2.25, xl: 2.75 }
    const spans = editor.textMeasure.measureTextSpans(source, {
      fontFamily: getFontFamily(theme, p.font), fontSize: theme.fontSize * factors[p.size],
      fontWeight: 'normal', fontStyle: 'normal', lineHeight: theme.lineHeight,
      width: bounds.w / scale, height: bounds.h / scale, padding: 0, overflow: 'wrap', textAlign: p.textAlign,
    })
    let cursor = 0; const selected: Box[] = []
    for (const span of spans) {
      const from = source.indexOf(span.text, cursor)
      if (from < 0) continue
      cursor = from + span.text.length
      if (from < at + mark.quote.length && cursor > at && span.text.trim()) selected.push(new Box(bounds.x + span.box.x * scale, bounds.y + span.box.y * scale, span.box.w * scale, span.box.h * scale))
    }
    if (selected.length) matches.push(Box.Common(selected).expandBy(5))
  }
  return matches.length === 1 ? matches[0] : null
}
export async function groundLayerMarks(editor: Editor, snapshot: CanvasSnapshot, marks: LayerMark[], signal: AbortSignal) {
  const result = new Map<string, Box>()
  for (const mark of marks) {
    if (mark.targetId) {
      const shape = editor.getShape(mark.targetId as TLShapeId)
      if (!shape || shape.type !== 'text' || shape.meta.ai || (mark.quote && !renderPlaintextFromRichText(editor, (shape as TLTextShape).props.richText).toLowerCase().includes(mark.quote.toLowerCase()))) throw new Error('The quoted target does not match that notebook text. Ask for the exact line instead.')
    }
    const exact = quoteBox(editor, mark)
    if (exact) result.set(mark.target, exact)
  }
  const missing = [...new Set(marks.flatMap(m => [m.target, ...(m.toTarget ? [m.toTarget] : [])]))].filter(t => !result.has(t))
  if (missing.length) {
    const visual = await groundTargets(createAIClient(), AI_MODELS.flash, editor, snapshot, missing, signal, { snapToShapes: false })
    const studentBounds = editor.getCurrentPageShapes().filter(s => !s.meta.ai && !['attachment', 'widget'].includes(s.type)).map(s => editor.getShapePageBounds(s)).filter((b): b is Box => !!b)
    for (const [target, box] of visual) {
      if (!studentBounds.some(b => b.collides(box)) || box.w * box.h > snapshot.bounds.w * snapshot.bounds.h * .35) throw new Error('That target is too broad or uncertain. Describe the exact equation or label instead.')
      result.set(target, box)
    }
  }
  return result
}
