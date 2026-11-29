import { Box, createShapeId, type Editor, type TLPageId, type TLShapeId } from 'tldraw'
import { type CanvasSnapshot } from '../../ai/canvasActions'
import { groundLayerMarks } from './grounding'
import { notebookHandwriting, notebookPen } from './notebookHandwriting'
import { PAPER } from '../placement'
import { teachingSpace } from './teachingSpace'
import { handwriting, pathLength, type PenPath } from './handwriting'
import { getPageShapes, LAYER_COLORS, ownsLayerMark, pageLayers, type ChalkLayer } from './sessions'
import type { ChalkMarkShape } from './ChalkMarkShape'
export type MarkKind = 'circle' | 'box' | 'underline' | 'highlight' | 'arrow' | 'note' | 'freehand' | 'sketch'
export interface LayerMark { kind: MarkKind; target: string; toTarget?: string; text?: string; points?: [number, number][]; spokenCue?: string; quote?: string; targetId?: string; strokes?: [number, number][][] }
export function validateMarks(raw: unknown): LayerMark[] {
  if (!Array.isArray(raw) || !raw.length || raw.length > 6) throw new Error('Request 1–6 precise marks at a time.')
  return raw.map(value => {
    if (!value || typeof value !== 'object') throw new Error('Invalid mark.')
    const v = value as Record<string, unknown>
    if (Object.keys(v).some(k => !['kind', 'target', 'toTarget', 'text', 'points', 'spokenCue', 'quote', 'targetId', 'strokes'].includes(k))) throw new Error('Unsupported mark property.')
    if (!['circle', 'box', 'underline', 'highlight', 'arrow', 'note', 'freehand', 'sketch'].includes(String(v.kind))) throw new Error('Unsupported annotation.')
    if (typeof v.target !== 'string' || !v.target.trim() || v.target.length > 400) throw new Error('Describe the exact existing page target.')
    if (v.kind === 'arrow' && (typeof v.toTarget !== 'string' || !v.toTarget.trim() || v.toTarget.length > 400)) throw new Error('An arrow needs two existing targets.')
    if (v.kind === 'note' && (typeof v.text !== 'string' || !v.text.trim() || v.text.length > 180)) throw new Error('Keep handwritten notes to 180 characters.')
    if (v.kind === 'freehand' && (!Array.isArray(v.points) || v.points.length < 2 || v.points.length > 100 || v.points.some(p => !Array.isArray(p) || p.length !== 2 || p.some(n => typeof n !== 'number' || !Number.isFinite(n) || n < 0 || n > 1000)))) throw new Error('Freehand needs 2–100 bounded coordinate pairs.')
    if (v.kind === 'sketch' && (!Array.isArray(v.strokes) || !v.strokes.length || v.strokes.length > 12 || v.strokes.some(path => !Array.isArray(path) || path.length < 2 || path.length > 64 || path.some(p => !Array.isArray(p) || p.length !== 2 || p.some(n => typeof n !== 'number' || !Number.isFinite(n) || n < 0 || n > 1000))))) throw new Error('A sketch needs 1–12 bounded pen paths of 2–64 points each.')
    for (const key of ['spokenCue', 'quote', 'targetId']) if (v[key] !== undefined && (typeof v[key] !== 'string' || !(v[key] as string).trim() || (v[key] as string).length > 180)) throw new Error(`Invalid ${key}.`)
    return v as unknown as LayerMark
  })
}
export function markPaths(mark: LayerMark, box: Box, to?: Box, noteBox?: Box): PenPath[] {
  const x = box.x, y = box.y, w = box.w, h = box.h
  switch (mark.kind) {
    case 'circle': return [Array.from({ length: 81 }, (_, i) => {
      const t = i / 80 * Math.PI * 2
      return [x + w / 2 + Math.cos(t) * (w / 2 + 3) * (1 + Math.sin(t * 3 + .4) * .015), y + h / 2 + Math.sin(t) * (h / 2 + 4) * (1 + Math.cos(t * 4 + .8) * .019)]
    })]
    case 'box': return [[[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]]]
    case 'underline': return [[[x, y + h], [x + w, y + h]]]
    case 'highlight': return [[[x, y + h * .56], [x + w, y + h * .56]]]
    case 'arrow': {
      if (!to) throw new Error('Arrow endpoint was not grounded.')
      const a: [number, number] = [box.midX, box.midY], b: [number, number] = [to.midX, to.midY]
      const angle = Math.atan2(b[1] - a[1], b[0] - a[0]), tip = 12
      return [[a, b], [[b[0] - tip * Math.cos(angle - .45), b[1] - tip * Math.sin(angle - .45)], b], [[b[0] - tip * Math.cos(angle + .45), b[1] - tip * Math.sin(angle + .45)], b]]
    }
    case 'note': { const p = noteBox || box; return handwriting(mark.text!, p.x, p.y, p.w - 12) }
    case 'freehand': { const area = noteBox || box; return [mark.points!.map(([px, py]) => [area.x + px / 1000 * area.w, area.y + py / 1000 * area.h])] }
    case 'sketch': { const area = noteBox || box; return mark.strokes!.map(path => path.map(([px, py]) => [area.x + px / 1000 * area.w, area.y + py / 1000 * area.h])) }
  }
}
export class LayerDrawing {
  private controller = new AbortController()
  private pending = new Set<TLShapeId>()
  private seen = new Set<string>()
  private count = 0
  constructor(private editor: Editor, readonly pageId: TLPageId, readonly layer: ChalkLayer) {}
  cancel() {
    this.controller.abort()
    const ids = [...this.pending].filter(id => this.editor.getShape(id))
    this.editor.run(() => this.editor.deleteShapes(ids), { ignoreShapeLock: true, history: 'ignore' })
    this.pending.clear()
  }
  private check() {
    this.controller.signal.throwIfAborted()
    if (this.editor.getCurrentPageId() !== this.pageId || !Object.values(pageLayers(this.editor, this.pageId).sessions).some(s => s.id === this.layer.id && s.visible)) throw new DOMException('Session changed', 'AbortError')
  }
  async pointWhenSpoken(cue: string, wait: (cue: string, signal: AbortSignal) => Promise<void>) {
    this.check(); await wait(cue, this.controller.signal); this.check()
  }
  async prepare(raw: unknown, snapshot: CanvasSnapshot, countInk = true) {
    this.check()
    const marks = validateMarks(raw)
    if (countInk && this.count + marks.length > 30) throw new Error('Enough marks for now. Review the existing marks before continuing.')
    const grounded = await groundLayerMarks(this.editor, snapshot, marks, this.controller.signal)
    this.check()
    return { marks, grounded, snapshot }
  }
  async draw(raw: unknown, snapshot: CanvasSnapshot, tutorStyle: 'tutor' | 'explain') {
    return this.drawPrepared(await this.prepare(raw, snapshot), tutorStyle)
  }
  async drawPrepared({ marks, grounded, snapshot }: Awaited<ReturnType<LayerDrawing['prepare']>>, tutorStyle: 'tutor' | 'explain', whenSpoken?: (cue: string, signal: AbortSignal) => Promise<void>, onPoint?: (point: { x: number; y: number }) => void, onMarkError?: (error: Error) => void) {
    this.check()
    let added = 0
    const errors: string[] = []
    for (const original of marks) {
      try {
        this.check()
        const hint = /force|torque|gravity/i.test(original.target) ? 'Which direction does this force act?' : /equation|formula|term/i.test(original.target) ? 'Which quantities are related here?' : 'What changes, and what stays the same?'
        const mark = tutorStyle === 'tutor' && original.kind === 'note' ? { ...original, text: hint } : original
        const { spokenCue: _cue, quote: _quote, targetId: _target, ...identity } = mark
        const signature = JSON.stringify(identity)
        if (this.seen.has(signature)) continue
        const existing = getPageShapes(this.editor, this.pageId).filter(s => ownsLayerMark(s, this.pageId, this.layer.id))
        if (existing.some(s => s.meta.chalkSignature === signature && (s.props as ChalkMarkShape['props']).progress === 1)) { this.seen.add(signature); continue }
        const pen = notebookPen(this.editor, grounded.get(mark.target)!)
        let noteBox: Box | undefined
        if (['note', 'sketch', 'freehand'].includes(mark.kind)) {
          const width = mark.kind === 'note' ? Math.min(340, Math.max(180, mark.text!.length * pen.size * .5)) : 220
          const height = mark.kind === 'note' ? Math.ceil(mark.text!.length * pen.size * .6 / width) * pen.size * pen.lineHeight + pen.size * .6 : 140
          const slot = await teachingSpace(this.editor, snapshot, grounded.get(mark.target)!, { w: width, h: height })
          if (!slot) throw new Error('No clear paper is available beside this concept. Use a highlight or pointer instead.')
          noteBox = slot
        }
        const lettering = mark.kind === 'note' ? await notebookHandwriting(mark.text!, noteBox!.x, noteBox!.y, noteBox!.w - 12, pen) : null
        if (whenSpoken) await whenSpoken(mark.spokenCue || mark.target, this.controller.signal)
        const focus = noteBox || grounded.get(mark.toTarget || mark.target)!
        onPoint?.({ x: focus.midX, y: focus.midY })
        const inset = mark.kind === 'highlight' ? 16 : 5
        // Straight strokes stay straight. Only the overall oval has a gentle hand-drawn asymmetry.
        const paths = (lettering?.paths || markPaths(mark, grounded.get(mark.target)!, mark.toTarget ? grounded.get(mark.toTarget) : undefined, noteBox))
          .map(path => path.map(([x, y]) => [Math.max(inset, Math.min(PAPER.w - inset, x)), Math.max(inset, Math.min(PAPER.h - inset, y))] as [number, number]))
        this.check()
        if (!paths.length || paths.length > 1600 || paths.some(path => path.length < 2 || path.length > 1024 || path.some(point => point.some(n => !Number.isFinite(n))))) throw new Error('This note could not be converted into readable pen strokes. Try a shorter note.')
        const points = paths.flat(), xs = points.map(p => p[0]), ys = points.map(p => p[1])
        const x = Math.min(...xs) - 3, y = Math.min(...ys) - 3
        const id = createShapeId(), color = LAYER_COLORS.find(c => c.id === this.layer.color)!.hex
        try {
          this.pending.add(id)
          this.editor.run(() => this.editor.createShape<ChalkMarkShape>({
            id, type: 'chalk-mark', x, y, isLocked: true, opacity: mark.kind === 'highlight' ? .3 : .94,
            props: { w: Math.max(...xs) - x + 3, h: Math.max(...ys) - y + 3, paths: JSON.stringify(paths.map(p => p.map(([px, py]) => [px - x, py - y]))), color, width: mark.kind === 'highlight' ? Math.max(14, Math.min(28, grounded.get(mark.target)!.h * .72)) : lettering?.width || 3.5, progress: 0 },
            meta: { ai: true, chalkLayer: { pageId: this.pageId, sessionId: this.layer.id }, chalkSignature: signature, text: mark.text || '', markKind: mark.kind, chalkPenVersion: 3 },
          }), { history: 'ignore' })
          const length = paths.reduce((n, path) => n + pathLength(path), 0)
          const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
          const duration = reduce ? 180 : Math.max(500, Math.min(mark.kind === 'note' ? 4500 : 1200, length * (mark.kind === 'note' ? 2.8 : 1.25)))
          await new Promise<void>((resolve, reject) => {
            const started = performance.now(), signal = this.controller.signal
            let frame = 0, last = 0
            const abort = () => { cancelAnimationFrame(frame); reject(signal.reason) }
            signal.addEventListener('abort', abort, { once: true })
            const tick = (now: number) => {
              try {
                this.check()
                const progress = Math.min(1, (now - started) / duration)
                if (now - last > 35 || progress === 1) {
                  this.editor.run(() => this.editor.updateShape<ChalkMarkShape>({ id, type: 'chalk-mark', props: { progress } }), { ignoreShapeLock: true, history: 'ignore' })
                  last = now
                }
                if (progress < 1) frame = requestAnimationFrame(tick)
                else { signal.removeEventListener('abort', abort); resolve() }
              } catch (error) { signal.removeEventListener('abort', abort); reject(error) }
            }
            frame = requestAnimationFrame(tick)
          })
        } catch (error) {
          this.editor.run(() => this.editor.deleteShapes([id]), { ignoreShapeLock: true, history: 'ignore' })
          throw error
        } finally { this.pending.delete(id) }
        this.seen.add(signature); this.count++; added++
      } catch (error) {
        this.check() // Cancellation stops the batch; a failed individual mark does not.
        const failure = error instanceof Error ? error : new Error('Could not draw this mark.')
        errors.push(failure.message); onMarkError?.(failure)
      }
    }
    return { response: { ok: !errors.length, added, errors }, actionLabel: 'Drawing on your page' }
  }
}
