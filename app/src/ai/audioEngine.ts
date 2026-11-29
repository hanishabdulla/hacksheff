// Bulletproof iPad Safari + Desktop Web Audio Engine
// - Single AudioContext unlocked synchronously on user gesture
// - Mic opened once, gated inside capture.worklet.js
// - Emits 16kHz PCM chunks (for Gemini Live) AND buffers WAV (for Turn-Based fallback)
// - Schedules 24kHz PCM playback with GainNode boost + AnalyserNode for Orb animation

export function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer)
  let binary = ''
  const chunkSize = 0x8000
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize))
  }
  return btoa(binary)
}

export function base64ToUint8Array(base64: string): Uint8Array {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i)
  }
  return bytes
}

function encodeWavFromInt16Chunks(chunks: Int16Array[], sampleRate = 16000): ArrayBuffer {
  let totalSamples = 0
  for (const c of chunks) totalSamples += c.length
  const dataSize = totalSamples * 2
  const buffer = new ArrayBuffer(44 + dataSize)
  const view = new DataView(buffer)

  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i))
  }

  writeStr(0, 'RIFF')
  view.setUint32(4, 36 + dataSize, true)
  writeStr(8, 'WAVE')
  writeStr(12, 'fmt ')
  view.setUint32(16, 16, true) // PCM chunk size
  view.setUint16(20, 1, true) // PCM format
  view.setUint16(22, 1, true) // mono
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true) // byte rate
  view.setUint16(32, 2, true) // block align
  view.setUint16(34, 16, true) // bits per sample
  writeStr(36, 'data')
  view.setUint32(40, dataSize, true)

  let offset = 44
  for (const chunk of chunks) {
    for (let i = 0; i < chunk.length; i++) {
      view.setInt16(offset, chunk[i], true)
      offset += 2
    }
  }
  return buffer
}

export class AudioEngine {
  private ctx: AudioContext | null = null
  private workletNode: AudioWorkletNode | null = null
  private mediaStream: MediaStream | null = null
  private gainNode: GainNode | null = null
  private analyser: AnalyserNode | null = null
  private analyserBuf = new Uint8Array(128)

  private nextStartTime = 0
  private lastChunkStartTime = 0
  private activeSources = new Set<AudioBufferSourceNode>()
  private recordedChunks: Int16Array[] = []
  private isCapturing = false

  public onPcmChunk: ((pcm16Buffer: ArrayBuffer) => void) | null = null
  public onMicRms: ((rms: number) => void) | null = null
  public onPlaybackStateChange: ((playing: boolean) => void) | null = null

  public isInitialized = false
  private workletLoaded = false
  private micSource: MediaStreamAudioSourceNode | null = null
  private micSilent: GainNode | null = null
  private micGeneration = 0
  private micInit: Promise<boolean> | null = null
  public micReady = false
  public micError: string | null = null

  /**
   * MUST be called synchronously inside a user tap/click handler on iPad Safari!
   */
  unlockSync(): void {
    if (typeof window === 'undefined') return
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
      this.ctx = new AudioCtx()

      this.gainNode = this.ctx.createGain()
      // Counteract iOS Safari voice-processing volume ducking
      this.gainNode.gain.value = 1.65

      this.analyser = this.ctx.createAnalyser()
      this.analyser.fftSize = 256

      this.gainNode.connect(this.analyser)
      this.analyser.connect(this.ctx.destination)

      this.ctx.onstatechange = () => {
        if (this.ctx && this.ctx.state === 'suspended') {
          this.ctx.resume().catch(() => {})
        }
      }
    }

    if (this.ctx.state !== 'running') {
      this.ctx.resume().catch(() => {})
    }

    // Hint iOS Safari audio session for simultaneous record + loud playback
    const nav = navigator as unknown as { audioSession?: { type: string } }
    if (nav.audioSession) {
      try {
        nav.audioSession.type = 'play-and-record'
      } catch {
        // ignore if unsupported
      }
    }
  }

  async initMic(): Promise<boolean> {
    if (this.micReady) return true
    if (this.micInit) return this.micInit
    this.micInit = this.initializeMic()
    try {
      return await this.micInit
    } finally {
      this.micInit = null
    }
  }

  private async initializeMic(): Promise<boolean> {
    const generation = this.micGeneration
    this.unlockSync()
    if (!this.ctx) return false

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: 1,
        },
        video: false,
      })

      if (generation !== this.micGeneration) {
        stream.getTracks().forEach((t) => t.stop())
        return false
      }
      this.mediaStream = stream
      if (!this.workletLoaded) {
        await this.ctx.audioWorklet.addModule('/capture.worklet.js')
        this.workletLoaded = true
      }
      if (generation !== this.micGeneration) {
        stream.getTracks().forEach((t) => t.stop())
        return false
      }
      const source = this.ctx.createMediaStreamSource(stream)
      this.micSource = source
      this.workletNode = new AudioWorkletNode(this.ctx, 'capture-processor')

      this.workletNode.port.onmessage = (e) => {
        if (e.data?.type === 'rms') {
          this.onMicRms?.(e.data.rms)
        } else if (e.data?.type === 'pcm') {
          const buf = e.data.buffer as ArrayBuffer
          if (this.isCapturing) {
            this.recordedChunks.push(new Int16Array(buf.slice(0)))
            this.onPcmChunk?.(buf)
          }
        }
      }

      // Connect through a silent gain to keep worklet alive on Safari without mic feedback
      const silent = this.ctx.createGain()
      this.micSilent = silent
      silent.gain.value = 0
      source.connect(this.workletNode)
      this.workletNode.connect(silent)
      silent.connect(this.ctx.destination)

      this.micReady = true
      this.micError = null
      this.isInitialized = true
      return true
    } catch (err) {
      this.releaseMic()
      this.micError = err instanceof Error ? err.message : String(err)
      this.isInitialized = true
      return false
    }
  }

  releaseMic(): void {
    this.micGeneration++
    this.isCapturing = false
    this.mediaStream?.getTracks().forEach((track) => track.stop())
    this.mediaStream = null
    this.micSource?.disconnect()
    this.micSource = null
    this.micSilent?.disconnect()
    this.micSilent = null
    this.workletNode?.disconnect()
    this.workletNode = null
    this.micReady = false
    this.onMicRms = null
  }

  startCapture(): void {
    this.unlockSync()
    this.stopPlayback()
    this.recordedChunks = []
    this.isCapturing = true
    this.workletNode?.port.postMessage({ capturing: true })
  }

  /** Stops capture and returns a 16kHz WAV base64 string (for turn-based mode). */
  async stopCapture(): Promise<{ wavBase64: string; durationMs: number }> {
    this.isCapturing = false
    this.workletNode?.port.postMessage({ capturing: false })
    // Detach this turn before yielding: a new capture owns a different buffer.
    const finishedChunks = this.recordedChunks
    this.recordedChunks = []
    // Give worklet a tiny tick to flush final tail buffer
    await new Promise((r) => setTimeout(r, 45))

    let totalSamples = 0
    for (const c of finishedChunks) totalSamples += c.length
    const durationMs = Math.round((totalSamples / 16000) * 1000)
    const wavBuf = encodeWavFromInt16Chunks(finishedChunks, 16000)
    return {
      wavBase64: arrayBufferToBase64(wavBuf),
      durationMs,
    }
  }

  /** Queue 24kHz 16-bit signed LE PCM from Gemini Live for gapless playback. */
  enqueuePcm24k(base64Pcm: string): void {
    if (!this.ctx || !this.gainNode) return
    if (this.ctx.state !== 'running') {
      this.ctx.resume().catch(() => {})
    }

    const bytes = base64ToUint8Array(base64Pcm)
    const sampleCount = Math.floor(bytes.byteLength / 2)
    if (sampleCount === 0) return

    const float32 = new Float32Array(sampleCount)
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    for (let i = 0; i < sampleCount; i++) {
      float32[i] = view.getInt16(i * 2, true) / 32768
    }

    const audioBuffer = this.ctx.createBuffer(1, sampleCount, 24000)
    audioBuffer.copyToChannel(float32, 0)

    const src = this.ctx.createBufferSource()
    src.buffer = audioBuffer
    src.connect(this.gainNode)

    const now = this.ctx.currentTime
    const startAt = Math.max(now + 0.015, this.nextStartTime)
    this.nextStartTime = startAt + audioBuffer.duration
    this.lastChunkStartTime = startAt

    if (this.activeSources.size === 0) {
      this.onPlaybackStateChange?.(true)
    }
    this.activeSources.add(src)
    src.onended = () => {
      this.activeSources.delete(src)
      if (this.activeSources.size === 0) {
        this.onPlaybackStateChange?.(false)
      }
    }
    src.start(startAt)
  }

  getPlaybackLeadMs(): number { return this.ctx ? Math.max(0, this.lastChunkStartTime - this.ctx.currentTime) * 1000 : 0 }

  stopPlayback(): void {
    for (const src of this.activeSources) {
      try {
        src.stop()
      } catch {
        // ignore
      }
    }
    this.activeSources.clear()
    this.nextStartTime = 0
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel()
      } catch {
        // ignore
      }
    }
    this.onPlaybackStateChange?.(false)
  }

  /** Release a finished Live session's WebAudio resources (important for Safari's context limit). */
  dispose(): void {
    this.onPlaybackStateChange = null
    this.onPcmChunk = null
    this.onMicRms = null
    this.stopPlayback()
    this.releaseMic()
    this.gainNode?.disconnect()
    this.analyser?.disconnect()
    if (this.ctx) {
      this.ctx.onstatechange = null
      void this.ctx.close().catch(() => {})
    }
    this.ctx = null
    this.gainNode = null
    this.analyser = null
    this.workletLoaded = false
  }

  getPlaybackLevel(): number {
    if (!this.analyser || this.activeSources.size === 0) return 0
    this.analyser.getByteTimeDomainData(this.analyserBuf)
    let sum = 0
    for (let i = 0; i < this.analyserBuf.length; i++) {
      const v = (this.analyserBuf[i] - 128) / 128
      sum += v * v
    }
    return Math.min(1, Math.sqrt(sum / this.analyserBuf.length) * 3.5)
  }

  speakTextFallback(text: string): Promise<void> {
    return new Promise((resolve) => {
      if (!('speechSynthesis' in window) || !text.trim()) {
        resolve()
        return
      }
      window.speechSynthesis.cancel()
      const utterance = new SpeechSynthesisUtterance(text)
      utterance.rate = 1.06
      utterance.pitch = 1.0
      const voices = window.speechSynthesis.getVoices()
      const preferred =
        voices.find((v) =>
          /Samantha|Daniel|Karen|Google US English|Google UK English/i.test(v.name)
        ) || voices.find((v) => v.lang.startsWith('en'))
      if (preferred) utterance.voice = preferred

      utterance.onstart = () => this.onPlaybackStateChange?.(true)
      utterance.onend = () => {
        this.onPlaybackStateChange?.(false)
        resolve()
      }
      utterance.onerror = () => {
        this.onPlaybackStateChange?.(false)
        resolve()
      }
      window.speechSynthesis.speak(utterance)
    })
  }
}
