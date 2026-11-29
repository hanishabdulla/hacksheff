import { Box, renderPlaintextFromRichText, type Editor, type TLPageId, type TLShape } from 'tldraw'
import { arrayBufferToBase64 } from '../../ai/audioEngine'
import type { CanvasSnapshot } from '../../ai/canvasActions'
import { getPageShapes } from './sessions'
import { PAPER } from '../placement'
export function isStudentShape(shape: TLShape) {
  return !shape.meta.ai && !['chalk-mark', 'attachment', 'widget'].includes(shape.type)
}
export async function capturePageContext(editor: Editor, pageId: TLPageId): Promise<{ snapshot: CanvasSnapshot; summary: string }> {
  if (editor.getCurrentPageId() !== pageId) throw new DOMException('Page changed', 'AbortError')
  const shapes = getPageShapes(editor, pageId).filter(isStudentShape)
  const bounds = new Box(PAPER.x, PAPER.y, PAPER.w, PAPER.h)
  let jpegBase64: string
  if (shapes.length) {
    const result = await editor.toImage(shapes.map(s => s.id), { format: 'jpeg', bounds, background: true, padding: 0, scale: 1, pixelRatio: 1 })
    jpegBase64 = arrayBufferToBase64(await result.blob.arrayBuffer())
  } else {
    const canvas = document.createElement('canvas'); canvas.width = PAPER.w; canvas.height = PAPER.h
    const ctx = canvas.getContext('2d')!; ctx.fillStyle = 'white'; ctx.fillRect(0, 0, canvas.width, canvas.height)
    jpegBase64 = canvas.toDataURL('image/jpeg', .8).split(',')[1]
  }
  if (editor.getCurrentPageId() !== pageId) throw new DOMException('Page changed', 'AbortError')
  const text = shapes.map(shape => {
    const p = shape.props as { richText?: Parameters<typeof renderPlaintextFromRichText>[1]; text?: string }
    const value = p.richText ? renderPlaintextFromRichText(editor, p.richText) : p.text || ''
    const box = editor.getShapePageBounds(shape)
    return value && box ? { id: shape.id, text: value.slice(0, 1500), bounds: { x: box.x, y: box.y, w: box.w, h: box.h } } : null
  }).filter(Boolean).slice(0, 60)
  return {
    snapshot: { bounds, jpegBase64: jpegBase64, mimeType: 'image/jpeg', isEmpty: !shapes.length },
    summary: JSON.stringify({ pageId, pageName: editor.getPage(pageId)?.name, pageBounds: PAPER, studentText: text, studentShapeCount: shapes.length }),
  }
}
