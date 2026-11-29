import type { LessonPlayback } from './playback'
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
  playback?: LessonPlayback
  beats?: Array<{ text: string; at: number; end: number }>
  onBeat?: (index: number) => void
  onBeatEnd?: (index: number) => Promise<void>
  onWarning?: (message: string) => void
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
  const url = URL.createObjectURL(new Blob([blob], {type:'audio/wav'})), audio = new Audio(url)
  audio.preload = 'auto'
  const beats = options.beats?.length ? options.beats : [{text:'',at:0,end:1}]
  let frame = 0, holding = false, currentBeat = -1, finished = false
  const clock = () => options.playback?.activeTime() ?? performance.now()
  let lastMovement = clock(), lastPosition = -1
  const enter = (index: number) => { currentBeat=index; if(beats[index].text)options.onCaption(beats[index].text);options.onBeat?.(index) }
  try {
    await new Promise<void>((resolve, reject) => {
      const finish = (error?: unknown) => {
        if(finished)return;finished=true;clearInterval(watchdog);cancelAnimationFrame(frame);unsubscribe?.()
        signal.removeEventListener('abort', cancel);audio.onended=null;audio.onerror=null
        error?reject(error):resolve()
      }
      const cancel = () => finish(aborted(signal))
      const play = () => { if(!finished&&!holding&&!options.playback?.paused)void audio.play().catch(finish) }
      const unsubscribe=options.playback?.subscribe(paused=>{lastMovement=clock();if(paused)audio.pause();else if(currentBeat>=0)play()})
      const tick = () => {
        if(finished)return
        if(signal.aborted)return cancel()
        if(!options.playback?.paused&&!holding&&Number.isFinite(audio.duration)&&audio.duration>0){
          const progress=Math.min(1,audio.currentTime/audio.duration)
          if(audio.currentTime!==lastPosition){lastPosition=audio.currentTime;lastMovement=clock()}
          let next=0;for(let index=0;index<beats.length;index++)if(beats[index].at<=progress+.0001)next=index
          // Concise playback skips omitted sentences using authored PCM cue boundaries.
          if(currentBeat>=0&&progress>=beats[currentBeat].end-.0001){
            if(currentBeat===beats.length-1&&beats[currentBeat].end<.9999){
              holding=true;audio.pause()
              void Promise.resolve(options.onBeatEnd?.(currentBeat)).then(()=>finish(),finish)
              return
            }
            if(currentBeat<beats.length-1)next=Math.max(next,currentBeat+1)
          }
          if(next!==currentBeat){
            if(currentBeat>=0&&options.onBeatEnd){
              holding=true;audio.pause()
              void options.onBeatEnd(currentBeat).then(async()=>{await options.playback?.wait(signal);signal.throwIfAborted();if(audio.currentTime<beats[next].at*audio.duration)audio.currentTime=beats[next].at*audio.duration;enter(next);holding=false;lastMovement=clock();play()}).catch(finish)
            }else enter(next)
          }
          options.onProgress(progress)
        }
        frame=requestAnimationFrame(tick)
      }
      const watchdog=setInterval(()=>{if(!options.playback?.paused&&!holding&&clock()-lastMovement>10000)finish(new Error('Prepared audio stopped progressing.'))},500)
      audio.onended=()=>{options.onProgress(1);void Promise.resolve(options.onBeatEnd?.(Math.max(0,currentBeat))).then(()=>finish(),finish)}
      audio.onerror=()=>finish(new Error('Prepared audio could not be played.'))
      signal.addEventListener('abort',cancel,{once:true})
      void(async()=>{await options.playback?.wait(signal);signal.throwIfAborted();enter(0);await audio.play();options.onMode('prepared-audio');lastMovement=clock();frame=requestAnimationFrame(tick)})().catch(finish)
    })
  } finally { cancelAnimationFrame(frame);audio.pause();audio.removeAttribute('src');audio.load();URL.revokeObjectURL(url) }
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
  // One short conceptual utterance at a time; each pen batch finishes before the next sentence.
  const beats=options.beats?.length?options.beats:[{text,at:0,end:1}]
  for(let index=0;index<beats.length;index++){
    await options.playback?.wait(signal);signal.throwIfAborted()
    const beat=beats[index],utterance=new SpeechSynthesisUtterance(beat.text)
    utterance.voice=voice;utterance.lang=voice.lang;utterance.rate=1
    options.onCaption(beat.text);options.onBeat?.(index);options.onProgress(beat.at)
    await new Promise<void>((resolve,reject)=>{
      let elapsed=0,last=performance.now(),done=false
      const finish=(error?:unknown)=>{if(done)return;done=true;clearInterval(timer);unsubscribe?.();signal.removeEventListener('abort',cancel);utterance.onend=null;utterance.onerror=null;error?reject(error):resolve()}
      const cancel=()=>{speechSynthesis.cancel();finish(aborted(signal))}
      const unsubscribe=options.playback?.subscribe(paused=>{paused?speechSynthesis.pause():speechSynthesis.resume()})
      const timer=setInterval(()=>{const now=performance.now();if(!options.playback?.paused)elapsed+=now-last;last=now;if(elapsed>45000){speechSynthesis.cancel();finish(new Error('Device speech did not finish.'))}},300)
      utterance.onstart=()=>options.onMode('device-speech')
      utterance.onboundary=e=>options.onProgress(beat.at+(beat.end-beat.at)*e.charIndex/Math.max(1,beat.text.length))
      utterance.onend=()=>finish();utterance.onerror=()=>finish(new Error('Local English device speech unavailable.'))
      signal.addEventListener('abort',cancel,{once:true});if(signal.aborted)return cancel();speechSynthesis.speak(utterance)
    })
    await options.onBeatEnd?.(index)
  }
  options.onProgress(1)
}
/** Prepared English narration; never invokes a cloud model or transmits microphone data. */
export async function playPreparedNarration(lessonId: string, segmentId: string, text: string, options: PreparedNarrationOptions): Promise<void> {
  options.signal.throwIfAborted()
  const owner = {}, controller = new AbortController(), signal = controller.signal
  const cancel = () => controller.abort(aborted(options.signal))
  options.signal.addEventListener('abort', cancel, { once: true })
  claimVoice(owner, () => controller.abort(new DOMException('Another voice interaction took control', 'AbortError')))
  options.onCaption(options.beats?.[0]?.text || text); options.onProgress(0)
  try {
    if (/^[a-z0-9-]+$/.test(lessonId) && /^[a-z0-9-]+$/.test(segmentId)) {
      const manifest = await abortable(localAsset('/lessons/audio/manifest.json', signal),signal)
      let clip: { text?: string; url?: string; duration?: number; cues?: Array<{text:string;start:number;end:number}> } | undefined
      if (manifest) {
        try { clip = JSON.parse(await manifest.text()).clips?.[`${lessonId}:${segmentId}`] } catch { /* fall back explicitly */ }
      }
      const expectedUrl = `/lessons/audio/${lessonId}-${segmentId}.wav`
      if (clip?.url === expectedUrl && typeof clip.text === 'string' && clean(clip.text) === clean(text)) {
        const blob = await abortable(localAsset(expectedUrl, signal),signal)
        if (blob) {
          try {
            const aligned=options.beats?.map((beat,index)=>{const cue=clip?.cues?.find(cue=>clean(cue.text)===clean(beat.text));return cue&&clean(cue.text)===clean(beat.text)&&clip?.duration?{...beat,at:cue.start/clip.duration,end:cue.end/clip.duration}:beat})
            await playClip(blob, {...options,beats:aligned}, signal); return
          } catch { signal.throwIfAborted();options.onWarning?.('Saved audio could not play. Using local speech or readable sentence captions.') }
        }
      }
    }
    const voice = await localEnglishVoice(signal)
    if (voice) {
      try { await speakLocally(text, voice, options, signal); return } catch { signal.throwIfAborted() }
    }
    // No invented timing: captions remain until the student's explicit Continue action.
    options.onMode('captions')
    const beats=options.beats?.length?options.beats:[{text,at:0,end:1}]
    for(let index=0;index<beats.length;index++){
      await options.playback?.wait(signal);signal.throwIfAborted();options.onCaption(beats[index].text);options.onBeat?.(index);options.onProgress(beats[index].at)
      await options.onBeatEnd?.(index);await abortable(options.waitCaptionAdvance(),signal)
    }
    signal.throwIfAborted();options.onProgress(1)
  } finally { options.signal.removeEventListener('abort', cancel); releaseVoice(owner) }
}
