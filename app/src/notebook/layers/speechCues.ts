const words = (text: string) => text.toLowerCase().normalize('NFKC').replace(/\b(is equal to|equals?)\b/g, '=').replace(/\b(multiplied by|times)\b/g, '*').replace(/\bplus\b/g, '+').replace(/\bminus\b/g, '-').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
/** Fed only by captions when their native audio reaches its scheduled playback time. */
export class SpeechCues {
  private heard = ''
  private speaking = false
  private played = false
  private endedAt = 0
  private waiters = new Set<() => void>()
  beginTurn() { this.heard = ''; this.played = false; this.endedAt = 0 }
  setSpeaking(speaking: boolean) {
    if (this.speaking === speaking) return
    this.speaking = speaking
    if (speaking) { this.played = true; this.endedAt = 0 }
    else this.endedAt = Date.now()
    for (const check of this.waiters) check()
  }
  hear(text: string) { this.heard = words(text); this.played = true; for (const check of this.waiters) check() }
  wait(cue: string, signal: AbortSignal) {
    const phrase = words(cue)
    return new Promise<void>((resolve, reject) => {
      const finish = (error?: unknown) => { clearTimeout(timer); clearInterval(settled); this.waiters.delete(check); signal.removeEventListener('abort', abort); error ? reject(error) : resolve() }
      const check = () => {
        if (phrase && this.heard.includes(phrase)) return finish()
        // A paraphrased/missing transcript must not discard the ink. Wait for actual playback
        // to settle before falling back, so a failed cue never draws ahead of the explanation.
        if (this.played && !this.speaking && this.endedAt && Date.now() - this.endedAt >= 750) finish()
      }
      const abort = () => finish(signal.reason || new DOMException('Canceled', 'AbortError'))
      const timer = setTimeout(() => finish(new Error('No matching spoken explanation was received for this mark.')), 30000)
      const settled = setInterval(check, 150)
      this.waiters.add(check); signal.addEventListener('abort', abort, { once: true })
      if (signal.aborted) abort(); else check()
    })
  }
}
