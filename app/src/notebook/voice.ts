import { authenticatedFetch } from '../ai/service'
import { recordStage } from '../ai/diagnostics'
import { cacheAudioExplanation, getCachedAudioExplanation } from './audioCache'
import { isNetworkBlocked } from './offGrid'
export interface Alignment {
  characters: string[]
  character_start_times_seconds: number[]
  character_end_times_seconds: number[]
}
export interface CaptionCue {
  text: string
  start: number
  end: number
}
/** Group provider character alignment into readable captions; no invented word timing. */
export function captionCues(alignment: Alignment): CaptionCue[] {
  const cues: CaptionCue[] = []
  let from = 0
  for (let i = 0; i < alignment.characters.length; i++) {
    const current = alignment.characters.slice(from, i + 1).join('')
    if (
      (current.length > 76 && /\s/.test(alignment.characters[i])) ||
      (/[.!?]/.test(alignment.characters[i]) &&
        (!alignment.characters[i + 1] || /\s/.test(alignment.characters[i + 1]))) ||
      i === alignment.characters.length - 1
    ) {
      cues.push({
        text: current.trim(),
        start: alignment.character_start_times_seconds[from],
        end: alignment.character_end_times_seconds[i],
      })
      from = i + 1
    }
  }
  return cues.filter((cue) => cue.text)
}
export class TutorVoice {
  private context: AudioContext | null = null
  private source: AudioBufferSourceNode | null = null
  private request: AbortController | null = null
  private revision = 0
  private frame = 0
  private lastText = ''
  muted = false
  speaking = false
  constructor(
    private update: (
      text: string,
      state: 'processing' | 'speaking' | 'text' | 'error' | 'idle',
      error?: string
    ) => void
  ) {}
  unlock() {
    this.context ??= new (window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext)()
    void this.context.resume()
    const buffer = this.context.createBuffer(1, 1, 22050)
    const source = this.context.createBufferSource()
    source.buffer = buffer
    source.connect(this.context.destination)
    source.start()
  }
  stop() {
    this.revision++
    this.request?.abort()
    this.request = null
    this.source?.stop()
    this.source = null
    cancelAnimationFrame(this.frame)
    this.speaking = false
  }
  dismiss() {
    this.stop()
    this.update('', 'idle')
  }
  replay() {
    this.unlock()
    void this.speak(this.lastText)
  }
  toggleMute() {
    this.muted = !this.muted
    if (this.muted) {
      this.stop()
      this.update(this.lastText, 'text')
    }
  }
  private async playDecodedAudio(
    text: string,
    audioBase64: string,
    alignment: Alignment | null | undefined,
    revision: number,
    startedAt: number,
    fromCache: boolean
  ) {
    if (revision !== this.revision) return
    if (!this.context || this.context.state !== 'running') {
      throw new Error('Tap replay to enable tutor audio.')
    }
    const bytes = Uint8Array.from(atob(audioBase64), (c) => c.charCodeAt(0))
    const buffer = await this.context.decodeAudioData(bytes.buffer)
    if (revision !== this.revision) return
    const source = this.context.createBufferSource()
    source.buffer = buffer
    source.connect(this.context.destination)
    this.source = source
    this.speaking = true
    const cues = alignment ? captionCues(alignment) : []
    const started = this.context.currentTime
    const tick = () => {
      if (revision !== this.revision) return
      const elapsed = this.context!.currentTime - started
      this.update(
        cues.find((c) => elapsed >= c.start && elapsed < c.end)?.text ||
          (cues.length ? '' : text),
        'speaking'
      )
      this.frame = requestAnimationFrame(tick)
    }
    source.onended = () => {
      if (revision === this.revision) {
        cancelAnimationFrame(this.frame)
        this.speaking = false
        this.update('', 'idle')
      }
    }
    recordStage({
      stage: fromCache ? 'speech-playback-cached' : 'speech-playback',
      ms: performance.now() - startedAt,
      outcome: 'ok',
    })
    try {
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('chalk-audio-played', { detail: { cached: fromCache, text } })
        )
      }
    } catch {
      /* Non-DOM environment. */
    }
    source.start()
    tick()
  }
  async speak(text: string) {
    this.stop()
    this.lastText = text
    if (!text.trim()) return
    if (this.muted) {
      this.update(text, 'text')
      return
    }
    const revision = this.revision
    const requestStarted = performance.now()

    // Check the local audio cache first so previously generated explanations replay 100% offline
    // and in Off-Grid mode with zero network requests.
    try {
      const cached = await getCachedAudioExplanation(text)
      if (revision !== this.revision) return
      if (cached) {
        await this.playDecodedAudio(
          text,
          cached.audioBase64,
          cached.alignment,
          revision,
          requestStarted,
          true
        )
        return
      }
    } catch {
      /* Fall back cleanly to text captions or online TTS below. */
      if (revision !== this.revision) return
    }

    if (isNetworkBlocked()) {
      this.update(text, 'text')
      return
    }

    this.request = new AbortController()
    this.update(text, 'processing')
    try {
      const response = await authenticatedFetch('/api/tts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: text.slice(0, 1600) }),
        signal: this.request.signal,
      })
      const data = await response.json()
      recordStage({
        stage: 'speech-request',
        ms: performance.now() - requestStarted,
        outcome: response.ok ? 'ok' : 'error',
      })
      if (!response.ok) throw new Error(data.error || 'Voice unavailable. Read your answer below.')
      if (revision !== this.revision) return
      if (typeof data.audio_base64 === 'string' && data.audio_base64) {
        void cacheAudioExplanation(text, data.audio_base64, data.alignment ?? null)
      }
      await this.playDecodedAudio(
        text,
        data.audio_base64,
        data.alignment,
        revision,
        requestStarted,
        false
      )
    } catch (error) {
      if (revision === this.revision)
        this.update(text, 'error', error instanceof Error ? error.message : 'Voice unavailable.')
    }
  }
}

export class SilenceDetector {
  private started: number
  private lastSpeech: number
  private heard = false
  private finished = false
  constructor(
    private finish: () => void,
    private threshold = 0.015,
    private silenceMs = 1800,
    now = performance.now()
  ) {
    this.started = now
    this.lastSpeech = now
  }
  sample(level: number, now = performance.now()) {
    if (this.finished) return true
    if (level >= this.threshold) {
      this.heard = true
      this.lastSpeech = now
    }
    if (
      (this.heard && now - this.lastSpeech >= this.silenceMs) ||
      now - this.started >= 30000 ||
      (!this.heard && now - this.started >= 10000)
    ) {
      this.finished = true
      this.finish()
      return true
    }
    return false
  }
}
