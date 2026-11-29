export type TrackingDelegate = 'GPU' | 'CPU' | 'off'

export interface PerfSnapshot {
  fps: number
  frameP50Ms: number
  frameP95Ms: number
  workP50Ms: number
  workP95Ms: number
  longestFrame10sMs: number
  trackingFps: number
  trackingLatencyMs: number
  trackingLatencyP95Ms: number
  trackingDelegate: TrackingDelegate
  drawCalls: number
  triangles: number
  jsHeapMb: number | null
  pixelRatio: number
  qualityTier: string
  sampleCount: number
}

const FRAME_CAP = 1200
const TRACK_CAP = 180
const MAX_RECORDED_FRAME_MS = 5000

function percentileNearestRank(sorted: Float32Array, length: number, q: number): number {
  if (length <= 0) return 0
  if (length === 1) return sorted[0]
  const idx =
    q <= 0.5
      ? Math.floor(q * (length - 1))
      : Math.min(length - 1, Math.ceil(q * length) - 1)
  return sorted[idx]
}

/**
 * Fixed-capacity ring-buffer telemetry for 60 fps WebGL + hand-tracking verification.
 * Never allocates per frame.
 */
export class PearcePerfMonitor {
  private readonly frameTimestamps = new Float64Array(FRAME_CAP)
  private readonly frameTimesMs = new Float32Array(FRAME_CAP)
  private readonly workTimesMs = new Float32Array(FRAME_CAP)
  private readonly scratchFrameMs = new Float32Array(FRAME_CAP)
  private readonly scratchWorkMs = new Float32Array(FRAME_CAP)
  private frameHead = 0
  private frameCount = 0
  private totalSamples = 0

  private readonly trackTimestamps = new Float64Array(TRACK_CAP)
  private readonly trackLatenciesMs = new Float32Array(TRACK_CAP)
  private readonly scratchTrackMs = new Float32Array(TRACK_CAP)
  private trackHead = 0
  private trackCount = 0

  private delegateUsed: TrackingDelegate = 'off'
  private qualityTier = 'full'
  private drawCalls = 0
  private triangles = 0
  private pixelRatio = 1

  recordFrame(
    nowMs: number,
    frameIntervalMs: number,
    workMs: number,
    drawCalls: number,
    triangles: number,
    pixelRatio: number
  ): void {
    this.drawCalls = Number.isFinite(drawCalls) ? drawCalls : 0
    this.triangles = Number.isFinite(triangles) ? triangles : 0
    this.pixelRatio = Number.isFinite(pixelRatio) ? pixelRatio : 1

    if (
      !Number.isFinite(nowMs) ||
      !Number.isFinite(frameIntervalMs) ||
      frameIntervalMs <= 0 ||
      frameIntervalMs > MAX_RECORDED_FRAME_MS
    ) {
      return
    }

    const idx = this.frameHead
    this.frameTimestamps[idx] = nowMs
    this.frameTimesMs[idx] = frameIntervalMs
    this.workTimesMs[idx] = Number.isFinite(workMs) && workMs > 0 ? workMs : 0
    this.frameHead = (idx + 1) % FRAME_CAP
    if (this.frameCount < FRAME_CAP) this.frameCount++
    this.totalSamples++
  }

  recordTracking(nowMs: number, latencyMs: number, delegate: TrackingDelegate): void {
    this.delegateUsed = delegate
    if (!Number.isFinite(nowMs) || !Number.isFinite(latencyMs)) return

    const idx = this.trackHead
    this.trackTimestamps[idx] = nowMs
    this.trackLatenciesMs[idx] = latencyMs > 0 ? latencyMs : 0
    this.trackHead = (idx + 1) % TRACK_CAP
    if (this.trackCount < TRACK_CAP) this.trackCount++
  }

  setTrackingDelegate(delegate: TrackingDelegate): void {
    this.delegateUsed = delegate
  }

  setQualityTier(tier: string): void {
    this.qualityTier = tier
  }

  reset(): void {
    this.frameHead = 0
    this.frameCount = 0
    this.totalSamples = 0
    this.trackHead = 0
    this.trackCount = 0
  }

  getSnapshot(nowMs = performance.now()): PerfSnapshot {
    const win1s = nowMs - 1000
    const win2s = nowMs - 2000
    const win10s = nowMs - 10_000

    let fpsSum = 0
    let fpsSamples = 0
    let pCount = 0
    let longest10s = 0

    for (let i = 0; i < this.frameCount; i++) {
      const ts = this.frameTimestamps[i]
      if (ts > nowMs || ts < win10s) continue
      const dt = this.frameTimesMs[i]
      if (dt > longest10s) longest10s = dt
      if (ts >= win2s) {
        this.scratchFrameMs[pCount] = dt
        this.scratchWorkMs[pCount] = this.workTimesMs[i]
        pCount++
      }
      if (ts > win1s) {
        fpsSum += dt
        fpsSamples++
      }
    }

    let frameP50Ms = 0
    let frameP95Ms = 0
    let workP50Ms = 0
    let workP95Ms = 0
    if (pCount > 0) {
      const fSlice = this.scratchFrameMs.subarray(0, pCount)
      const wSlice = this.scratchWorkMs.subarray(0, pCount)
      fSlice.sort()
      wSlice.sort()
      frameP50Ms = percentileNearestRank(fSlice, pCount, 0.5)
      frameP95Ms = percentileNearestRank(fSlice, pCount, 0.95)
      workP50Ms = percentileNearestRank(wSlice, pCount, 0.5)
      workP95Ms = percentileNearestRank(wSlice, pCount, 0.95)
    }

    let trackRecent = 0
    let trackLatSum = 0
    let trackPCount = 0
    for (let i = 0; i < this.trackCount; i++) {
      const ts = this.trackTimestamps[i]
      if (ts > nowMs || ts < win2s) continue
      const lat = this.trackLatenciesMs[i]
      this.scratchTrackMs[trackPCount++] = lat
      if (ts > win1s) {
        trackRecent++
        trackLatSum += lat
      }
    }

    let trackingFps = 0
    let trackingLatencyMs = 0
    let trackingLatencyP95Ms = 0
    if (trackRecent > 0) {
      trackingFps = trackRecent
      trackingLatencyMs = trackLatSum / trackRecent
      const tSlice = this.scratchTrackMs.subarray(0, trackPCount)
      tSlice.sort()
      trackingLatencyP95Ms = percentileNearestRank(tSlice, trackPCount, 0.95)
    }

    const mem = (performance as Performance & { memory?: { usedJSHeapSize?: number } }).memory
    const usedHeap = mem?.usedJSHeapSize
    const jsHeapMb =
      typeof usedHeap === 'number' && Number.isFinite(usedHeap) ? usedHeap / (1024 * 1024) : null

    return {
      fps: fpsSamples > 0 ? 1000 / (fpsSum / fpsSamples) : 0,
      frameP50Ms,
      frameP95Ms,
      workP50Ms,
      workP95Ms,
      longestFrame10sMs: longest10s,
      trackingFps,
      trackingLatencyMs,
      trackingLatencyP95Ms,
      trackingDelegate: this.delegateUsed,
      drawCalls: this.drawCalls,
      triangles: this.triangles,
      jsHeapMb,
      pixelRatio: this.pixelRatio,
      qualityTier: this.qualityTier,
      sampleCount: this.totalSamples,
    }
  }
}
