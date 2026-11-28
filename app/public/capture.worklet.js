// AudioWorkletProcessor: captures device-rate mono mic, computes RMS,
// downsamples to 16kHz Int16 PCM, and posts chunks only while `capturing` is true.
class CaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super()
    this.capturing = false
    this.ratio = sampleRate / 16000
    this.resamplePos = 0
    this.outBuf = new Int16Array(640) // 40ms @ 16kHz
    this.outIdx = 0
    this.rmsCounter = 0

    this.port.onmessage = (e) => {
      if (e.data && typeof e.data.capturing === 'boolean') {
        this.capturing = e.data.capturing
        if (!this.capturing && this.outIdx > 0) {
          const tail = this.outBuf.slice(0, this.outIdx)
          this.port.postMessage({ type: 'pcm', buffer: tail.buffer }, [tail.buffer])
          this.outIdx = 0
        }
      }
    }
  }

  process(inputs) {
    const input = inputs[0]
    if (!input || !input[0] || input[0].length === 0) return true
    const ch = input[0]

    // Always compute RMS occasionally for mic meter / orb animation
    let sumSq = 0
    for (let i = 0; i < ch.length; i++) {
      sumSq += ch[i] * ch[i]
    }
    const rms = Math.sqrt(sumSq / ch.length)
    this.rmsCounter++
    if (this.rmsCounter >= 3) {
      this.rmsCounter = 0
      this.port.postMessage({ type: 'rms', rms })
    }

    if (!this.capturing) return true

    // Linear interpolation downsample to 16kHz
    while (this.resamplePos < ch.length) {
      const idx = Math.floor(this.resamplePos)
      const frac = this.resamplePos - idx
      const s0 = ch[idx]
      const s1 = idx + 1 < ch.length ? ch[idx + 1] : s0
      const sample = s0 + (s1 - s0) * frac
      const clamped = Math.max(-1, Math.min(1, sample))
      this.outBuf[this.outIdx++] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff

      if (this.outIdx >= this.outBuf.length) {
        const chunk = this.outBuf.slice(0)
        this.port.postMessage({ type: 'pcm', buffer: chunk.buffer }, [chunk.buffer])
        this.outIdx = 0
      }
      this.resamplePos += this.ratio
    }
    this.resamplePos -= ch.length

    return true
  }
}

registerProcessor('capture-processor', CaptureProcessor)
