export const PAGE_WIDTH = 960
export const PAGE_HEIGHT = 1320
export const PAGE_GAP = 32
export const PAGE_PADDING = 24
export function notebookLayout(
  width: number,
  height: number,
  count: number,
  requestedZoom?: number
) {
  const maxZoom = Math.min(2, Math.max(0.1, (width - 48) / PAGE_WIDTH))
  const fitZoom = Math.min(1, maxZoom, Math.max(0.1, (height - 48) / PAGE_HEIGHT))
  const zoom = Math.max(fitZoom * 0.5, Math.min(maxZoom, requestedZoom ?? fitZoom))
  const pitch = PAGE_HEIGHT * zoom + PAGE_GAP
  return {
    zoom,
    fitZoom,
    maxZoom,
    pitch,
    left: (width - PAGE_WIDTH * zoom) / 2,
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
