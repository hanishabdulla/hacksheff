import { Box, type Editor } from 'tldraw'
import type { CanvasSnapshot } from '../../ai/canvasActions'
import { PAPER, overlaps } from '../placement'
const captures = new WeakMap<CanvasSnapshot, Promise<{ sums: Int32Array; w: number; h: number }>>()
function inkMap(snapshot: CanvasSnapshot) {
  let cached = captures.get(snapshot)
  if (!cached) {
    cached = new Promise((resolve, reject) => {
      const image = new Image()
      image.onerror = () => reject(new Error('Could not inspect empty paper for the annotation.'))
      image.onload = () => {
        const canvas = document.createElement('canvas'); canvas.width = 240; canvas.height = 330
        const context = canvas.getContext('2d', { willReadFrequently: true })!
        context.fillStyle = 'white'; context.fillRect(0, 0, 240, 330); context.drawImage(image, 0, 0, 240, 330)
        const pixels = context.getImageData(0, 0, 240, 330).data, sums = new Int32Array(241 * 331)
        for (let y = 1; y <= 330; y++) for (let x = 1; x <= 240; x++) {
          const i = ((y - 1) * 240 + x - 1) * 4
          const ink = Math.min(pixels[i], pixels[i + 1], pixels[i + 2]) < 210 ? 1 : 0
          sums[y * 241 + x] = ink + sums[(y - 1) * 241 + x] + sums[y * 241 + x - 1] - sums[(y - 1) * 241 + x - 1]
        }
        resolve({ sums, w: 240, h: 330 })
      }
      image.src = `data:${snapshot.mimeType || 'image/jpeg'};base64,${snapshot.jpegBase64}`
    })
    captures.set(snapshot, cached)
  }
  return cached
}
/** Pixel whitespace avoids treating the empty interior of a large text/image box as occupied ink. */
export async function teachingSpace(editor: Editor, snapshot: CanvasSnapshot, target: Box, size: { w: number; h: number }) {
  const map = await inkMap(snapshot)
  const obstacles = editor.getCurrentPageShapes().filter(s => !editor.isShapeHidden(s) && (s.meta.ai || ['attachment', 'widget'].includes(s.type))).map(s => editor.getShapePageBounds(s)).filter((b): b is Box => !!b)
  const candidates = [
    { x: target.maxX + 22, y: target.y }, { x: target.x, y: target.maxY + 20 },
    { x: target.x - size.w - 22, y: target.y }, { x: target.x, y: target.y - size.h - 20 },
  ]
  for (let y = 44; y + size.h < PAPER.h - 24; y += 24) for (let x = 32; x + size.w < PAPER.w - 24; x += 24) candidates.push({ x, y })
  candidates.sort((a, b) => Math.hypot(a.x + size.w / 2 - target.midX, a.y + size.h / 2 - target.midY) - Math.hypot(b.x + size.w / 2 - target.midX, b.y + size.h / 2 - target.midY))
  for (const point of candidates) {
    const rect = { ...point, ...size }
    if (rect.x < 24 || rect.y < 24 || rect.x + rect.w > PAPER.w - 24 || rect.y + rect.h > PAPER.h - 24 || overlaps(rect, target, 8) || obstacles.some(b => overlaps(rect, b, 10))) continue
    const x0 = Math.max(0, Math.floor((rect.x - 5) / 4)), y0 = Math.max(0, Math.floor((rect.y - 5) / 4))
    const x1 = Math.min(map.w, Math.ceil((rect.x + rect.w + 5) / 4)), y1 = Math.min(map.h, Math.ceil((rect.y + rect.h + 5) / 4))
    const ink = map.sums[y1 * 241 + x1] - map.sums[y0 * 241 + x1] - map.sums[y1 * 241 + x0] + map.sums[y0 * 241 + x0]
    if (ink / Math.max(1, (x1 - x0) * (y1 - y0)) < .004) return new Box(rect.x, rect.y, rect.w, rect.h)
  }
  return null
}
