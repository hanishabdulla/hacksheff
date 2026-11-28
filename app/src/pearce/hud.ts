import { PINCH_ENGAGE_RATIO, PINCH_RELEASE_RATIO } from './pose'
import type { GestureFrame, PartCallout, TrackedHand, TrackingSnapshot } from './types'

/**
 * Container-scoped minimal geometric HUD overlay for Chalk's integrated Pearce viewer.
 * Never renders video, face, or hand skeletons — only clean ink cursors & CAD callouts.
 */
function traceRoundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const radius = Math.min(r, w * 0.5, h * 0.5)
  if (typeof ctx.roundRect === 'function') {
    ctx.roundRect(x, y, w, h, radius)
    return
  }
  ctx.moveTo(x + radius, y)
  ctx.arcTo(x + w, y, x + w, y + h, radius)
  ctx.arcTo(x + w, y + h, x, y + h, radius)
  ctx.arcTo(x, y + h, x, y, radius)
  ctx.arcTo(x, y, x + w, y, radius)
  ctx.closePath()
}

export class PearceHudRenderer {
  private canvas: HTMLCanvasElement
  private ctx: CanvasRenderingContext2D
  private resizeObserver: ResizeObserver
  private dpr = 1
  private width = 1
  private height = 1
  private hadContent = true

  constructor(canvas: HTMLCanvasElement, container: HTMLElement) {
    this.canvas = canvas
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('2D HUD canvas context unavailable')
    this.ctx = ctx

    const sync = () => {
      const coarse =
        typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(pointer: coarse)').matches
      this.dpr = Math.min(window.devicePixelRatio || 1, coarse ? 1.5 : 2)
      const cw = container.clientWidth
      const ch = container.clientHeight
      if (cw > 0 && ch > 0) {
        this.width = cw
        this.height = ch
      } else {
        const r = container.getBoundingClientRect()
        this.width = Math.max(1, r.width)
        this.height = Math.max(1, r.height)
      }
      this.canvas.width = Math.floor(this.width * this.dpr)
      this.canvas.height = Math.floor(this.height * this.dpr)
      this.hadContent = true
    }
    sync()
    this.resizeObserver = new ResizeObserver(sync)
    this.resizeObserver.observe(container)
  }

  render(
    snapshot: TrackingSnapshot,
    gesture: GestureFrame,
    callout: PartCallout | null,
    isDarkTheme: boolean
  ): void {
    const hasEdges =
      snapshot.edges.left > 0.02 ||
      snapshot.edges.right > 0.02 ||
      snapshot.edges.top > 0.02 ||
      snapshot.edges.bottom > 0.02
    const hasContent =
      hasEdges ||
      Boolean(gesture.connector) ||
      snapshot.hands.length > 0 ||
      Boolean(gesture.dwell && gesture.dwell.progress > 0.04) ||
      Boolean(callout)

    if (!hasContent && !this.hadContent) return
    const ctx = this.ctx
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0)
    ctx.clearRect(0, 0, this.width, this.height)
    this.hadContent = hasContent
    if (!hasContent) return

    const fg = isDarkTheme ? '244, 246, 251' : '48, 52, 59'
    const accent = isDarkTheme ? '183, 199, 223' : '70, 86, 117'
    const bg = isDarkTheme ? '16, 20, 28' : '252, 250, 245'

    // Subtle edge proximity gradient indicators
    const drawEdge = (edge: 'left' | 'right' | 'top' | 'bottom', strength: number) => {
      if (strength <= 0.02) return
      ctx.save()
      const alpha = (strength * 0.28).toFixed(3)
      let grad: CanvasGradient
      if (edge === 'left') {
        grad = ctx.createLinearGradient(0, 0, 36, 0)
        grad.addColorStop(0, `rgba(${accent}, ${alpha})`)
        grad.addColorStop(1, `rgba(${accent}, 0)`)
        ctx.fillStyle = grad
        ctx.fillRect(0, 0, 36, this.height)
      } else if (edge === 'right') {
        grad = ctx.createLinearGradient(this.width, 0, this.width - 36, 0)
        grad.addColorStop(0, `rgba(${accent}, ${alpha})`)
        grad.addColorStop(1, `rgba(${accent}, 0)`)
        ctx.fillStyle = grad
        ctx.fillRect(this.width - 36, 0, 36, this.height)
      } else if (edge === 'top') {
        grad = ctx.createLinearGradient(0, 0, 0, 36)
        grad.addColorStop(0, `rgba(${accent}, ${alpha})`)
        grad.addColorStop(1, `rgba(${accent}, 0)`)
        ctx.fillStyle = grad
        ctx.fillRect(0, 0, this.width, 36)
      } else {
        grad = ctx.createLinearGradient(0, this.height, 0, this.height - 36)
        grad.addColorStop(0, `rgba(${accent}, ${alpha})`)
        grad.addColorStop(1, `rgba(${accent}, 0)`)
        ctx.fillStyle = grad
        ctx.fillRect(0, this.height - 36, this.width, 36)
      }
      ctx.restore()
    }
    drawEdge('left', snapshot.edges.left)
    drawEdge('right', snapshot.edges.right)
    drawEdge('top', snapshot.edges.top)
    drawEdge('bottom', snapshot.edges.bottom)

    if (gesture.connector) {
      const ax = gesture.connector.a.x * this.width
      const ay = gesture.connector.a.y * this.height
      const bx = gesture.connector.b.x * this.width
      const by = gesture.connector.b.y * this.height

      ctx.save()
      ctx.strokeStyle = `rgba(${accent}, 0.6)`
      ctx.lineWidth = 1.1
      ctx.setLineDash([4, 4])
      ctx.beginPath()
      ctx.moveTo(ax, ay)
      ctx.lineTo(bx, by)
      ctx.stroke()
      ctx.setLineDash([])

      const mx = (ax + bx) * 0.5
      const my = (ay + by) * 0.5
      ctx.font = '600 11px -apple-system, BlinkMacSystemFont, sans-serif'
      const label = gesture.connector.label
      const tw = ctx.measureText(label).width
      const padX = 9
      const pillH = 22

      ctx.fillStyle = `rgba(${bg}, 0.92)`
      ctx.strokeStyle = `rgba(${accent}, 0.45)`
      ctx.lineWidth = 1
      ctx.beginPath()
      traceRoundRect(ctx, mx - tw / 2 - padX, my - pillH / 2, tw + padX * 2, pillH, 999)
      ctx.fill()
      ctx.stroke()

      ctx.fillStyle = `rgba(${fg}, 0.95)`
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillText(label, mx, my + 0.5)
      ctx.restore()
    }

    for (const hand of snapshot.hands) {
      this.drawHandGlyph(ctx, hand, fg, accent)
    }

    if (gesture.dwell && gesture.dwell.progress > 0.04) {
      const cx = gesture.dwell.anchor.x * this.width
      const cy = gesture.dwell.anchor.y * this.height
      const r = 24
      const start = -Math.PI / 2
      const end = start + Math.PI * 2 * gesture.dwell.progress

      ctx.save()
      ctx.strokeStyle = `rgba(${accent}, 0.92)`
      ctx.lineWidth = 2
      ctx.beginPath()
      ctx.arc(cx, cy, r, start, end)
      ctx.stroke()

      ctx.font = '600 10px -apple-system, BlinkMacSystemFont, sans-serif'
      ctx.fillStyle = `rgba(${fg}, 0.85)`
      ctx.textAlign = 'center'
      ctx.textBaseline = 'top'
      ctx.fillText(gesture.dwell.kind === 'reset' ? 'Reset view' : 'Switch mode', cx, cy + r + 8)
      ctx.restore()
    }

    if (callout) {
      this.drawPartCallout(ctx, callout, fg, accent, bg)
    }
  }

  private drawHandGlyph(
    ctx: CanvasRenderingContext2D,
    hand: TrackedHand,
    fg: string,
    accent: string
  ): void {
    const x = hand.x * this.width
    const y = hand.y * this.height
    const a = hand.alpha
    if (a <= 0.01) return

    ctx.save()
    if (hand.pose === 'point') {
      const s = 11
      const gap = 4
      ctx.strokeStyle = `rgba(${accent}, ${(0.92 * a).toFixed(3)})`
      ctx.lineWidth = 1.4
      ctx.beginPath()
      ctx.moveTo(x - s, y)
      ctx.lineTo(x - gap, y)
      ctx.moveTo(x + gap, y)
      ctx.lineTo(x + s, y)
      ctx.moveTo(x, y - s)
      ctx.lineTo(x, y - gap)
      ctx.moveTo(x, y + gap)
      ctx.lineTo(x, y + s)
      ctx.stroke()
      ctx.fillStyle = `rgba(${fg}, ${(0.95 * a).toFixed(3)})`
      ctx.beginPath()
      ctx.arc(x, y, 1.8, 0, Math.PI * 2)
      ctx.fill()
    } else if (hand.pose === 'fist') {
      const half = 6
      ctx.fillStyle = `rgba(${accent}, ${(0.92 * a).toFixed(3)})`
      ctx.fillRect(x - half, y - half, half * 2, half * 2)
      ctx.strokeStyle = `rgba(${fg}, ${(0.35 * a).toFixed(3)})`
      ctx.lineWidth = 1
      ctx.strokeRect(x - half - 5, y - half - 5, (half + 5) * 2, (half + 5) * 2)
    } else if (hand.pinching) {
      ctx.fillStyle = `rgba(${accent}, ${(0.98 * a).toFixed(3)})`
      ctx.beginPath()
      ctx.arc(x, y, 5.2, 0, Math.PI * 2)
      ctx.fill()
      ctx.strokeStyle = `rgba(${accent}, ${(0.5 * a).toFixed(3)})`
      ctx.lineWidth = 1.2
      ctx.beginPath()
      ctx.arc(x, y, 10.5, 0, Math.PI * 2)
      ctx.stroke()
    } else {
      const normApproach = Math.max(
        0,
        Math.min(1, (hand.pinchRatio - PINCH_ENGAGE_RATIO) / (1.05 - PINCH_ENGAGE_RATIO))
      )
      const outerR = 8 + normApproach * 14
      const approaching = hand.pinchRatio < PINCH_RELEASE_RATIO * 1.35
      ctx.strokeStyle = `rgba(${accent}, ${((approaching ? 0.8 : 0.45) * a).toFixed(3)})`
      ctx.lineWidth = 1.25
      ctx.beginPath()
      ctx.arc(x, y, outerR, 0, Math.PI * 2)
      ctx.stroke()
      ctx.fillStyle = `rgba(${fg}, ${((approaching ? 0.85 : 0.35) * a).toFixed(3)})`
      ctx.beginPath()
      ctx.arc(x, y, 2.2, 0, Math.PI * 2)
      ctx.fill()
    }
    ctx.restore()
  }

  private drawPartCallout(
    ctx: CanvasRenderingContext2D,
    callout: PartCallout,
    fg: string,
    accent: string,
    bg: string
  ): void {
    const ax = callout.anchorScreen.x * this.width
    const ay = callout.anchorScreen.y * this.height
    const dirX = ax > this.width * 0.65 ? -1 : 1
    const kneeX = ax + dirX * 32
    const kneeY = ay - 32
    const endX = kneeX + dirX * 150

    ctx.save()
    ctx.fillStyle = `rgba(${accent}, 0.95)`
    ctx.beginPath()
    ctx.arc(ax, ay, 3.2, 0, Math.PI * 2)
    ctx.fill()

    ctx.strokeStyle = `rgba(${accent}, 0.72)`
    ctx.lineWidth = 1.1
    ctx.beginPath()
    ctx.moveTo(ax, ay)
    ctx.lineTo(kneeX, kneeY)
    ctx.lineTo(endX, kneeY)
    ctx.stroke()

    const textX = dirX > 0 ? kneeX + 6 : endX + 4
    ctx.font = '600 11px -apple-system, BlinkMacSystemFont, sans-serif'
    ctx.fillStyle = `rgba(${bg}, 0.88)`
    ctx.beginPath()
    traceRoundRect(ctx, textX - 6, kneeY - 21, 152, 19, 4)
    ctx.fill()
    ctx.fillStyle = `rgba(${fg}, 0.96)`
    ctx.textAlign = 'left'
    ctx.textBaseline = 'bottom'
    ctx.fillText(callout.name, textX, kneeY - 5)

    ctx.font = '500 9.5px ui-monospace, SFMono-Regular, Menlo, monospace'
    ctx.fillStyle = `rgba(${fg}, 0.62)`
    ctx.textBaseline = 'top'
    const sub = callout.grabbed
      ? `${callout.dimensions} · moving`
      : `${callout.dimensions} · pinch to pull`
    ctx.fillText(sub, textX, kneeY + 5)
    ctx.restore()
  }

  dispose(): void {
    this.resizeObserver.disconnect()
  }
}
