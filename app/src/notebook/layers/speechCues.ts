const words = (text: string) => text.toLowerCase().normalize('NFKC').replace(/\b(is equal to|equals?)\b/g, '=').replace(/\b(multiplied by|times)\b/g, '*').replace(/\bplus\b/g, '+').replace(/\bminus\b/g, '-').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
/** Fed only by captions when their native audio reaches its scheduled playback time. */
export class SpeechCues {
  private heard = ''
  private waiters = new Set<() => void>()
  beginTurn() { this.heard = '' }
  hear(text: string) { this.heard = words(text); for (const check of this.waiters) check() }
  wait(cue: string, signal: AbortSignal) {
    const phrase = words(cue)
    return new Promise<void>((resolve, reject) => {
      const finish = (error?: unknown) => { clearTimeout(timer); this.waiters.delete(check); signal.removeEventListener('abort', abort); error ? reject(error) : resolve() }
      const check = () => { if (phrase && this.heard.includes(phrase)) finish() }
      const abort = () => finish(signal.reason || new DOMException('Canceled', 'AbortError'))
      const timer = setTimeout(() => finish(new Error('The explanation did not reach this annotation cue. No early mark was drawn.')), 25000)
      this.waiters.add(check); signal.addEventListener('abort', abort, { once: true })
      if (signal.aborted) abort(); else check()
    })
  }
}
