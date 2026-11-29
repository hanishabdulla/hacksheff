export const PAGE_WIDTH = 960
export const PAGE_HEIGHT = 1320
export const PAGE_GAP = 32
export const PAGE_PADDING = 24
export const SIDE_MARGIN = 16
export function notebookLayout(
  width: number,
  height: number,
  count: number,
  requestedZoom?: number
) {
  // Pages can be zoomed past the viewport width (phones need ~100% to write); the notebook then
  // scrolls sideways as well as down.
  const widthFit = Math.max(0.1, (width - 48) / PAGE_WIDTH)
  const maxZoom = Math.max(2, widthFit)
  const fitZoom = Math.min(1, widthFit, Math.max(0.1, (height - 48) / PAGE_HEIGHT))
  const zoom = Math.max(fitZoom * 0.5, Math.min(maxZoom, requestedZoom ?? fitZoom))
  const pitch = PAGE_HEIGHT * zoom + PAGE_GAP
  const pageWidth = PAGE_WIDTH * zoom
  const left = Math.max(SIDE_MARGIN, (width - pageWidth) / 2)
  return {
    zoom,
    fitZoom,
    maxZoom,
    pitch,
    left,
    /** Scrollable content width: wider than the viewport only when zoomed past the page width. */
    contentWidth: Math.max(width, pageWidth + 2 * SIDE_MARGIN),
    totalHeight: Math.max(height, PAGE_PADDING * 2 + count * pitch - PAGE_GAP),
  }
}
export function pageAtScroll(
  scrollTop: number,
  viewportHeight: number,
  pitch: number,
  count: number
) {
  return Math.max(
    0,
    Math.min(count - 1, Math.floor((scrollTop + viewportHeight / 2 - PAGE_PADDING) / pitch))
  )
}
export function isOnPaper(point: { x: number; y: number }, inset = 0) {
  return (
    point.x >= inset &&
    point.x <= PAGE_WIDTH - inset &&
    point.y >= inset &&
    point.y <= PAGE_HEIGHT - inset
  )
}
export function clampToPaper(point: { x: number; y: number }, inset = 4) {
  return {
    x: Math.max(inset, Math.min(PAGE_WIDTH - inset, point.x)),
    y: Math.max(inset, Math.min(PAGE_HEIGHT - inset, point.y)),
  }
}
