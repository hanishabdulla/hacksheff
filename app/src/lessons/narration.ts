import { claimVoice, releaseVoice } from '../ai/voiceFocus'
import { MAX_AUDIO_CLIP_BYTES } from '../notebook/audioCache'
import { isNetworkBlocked, OFF_GRID_CHANGE_EVENT } from '../notebook/offGrid'

type NarrationMode = 'prepared-audio' | 'device-speech' | 'captions'
export interface PreparedNarrationOptions {
  signal: AbortSignal
  onProgress: (fraction: number) => void
  onCaption: (text: string) => void
  onMode: (mode: NarrationMode) => void
  waitCaptionAdvance: () => Promise<void>
}
const CACHE = 'markr-guided-narration-v1'
const clean = (text: string) => text.replace(/\s+/g, ' ').trim()
const aborted = (signal: AbortSignal) => signal.reason || new DOMException('Narration canceled', 'AbortError')

async function boundedResponse(response: Response, signal: AbortSignal): Promise<Blob | null> {
  if (!response.ok || Number(response.headers.get('Content-Length')) > MAX_AUDIO_CLIP_BYTES) return null
  const reader = response.body?.getReader()
  if (!reader) return null
  const chunks: Uint8Array<ArrayBuffer>[] = []
  let length = 0
  try {
    while (true) {
      signal.throwIfAborted()
      const { done, value } = await reader.read()
      if (done) break
      length += value.byteLength
      if (length > MAX_AUDIO_CLIP_BYTES) { await reader.cancel(); return null }
      chunks.push(new Uint8Array(value))
    }
  } finally { reader.releaseLock() }
  return length ? new Blob(chunks, { type: response.headers.get('Content-Type') || 'audio/wav' }) : null
}
async function localAsset(url: string, signal: AbortSignal): Promise<Blob | null> {
  try {
    const cached = typeof caches === 'undefined' ? undefined : await caches.match(url)
    if (cached) {
      const blob = await boundedResponse(cached, signal)
      if (blob) return blob
    }
  } catch { signal.throwIfAborted() }
  if (isNetworkBlocked()) return null
  const fetchController = new AbortController()
  const cancel = () => fetchController.abort(aborted(signal))
  signal.addEventListener('abort', cancel, { once: true })
  const blocked = () => { if (isNetworkBlocked()) fetchController.abort() }
  window.addEventListener(OFF_GRID_CHANGE_EVENT, blocked); window.addEventListener('offline', blocked)
  const timeout = setTimeout(() => fetchController.abort(), 5000)
  try {
    signal.throwIfAborted()
    const response = await fetch(url, { signal: fetchController.signal, credentials: 'same-origin' })
    const blob = await boundedResponse(response, fetchController.signal)
    if (blob && typeof caches !== 'undefined') {
      // A cache failure must not prevent local playback (private browsing / full storage).
      try { const cache = await caches.open(CACHE); await cache.put(url, new Response(blob)) } catch { /* optional */ }
    }
    return blob
  } catch { signal.throwIfAborted(); return null }
  finally { clearTimeout(timeout); signal.removeEventListener('abort', cancel); window.removeEventListener(OFF_GRID_CHANGE_EVENT, blocked); window.removeEventListener('offline', blocked) }
}
function abortable<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const cancel = () => reject(aborted(signal))
    if (signal.aborted) return cancel()
    signal.addEventListener('abort', cancel, { once: true })
    operation.then(value => { signal.removeEventListener('abort', cancel); resolve(value) }, error => { signal.removeEventListener('abort', cancel); reject(error) })
  })
}
async function playClip(blob: Blob, options: PreparedNarrationOptions, signal: AbortSignal) {
  const url = URL.createObjectURL(blob), audio = new Audio(url)
  audio.preload = 'auto'
  let frame = 0
  try {
    await new Promise<void>((resolve, reject) => {
      let watchdog: ReturnType<typeof setTimeout>
      const finish = (error?: unknown) => {
        clearTimeout(watchdog); cancelAnimationFrame(frame)
        signal.removeEventListener('abort', cancel)
        audio.onended = null; audio.onerror = null; audio.onloadedmetadata = null
        error ? reject(error) : resolve()
      }
      const cancel = () => finish(aborted(signal))
      const tick = () => {
        if (signal.aborted) return cancel()
        if (Number.isFinite(audio.duration) && audio.duration > 0) options.onProgress(Math.min(1, audio.currentTime / audio.duration))
        frame = requestAnimationFrame(tick)
      }
      audio.onended = () => { options.onProgress(1); finish() }
      audio.onerror = () => finish(new Error('Prepared audio could not be played.'))
      audio.onloadedmetadata = () => {
        clearTimeout(watchdog)
        watchdog = setTimeout(() => finish(new Error('Prepared audio playback stalled.')), Math.min(180000, Math.max(15000, audio.duration * 2000 + 8000)))
      }
      watchdog = setTimeout(() => finish(new Error('Prepared audio did not become ready.')), 6000)
      signal.addEventListener('abort', cancel, { once: true })
      if (signal.aborted) return cancel()
      void audio.play().then(() => { if (signal.aborted) return cancel(); options.onMode('prepared-audio'); frame = requestAnimationFrame(tick) }, error => finish(error))
    })
  } finally { cancelAnimationFrame(frame); audio.pause(); audio.removeAttribute('src'); audio.load(); URL.revokeObjectURL(url) }
}
async function localEnglishVoice(signal: AbortSignal): Promise<SpeechSynthesisVoice | undefined> {
  if (!('speechSynthesis' in window)) return undefined
  const find = () => speechSynthesis.getVoices().find(voice => voice.localService && /^en(?:-|$)/i.test(voice.lang))
  const available = find()
  if (available) return available
  await abortable(new Promise<void>(resolve => {
    const done = () => { clearTimeout(timer); speechSynthesis.removeEventListener('voiceschanged', done); resolve() }
    const timer = setTimeout(done, 600)
    speechSynthesis.addEventListener('voiceschanged', done, { once: true })
  }), signal)
  return find()
}
async function speakLocally(text: string, voice: SpeechSynthesisVoice, options: PreparedNarrationOptions, signal: AbortSignal) {
  const utterance = new SpeechSynthesisUtterance(text)
  utterance.voice = voice; utterance.lang = voice.lang; utterance.rate = 1
  await new Promise<void>((resolve, reject) => {
    const finish = (error?: unknown) => { clearTimeout(timeout); signal.removeEventListener('abort', cancel); utterance.onstart = null; utterance.onboundary = null; utterance.onend = null; utterance.onerror = null; error ? reject(error) : resolve() }
    const cancel = () => { speechSynthesis.cancel(); finish(aborted(signal)) }
    const timeout = setTimeout(() => { speechSynthesis.cancel(); finish(new Error('Device speech did not finish.')) }, 120000)
    utterance.onstart = () => options.onMode('device-speech')
    utterance.onboundary = event => options.onProgress(Math.max(0, Math.min(1, event.charIndex / Math.max(1, text.length))))
    utterance.onend = () => { options.onProgress(1); finish() }
    utterance.onerror = () => finish(new Error('Local English device speech is unavailable.'))
    signal.addEventListener('abort', cancel, { once: true })
    if (signal.aborted) return cancel()
    speechSynthesis.speak(utterance)
  })
}
/** Prepared English narration; never invokes a cloud model or transmits microphone data. */
export async function playPreparedNarration(lessonId: string, segmentId: string, text: string, options: PreparedNarrationOptions): Promise<void> {
  options.signal.throwIfAborted()
  const owner = {}, controller = new AbortController(), signal = controller.signal
  const cancel = () => controller.abort(aborted(options.signal))
  options.signal.addEventListener('abort', cancel, { once: true })
  claimVoice(owner, () => controller.abort(new DOMException('Another voice interaction took control', 'AbortError')))
  options.onCaption(text); options.onProgress(0)
  try {
    if (/^[a-z0-9-]+$/.test(lessonId) && /^[a-z0-9-]+$/.test(segmentId)) {
      const manifest = await localAsset('/lessons/audio/manifest.json', signal)
      let clip: { text?: string; url?: string } | undefined
      if (manifest) {
        try { clip = JSON.parse(await manifest.text()).clips?.[`${lessonId}:${segmentId}`] } catch { /* fall back explicitly */ }
      }
      const expectedUrl = `/lessons/audio/${lessonId}-${segmentId}.wav`
      if (clip?.url === expectedUrl && typeof clip.text === 'string' && clean(clip.text) === clean(text)) {
        const blob = await localAsset(expectedUrl, signal)
        if (blob) {
          try { await playClip(blob, options, signal); return } catch { signal.throwIfAborted() }
        }
      }
    }
    const voice = await localEnglishVoice(signal)
    if (voice) {
      try { await speakLocally(text, voice, options, signal); return } catch { signal.throwIfAborted() }
    }
    // No invented timing: captions remain until the student's explicit Continue action.
    options.onMode('captions'); options.onProgress(0)
    await abortable(options.waitCaptionAdvance(), signal)
    signal.throwIfAborted(); options.onProgress(1)
  } finally { options.signal.removeEventListener('abort', cancel); releaseVoice(owner) }
}
