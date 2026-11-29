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
  // Fine scan (16px) plus spots flush with the right and bottom margins, so free paper beside a
  // column of notes is found even when it is only just wide enough.
  const right = page.x + page.w - 40 - size.w
  const bottom = page.y + page.h - 40 - size.h
  for (let y = 150; y <= bottom; y += 16) {
    for (let x = 56; x <= right; x += 16) candidates.push({ x, y })
    candidates.push({ x: right, y })
  }
  for (let x = 56; x <= right; x += 16) candidates.push({ x, y: bottom })
  candidates.push({ x: right, y: bottom })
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
/**
 * Places a 3D model card: full size if the page has room, otherwise a slightly smaller card, so a
 * busy page still gets its model instead of an error.
 */
export function placeModelCard(source: Rect, occupied: Rect[], page = PAPER): Rect | null {
  for (const size of [
    { w: 240, h: 280 },
    { w: 210, h: 245 },
    { w: 180, h: 210 },
  ]) {
    const spot = placeAttachment(source, occupied, size, page)
    if (spot) return spot
  }
  return null
}
const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), Math.max(lo, hi))
/** Keeps a card fully on the sheet, shrinking it only when it is larger than the printable area. */
export function clampRectToPaper(rect: Rect, page = PAPER, margin = 40): Rect {
  const w = Math.min(rect.w, page.w - margin * 2),
    h = Math.min(rect.h, page.h - margin * 2)
  return {
    x: clamp(rect.x, page.x + margin, page.x + page.w - margin - w),
    y: clamp(rect.y, page.y + margin, page.y + page.h - margin - h),
    w,
    h,
  }
}
/**
 * Places an interactive widget beside the source notes on the 960×1320 sheet. Tries the requested
 * size, then gently smaller cards in free whitespace; a crowded page gets a card clamped beside the
 * source rather than one floating off-page into the grey gutter.
 */
export function placeWidgetOnPaper(
  source: Rect,
  occupied: Rect[],
  size: { w: number; h: number },
  page = PAPER,
  min = { w: 360, h: 280 }
): Rect {
  const fitted = clampRectToPaper({ x: 0, y: 0, ...size }, page)
  const aspect = fitted.h / fitted.w
  for (const scale of [1, 0.86, 0.74, 0.62]) {
    const w = Math.round(Math.max(min.w, fitted.w * scale))
    const s = { w, h: Math.round(Math.max(min.h, w * aspect)) }
    const p = placeAttachment(source, occupied, s, page)
    if (p) return p
  }
  const right = source.x + source.w + 32
  const fitsRight = right + fitted.w <= page.x + page.w - 40
  return clampRectToPaper(
    fitsRight
      ? { x: right, y: source.y, w: fitted.w, h: fitted.h }
      : { x: source.x, y: source.y + source.h + 32, w: fitted.w, h: fitted.h },
    page
  )
}
