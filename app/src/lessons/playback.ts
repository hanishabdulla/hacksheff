/** One active clock for narration, handwriting, cursor motion and scripted controls. */
export class LessonPlayback {
  private stoppedAt: number | null = null
  private excluded = 0
  private listeners = new Set<(paused: boolean) => void>()
  constructor(private now: () => number = () => performance.now()) {}
  get paused() { return this.stoppedAt !== null }
  activeTime() { return (this.stoppedAt ?? this.now()) - this.excluded }
  pause() { if (this.paused) return; this.stoppedAt = this.now(); this.publish() }
  resume() { if (this.stoppedAt === null) return; this.excluded += this.now() - this.stoppedAt; this.stoppedAt = null; this.publish() }
  subscribe(listener: (paused: boolean) => void) { this.listeners.add(listener); listener(this.paused); return () => { this.listeners.delete(listener) } }
  private publish() { for (const listener of this.listeners) listener(this.paused) }
  wait(signal: AbortSignal): Promise<void> {
    signal.throwIfAborted()
    if (!this.paused) return Promise.resolve()
    return new Promise((resolve, reject) => {
      const abort = () => { this.listeners.delete(check); signal.removeEventListener('abort', abort); reject(signal.reason || new DOMException('Lesson canceled', 'AbortError')) }
      const check = (paused: boolean) => { if (!paused) { this.listeners.delete(check); signal.removeEventListener('abort', abort); resolve() } }
      this.listeners.add(check); signal.addEventListener('abort', abort, { once: true })
      if (signal.aborted) abort()
    })
  }
}
