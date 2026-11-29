import { getFontFamily, type Editor, type TLShape } from 'tldraw'
import type { PenPath } from './handwriting'

/** Match the actual notebook face/size; derive pen centre-lines from its locally bundled glyphs. */
export function notebookPen(editor: Editor, target: { midX: number; midY: number }) {
  const theme = editor.getCurrentTheme()
  const nearest = editor.getCurrentPageShapes().filter(s => s.type === 'text' && !s.meta.ai)
    .sort((a, b) => {
      const distance = (s: TLShape) => { const p = editor.getShapePageBounds(s); return p ? Math.hypot(Math.max(p.x - target.midX, 0, target.midX - p.maxX), Math.max(p.y - target.midY, 0, target.midY - p.maxY)) : Infinity }
      return distance(a) - distance(b)
    })[0]
  const props = nearest?.props as { size?: string; scale?: number; font?: string } | undefined
  const sizes: Record<string, number> = { s: 1.125, m: 1.5, l: 2.25, xl: 2.75 }
  return { family: getFontFamily(theme, props?.font || 'draw'), size: Math.min(48, Math.max(12, theme.fontSize * (sizes[props?.size || 'm'] || 1.5) * (props?.scale || 1))), lineHeight: theme.lineHeight }
}
interface Glyph { paths: PenPath[]; advance: number; weight: number }
const glyphCache = new Map<string, Glyph>()
function glyph(character: string, family: string, size: number): Glyph {
  const key = `${family}:${size}:${character}`
  const cached = glyphCache.get(key)
  if (cached) return cached
  const scale = 3, pad = 8
  const canvas = document.createElement('canvas'), measure = canvas.getContext('2d')!
  measure.font = `${size}px ${family}`
  const advance = measure.measureText(character).width
  canvas.width = Math.ceil((advance + pad * 2 + size * .5) * scale)
  canvas.height = Math.ceil((size * 1.7 + pad * 2) * scale)
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!
  ctx.font = `${size * scale}px ${family}`; ctx.fillStyle = 'black'; ctx.textBaseline = 'alphabetic'
  ctx.fillText(character, pad * scale, (pad + size) * scale)
  const w = canvas.width, h = canvas.height, pixels = ctx.getImageData(0, 0, w, h).data
  const ink = new Uint8Array(w * h)
  for (let i = 0; i < ink.length; i++) ink[i] = pixels[i * 4 + 3] > 100 ? 1 : 0
  const original = ink.slice(), around = [-w, -w + 1, 1, w + 1, w, w - 1, -1, -w - 1]
  // Zhang–Suen thinning preserves loops/junctions, giving actual pen trajectories rather than outlines.
  for (let iteration = 0; iteration < 60; iteration++) {
    let changed = false
    for (let pass = 0; pass < 2; pass++) {
      const remove: number[] = []
      for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
        const i = y * w + x
        if (!ink[i]) continue
        const p = around.map(d => ink[i + d]), count = p.reduce((a, b) => a + b, 0)
        if (count < 2 || count > 6) continue
        let transitions = 0
        for (let j = 0; j < 8; j++) if (!p[j] && p[(j + 1) % 8]) transitions++
        if (transitions !== 1) continue
        if (pass === 0 ? p[0] * p[2] * p[4] || p[2] * p[4] * p[6] : p[0] * p[2] * p[6] || p[0] * p[4] * p[6]) continue
        remove.push(i)
      }
      for (const i of remove) ink[i] = 0
      changed ||= remove.length > 0
    }
    if (!changed) break
  }
  // Do not turn each diagonal corner into a triangular junction: that creates thousands of tiny spurs.
  const neighbors = (i: number) => around.filter((d, index) => {
    if (!ink[i + d]) return false
    if (index % 2 === 0) return true
    return !ink[i + around[(index + 7) % 8]] && !ink[i + around[(index + 1) % 8]]
  }).map(d => i + d)
  const visited = new Set<string>(), paths: PenPath[] = [], weights: number[] = []
  const edge = (a: number, b: number) => a < b ? `${a}:${b}` : `${b}:${a}`
  const trace = (start: number, next: number) => {
    const indices = [start]; let previous = start, current = next
    while (true) {
      visited.add(edge(previous, current)); indices.push(current)
      const n = neighbors(current)
      if (n.length !== 2) break
      const forward = n.find(i => i !== previous)!
      if (visited.has(edge(current, forward))) break
      previous = current; current = forward
    }
    if (indices.length < 2) return
    const path: PenPath = indices.map(i => [(i % w) / scale - pad, Math.floor(i / w) / scale - pad])
    // Remove raster stair-stepping while keeping the glyph's shape and stroke junctions.
    const smooth = path.map((p, i) => i === 0 || i === path.length - 1 ? p : [(path[i - 1][0] + p[0] * 2 + path[i + 1][0]) / 4, (path[i - 1][1] + p[1] * 2 + path[i + 1][1]) / 4] as [number, number])
    paths.push(smooth.filter((_, i) => i % 2 === 0 || i === smooth.length - 1))
  }
  const points = [...ink.keys()].filter(i => ink[i])
  // Start at endpoints first, then trace the remaining closed loops.
  for (const i of [...points.filter(i => neighbors(i).length !== 2), ...points]) {
    if (!neighbors(i).length) {
      const x = (i % w) / scale - pad, y = Math.floor(i / w) / scale - pad
      paths.push([[x, y], [x + .05, y]])
    }
    for (const j of neighbors(i)) if (!visited.has(edge(i, j))) trace(i, j)
    if (weights.length < 120) {
      let distance = 9
      for (let dy = -7; dy <= 7; dy++) for (let dx = -7; dx <= 7; dx++) if (!original[i + dy * w + dx]) distance = Math.min(distance, Math.hypot(dx, dy))
      weights.push(Math.max(.8, (distance * 2 - .5) / scale))
    }
  }
  const result = { paths, advance, weight: weights.sort((a, b) => a - b)[Math.floor(weights.length / 2)] || 1.5 }
  glyphCache.set(key, result)
  return result
}
export async function notebookHandwriting(text: string, x: number, y: number, width: number, pen: ReturnType<typeof notebookPen>) {
  const loaded = await document.fonts.load(`${pen.size}px ${pen.family}`)
  if (!loaded.length && pen.family.includes('tldraw_draw')) {
    const face = await new FontFace('tldraw_draw', "url('/tldraw/fonts/Shantell_Sans-Informal_Regular.woff2')").load()
    document.fonts.add(face)
  }
  const paths: PenPath[] = [], weights: number[] = []
  let cx = x, cy = y
  for (const word of text.slice(0, 180).split(/(\s+)/)) {
    const letters = [...word].map(c => glyph(c, pen.family, pen.size))
    if (cx > x && cx + letters.reduce((n, g) => n + g.advance, 0) > x + width) { cx = x; cy += pen.size * pen.lineHeight }
    for (let i = 0; i < letters.length; i++) {
      if (word[i] === '\n') { cx = x; cy += pen.size * pen.lineHeight; continue }
      const g = letters[i]
      if (cx > x && cx + g.advance > x + width) { cx = x; cy += pen.size * pen.lineHeight }
      paths.push(...g.paths.map(p => p.map(([px, py]) => [cx + px, cy + py] as [number, number])))
      if (g.paths.length) weights.push(g.weight)
      cx += g.advance
    }
    await new Promise<void>(resolve => setTimeout(resolve, 0))
  }
  return { paths, width: weights.sort((a, b) => a - b)[Math.floor(weights.length / 2)] || 1.5 }
}
