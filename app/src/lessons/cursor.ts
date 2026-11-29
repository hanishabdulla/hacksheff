import type { Editor } from 'tldraw'
type Point = { x: number; y: number }
type Rect = Point & { w: number; h: number }
/** Page- and element-anchored tutor overlay; clicks invoke the application's actual handlers. */
export class GuidedCursor {
  private readonly root = document.createElement('div')
  private readonly aura = document.createElement('span')
  private readonly outline = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  private readonly path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  private readonly controller = new AbortController()
  private readonly reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
  private readonly abort = () => this.dispose()
  private frame = 0
  private current: Point | null = null
  private from: Point | null = null
  private target: (() => Point | null) | null = null
  private startedAt = 0
  private disposed = false
  constructor(private readonly editor: Editor, private readonly signal: AbortSignal, color = '#c87838') {
    signal.throwIfAborted()
    Object.assign(this.root.style, { position: 'fixed', left: '0', top: '0', width: '48px', height: '48px', pointerEvents: 'none', zIndex: '100000', opacity: '0', transition: 'opacity 200ms ease', willChange: 'transform, opacity' })
    this.root.dataset.guidedCursor = 'true'; this.root.setAttribute('aria-hidden', 'true')
    Object.assign(this.aura.style, { position: 'absolute', left: '1px', top: '-10.5px', width: '30px', height: '30px', borderRadius: '50%', background: `radial-gradient(circle, ${color}, transparent 70%)`, filter: 'blur(3px)', opacity: '.25', transition: 'transform 180ms ease, opacity 180ms ease' })
    const image = document.createElement('img')
    image.src = '/cursors/chalk-cursor.png'; image.alt = ''; image.draggable = false; image.width = 48; image.height = 48
    Object.assign(image.style, { width: '48px', height: '48px', position: 'relative', filter: `drop-shadow(0 0 4px ${color})` })
    this.root.append(this.aura, image)
    Object.assign(this.outline.style, { position: 'fixed', inset: '0', width: '100%', height: '100%', zIndex: '99999', pointerEvents: 'none', overflow: 'visible' })
    this.outline.setAttribute('aria-hidden', 'true'); this.outline.dataset.guidedLasso = 'true'
    this.path.setAttribute('fill', 'none'); this.path.setAttribute('stroke', color); this.path.setAttribute('stroke-width', '3.5'); this.path.setAttribute('stroke-linecap', 'round'); this.path.setAttribute('stroke-linejoin', 'round'); this.path.setAttribute('opacity', '.8')
    this.outline.append(this.path); document.body.append(this.outline, this.root)
    signal.addEventListener('abort', this.abort, { once: true })
    this.frame = requestAnimationFrame(this.tick)
  }
  private check() { this.controller.signal.throwIfAborted(); this.signal.throwIfAborted() }
  private tick = (now: number) => {
    if (this.disposed) return
    const destination = this.target?.()
    if (destination) {
      const fraction = this.reduced || !this.from ? 1 : Math.min(1, (now - this.startedAt) / 320)
      const eased = 1 - Math.pow(1 - fraction, 3)
      this.current = this.from ? { x: this.from.x + (destination.x - this.from.x) * eased, y: this.from.y + (destination.y - this.from.y) * eased } : destination
      this.root.style.transform = `translate3d(${this.current.x - 16.2}px,${this.current.y - 4.5}px,0)`
      this.root.style.opacity = '1'
    }
    this.frame = requestAnimationFrame(this.tick)
  }
  private animate(duration: number, update: (fraction: number) => void): Promise<void> {
    this.check()
    return new Promise((resolve, reject) => {
      let frame = 0
      const started = performance.now(), signal = this.controller.signal
      const finish = (error?: unknown) => { cancelAnimationFrame(frame); clearTimeout(timeout); signal.removeEventListener('abort', cancel); error ? reject(error) : resolve() }
      const cancel = () => finish(signal.reason || new DOMException('Cursor canceled', 'AbortError'))
      const timeout = setTimeout(() => finish(new Error('The guided cursor could not finish its move.')), duration + 3000)
      const tick = (now: number) => {
        try {
          this.check(); const fraction = Math.min(1, (now - started) / Math.max(1, duration)); update(fraction)
          if (fraction === 1) finish(); else frame = requestAnimationFrame(tick)
        } catch (error) { finish(error) }
      }
      signal.addEventListener('abort', cancel, { once: true }); frame = requestAnimationFrame(tick)
    })
  }
  private async move(target: () => Point | null) {
    this.check(); this.from = this.current; this.target = target; this.startedAt = performance.now()
    await this.animate(this.reduced ? 40 : 340, () => { if (!target()) throw new Error('This guided UI control is no longer visible.') })
  }
  page(point: Point): Promise<void> {
    return this.move(() => { const p = this.editor.pageToScreen(point); return Number.isFinite(p.x) && Number.isFinite(p.y) ? p : null })
  }
  async element(element: HTMLElement): Promise<void> {
    await this.move(() => {
      if (!element.isConnected) return null
      const box = element.getBoundingClientRect()
      return box.width > 0 && box.height > 0 ? { x: box.x + box.width / 2, y: box.y + box.height / 2 } : null
    })
  }
  async click(element: HTMLElement): Promise<void> {
    await this.element(element); this.check()
    if (element.matches(':disabled,[aria-disabled="true"]')) throw new Error('The guided control is not ready yet.')
    this.aura.style.transform = 'scale(1.5)'; this.aura.style.opacity = '.5'
    element.click(); this.path.setAttribute('d', '')
    await this.animate(this.reduced ? 40 : 180, () => {})
    this.aura.style.transform = 'scale(1)'; this.aura.style.opacity = '.25'
  }
  async lasso(bounds: Rect): Promise<Point[]> {
    this.check()
    const points = Array.from({ length: 41 }, (_, i) => {
      const angle = -Math.PI / 2 + i / 40 * Math.PI * 2
      return { x: bounds.x + bounds.w / 2 + Math.cos(angle) * (bounds.w / 2 + 14), y: bounds.y + bounds.h / 2 + Math.sin(angle) * (bounds.h / 2 + 14) }
    })
    await this.page(points[0])
    let current = points[0]
    this.from = null; this.target = () => this.editor.pageToScreen(current)
    await this.animate(this.reduced ? 180 : 1250, fraction => {
      const index = Math.min(39, Math.floor(fraction * 40)), within = fraction === 1 ? 1 : fraction * 40 - index
      current = { x: points[index].x + (points[index + 1].x - points[index].x) * within, y: points[index].y + (points[index + 1].y - points[index].y) * within }
      const visible = [...points.slice(0, index + 1), current].map(point => this.editor.pageToScreen(point))
      this.path.setAttribute('d', visible.map((point, i) => `${i ? 'L' : 'M'}${point.x.toFixed(2)},${point.y.toFixed(2)}`).join(' '))
    })
    return points
  }
  dispose() {
    if (this.disposed) return
    this.disposed = true; this.controller.abort(new DOMException('Cursor canceled', 'AbortError'))
    this.signal.removeEventListener('abort', this.abort); cancelAnimationFrame(this.frame)
    this.outline.remove(); this.root.style.opacity = '0'
    setTimeout(() => this.root.remove(), this.reduced ? 100 : 400)
  }
}
