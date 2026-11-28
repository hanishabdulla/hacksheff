export interface Rect {
  x: number
  y: number
  w: number
  h: number
}
export const PAPER = { x: 0, y: 0, w: 960, h: 1320 }
export function overlaps(a: Rect, b: Rect, gap = 20) {
  return (
    a.x < b.x + b.w + gap && a.x + a.w + gap > b.x && a.y < b.y + b.h + gap && a.y + a.h + gap > b.y
  )
}
/** Prefer right, below, left, above, then scan whitespace. Never silently overlap ink. */
export function placeAttachment(
  source: Rect,
  occupied: Rect[],
  size = { w: 240, h: 280 },
  page = PAPER
): Rect | null {
  const candidates = [
    { x: source.x + source.w + 32, y: source.y },
    { x: source.x, y: source.y + source.h + 32 },
    { x: source.x - size.w - 32, y: source.y },
    { x: source.x, y: source.y - size.h - 32 },
  ]
  for (let y = 150; y + size.h < page.h - 40; y += 40)
    for (let x = 56; x + size.w < page.w - 40; x += 40) candidates.push({ x, y })
  return (
    candidates
      .map((p) => ({ ...p, ...size }))
      .find(
        (p) =>
          p.x >= page.x + 40 &&
          p.y >= page.y + 40 &&
          p.x + p.w <= page.x + page.w - 40 &&
          p.y + p.h <= page.y + page.h - 40 &&
          occupied.every((o) => !overlaps(p, o))
      ) || null
  )
}
