import { FilesetResolver, HandLandmarker, type NormalizedLandmark } from '@mediapipe/tasks-vision'
import { OneEuroFilter, OneEuroVec2 } from './oneEuro'
import { classifyHandSample, PINCH_ENGAGE_RATIO, PINCH_RELEASE_RATIO } from './pose'
import type { EdgeProximity, PoseKind, RawHandSample, TrackedHand, TrackingSnapshot } from './types'

interface HandSlot {
  id: number
  palmFilter: OneEuroVec2
  palmX: number
  palmY: number
  posFilter: OneEuroVec2
  pinchFilter: OneEuroFilter
  x: number
  y: number
  prevX: number
  prevY: number
  targetX: number
  targetY: number
  prevDetectMs: number
  detectIntervalMs: number
  vx: number
  vy: number
  pinchRatio: number
  pose: PoseKind
  candidatePose: PoseKind
  candidateFrames: number
  pinching: boolean
  pinchOnFrames: number
  pinchOffSinceMs: number | null
  palmFacing: boolean
  present: boolean
  lastSeenMs: number
  firstSeenMs: number
  alpha: number
  edges: EdgeProximity
  view: TrackedHand
}

const ZERO_EDGES: EdgeProximity = { left: 0, right: 0, top: 0, bottom: 0 }
const POSE_STABLE_FRAMES = 3
const PINCH_ENGAGE_FRAMES = 2
const PINCH_RELEASE_GRACE_MS = 120
const FADE_IN_MS = 150
const FADE_OUT_MS = 300
const MAX_MATCH_DIST = 0.35
const MIN_DETECT_INTERVAL_MS = 32

function isTouchAppleDevice(): boolean {
  if (typeof navigator === 'undefined') return false
  return (
    /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  )
}

export class HandTracker {
  private video: HTMLVideoElement
  private landmarker: HandLandmarker | null = null
  private stream: MediaStream | null = null
  private running = false
  private disposed = false
  private startGen = 0
  private lastVideoTime = -1
  private lastDetectMs = 0
  private vfcId: number | null = null
  private rafId: number | null = null
  private nextSlotId = 1
  private slots: HandSlot[] = []
  private lastUpdateMs = 0
  private initializedDelegate: 'GPU' | 'CPU' | null = null
  private delegateUsed: 'GPU' | 'CPU' | 'off' = 'off'
  private onFrameProcessedCb:
    | ((
        nowMs: number,
        latencyMs: number,
        activeHands: number,
        delegate: 'GPU' | 'CPU' | 'off'
      ) => void)
    | null = null

  private readonly reusableSamples: RawHandSample[] = []
  private readonly reusablePairs: Array<{ slot: HandSlot; sIdx: number; dist: number }> = []
  private readonly matchedSlotIds = new Set<number>()
  private readonly matchedSampleIdx = new Set<number>()
  private readonly reusableAlive: HandSlot[] = []
  private readonly reusablePresent: HandSlot[] = []
  private readonly reusableHands: TrackedHand[] = []
  private readonly reusableEdges: EdgeProximity = { left: 0, right: 0, top: 0, bottom: 0 }
  private readonly reusableSnapshot: TrackingSnapshot = {
    timestamp: 0,
    hands: this.reusableHands,
    activeCount: 0,
    edges: this.reusableEdges,
  }

  constructor(video: HTMLVideoElement) {
    this.video = video
  }

  get isRunning(): boolean {
    return this.running
  }

  get delegate(): 'GPU' | 'CPU' | 'off' {
    return this.delegateUsed
  }

  setOnFrameProcessed(
    cb:
      | ((
          nowMs: number,
          latencyMs: number,
          activeHands: number,
          delegate: 'GPU' | 'CPU' | 'off'
        ) => void)
      | null
  ): void {
    this.onFrameProcessedCb = cb
  }

  private stopStreamTracks(stream: MediaStream | null): void {
    if (!stream) return
    for (const track of stream.getTracks()) track.stop()
  }

  async start(): Promise<void> {
    if (this.running || this.disposed) return
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('Webcam access requires localhost or HTTPS.')
    }

    const gen = ++this.startGen
    const stale = () => this.disposed || gen !== this.startGen
    const compact = isTouchAppleDevice()

    const stream = await navigator.mediaDevices.getUserMedia({
      video: {
        width: { ideal: compact ? 480 : 640 },
        height: { ideal: compact ? 360 : 480 },
        facingMode: 'user',
        frameRate: { ideal: 30, max: compact ? 30 : 60 },
      },
      audio: false,
    })

    if (stale()) {
      this.stopStreamTracks(stream)
      return
    }

    this.stream = stream
    try {
      this.video.srcObject = stream
      await this.video.play()
      if (stale()) {
        this.stop()
        return
      }

      if (!this.landmarker) {
        const vision = await FilesetResolver.forVisionTasks('/mediapipe/wasm')
        if (stale()) {
          this.stop()
          return
        }
        let lm: HandLandmarker
        let chosenDelegate: 'GPU' | 'CPU' = 'GPU'
        try {
          lm = await HandLandmarker.createFromOptions(vision, {
            baseOptions: {
              modelAssetPath: '/mediapipe/hand_landmarker.task',
              delegate: 'GPU',
            },
            runningMode: 'VIDEO',
            numHands: 2,
            minHandDetectionConfidence: 0.6,
            minHandPresenceConfidence: 0.6,
            minTrackingConfidence: 0.5,
          })
        } catch {
          if (stale()) {
            this.stop()
            return
          }
          chosenDelegate = 'CPU'
          lm = await HandLandmarker.createFromOptions(vision, {
            baseOptions: {
              modelAssetPath: '/mediapipe/hand_landmarker.task',
              delegate: 'CPU',
            },
            runningMode: 'VIDEO',
            numHands: 2,
            minHandDetectionConfidence: 0.6,
            minHandPresenceConfidence: 0.6,
            minTrackingConfidence: 0.5,
          })
        }
        if (stale()) {
          lm.close()
          this.stop()
          return
        }
        this.landmarker = lm
        this.initializedDelegate = chosenDelegate
      }

      this.delegateUsed = this.initializedDelegate ?? 'GPU'
      this.running = true
      this.lastVideoTime = -1
      this.lastDetectMs = 0
      this.scheduleNextFrame()
    } catch (err) {
      this.stop()
      throw err
    }
  }

  stop(): void {
    this.startGen++
    this.running = false
    this.delegateUsed = 'off'
    if (this.vfcId !== null && 'cancelVideoFrameCallback' in this.video) {
      ;(
        this.video as HTMLVideoElement & { cancelVideoFrameCallback(id: number): void }
      ).cancelVideoFrameCallback(this.vfcId)
      this.vfcId = null
    }
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId)
      this.rafId = null
    }
    this.stopStreamTracks(this.stream)
    this.stream = null
    this.video.srcObject = null
    this.slots.length = 0
  }

  dispose(): void {
    this.disposed = true
    this.stop()
    if (this.landmarker) {
      try {
        this.landmarker.close()
      } catch {
        /* ignore close errors */
      }
      this.landmarker = null
    }
  }

  private scheduleNextFrame(): void {
    if (!this.running) return
    const vid = this.video as HTMLVideoElement & {
      requestVideoFrameCallback?: (cb: (now: number) => void) => number
    }
    if (typeof vid.requestVideoFrameCallback === 'function') {
      this.vfcId = vid.requestVideoFrameCallback((now) => {
        this.vfcId = null
        this.processVideoFrame(now)
        this.scheduleNextFrame()
      })
    } else {
      this.rafId = requestAnimationFrame((now) => {
        this.rafId = null
        this.processVideoFrame(now)
        this.scheduleNextFrame()
      })
    }
  }

  private processVideoFrame(nowMs: number): void {
    if (!this.running || !this.landmarker || this.video.readyState < 2) return
    if (this.video.currentTime === this.lastVideoTime) return
    if (this.lastDetectMs > 0 && nowMs - this.lastDetectMs < MIN_DETECT_INTERVAL_MS) return
    this.lastVideoTime = this.video.currentTime
    this.lastDetectMs = nowMs

    const detectStart = performance.now()
    let result
    try {
      result = this.landmarker.detectForVideo(this.video, nowMs)
    } catch {
      return
    }
    const samples = this.reusableSamples
    samples.length = 0
    const lmList = result.landmarks ?? []
    const worldList = result.worldLandmarks ?? []

    for (let i = 0; i < lmList.length; i++) {
      samples.push(classifyHandSample(i, lmList[i], worldList[i] ?? lmList[i], false))
    }

    this.reconcileSlots(samples, lmList, worldList, nowMs)
    const detectEnd = performance.now()
    this.onFrameProcessedCb?.(detectEnd, detectEnd - detectStart, samples.length, this.delegateUsed)
  }

  private reconcileSlots(
    initialSamples: RawHandSample[],
    lmList: NormalizedLandmark[][],
    worldList: NormalizedLandmark[][],
    nowMs: number
  ): void {
    const dtSec =
      this.lastUpdateMs > 0 ? Math.max((nowMs - this.lastUpdateMs) / 1000, 1 / 120) : 1 / 30
    this.lastUpdateMs = nowMs
    const nowSec = nowMs / 1000

    this.matchedSlotIds.clear()
    this.matchedSampleIdx.clear()
    const pairs = this.reusablePairs
    pairs.length = 0

    for (let s = 0; s < this.slots.length; s++) {
      const slot = this.slots[s]
      for (let i = 0; i < initialSamples.length; i++) {
        const sample = initialSamples[i]
        const dist = Math.hypot(slot.palmX - sample.palmX, slot.palmY - sample.palmY)
        if (dist <= MAX_MATCH_DIST) pairs.push({ slot, sIdx: i, dist })
      }
    }
    if (pairs.length > 1) pairs.sort((a, b) => a.dist - b.dist)

    for (let i = 0; i < pairs.length; i++) {
      const p = pairs[i]
      if (this.matchedSlotIds.has(p.slot.id) || this.matchedSampleIdx.has(p.sIdx)) continue
      this.matchedSlotIds.add(p.slot.id)
      this.matchedSampleIdx.add(p.sIdx)
      const sample = classifyHandSample(
        p.slot.id,
        lmList[p.sIdx],
        worldList[p.sIdx] ?? lmList[p.sIdx],
        p.slot.pinching
      )
      this.updateSlot(p.slot, sample, nowMs, nowSec, dtSec)
    }

    for (let i = 0; i < initialSamples.length; i++) {
      if (this.matchedSampleIdx.has(i)) continue
      const s = initialSamples[i]
      const posFilter = new OneEuroVec2(1.0, 0.035, 1.0)
      const pinchFilter = new OneEuroFilter(1.8, 0.02, 1.0)
      const fPos = posFilter.filter(s.x, s.y, nowSec)
      const fPinch = pinchFilter.filter(s.pinchRatio, nowSec)
      const id = this.nextSlotId++
      const initPose: PoseKind = s.rawPose === 'pinch' ? 'open' : s.rawPose

      const newSlot: HandSlot = {
        id,
        posFilter,
        palmFilter: new OneEuroVec2(1.0, 0.035, 1.0),
        palmX: s.palmX,
        palmY: s.palmY,
        pinchFilter,
        x: fPos.x,
        y: fPos.y,
        prevX: fPos.x,
        prevY: fPos.y,
        targetX: fPos.x,
        targetY: fPos.y,
        prevDetectMs: nowMs,
        detectIntervalMs: 33,
        vx: 0,
        vy: 0,
        pinchRatio: fPinch,
        pose: initPose,
        candidatePose: s.rawPose,
        candidateFrames: 1,
        pinching: false,
        pinchOnFrames: s.pinchRatio < PINCH_ENGAGE_RATIO ? 1 : 0,
        pinchOffSinceMs: null,
        palmFacing: s.palmFacing,
        present: true,
        lastSeenMs: nowMs,
        firstSeenMs: nowMs,
        alpha: 0.05,
        edges: s.edges,
        view: {
          id,
          x: fPos.x,
          y: fPos.y,
          vx: 0,
          vy: 0,
          pinchRatio: fPinch,
          pose: initPose,
          pinching: false,
          palmFacing: s.palmFacing,
          alpha: 0.05,
          present: true,
          side: fPos.x < 0.5 ? 'left' : 'right',
        },
      }
      this.slots.push(newSlot)
      this.matchedSlotIds.add(id)
    }

    for (let i = 0; i < this.slots.length; i++) {
      const slot = this.slots[i]
      if (!this.matchedSlotIds.has(slot.id)) {
        slot.present = false
        slot.palmFacing = false
        slot.edges = ZERO_EDGES
        slot.vx *= 0.5
        slot.vy *= 0.5
      }
    }
  }

  private updateSlot(
    slot: HandSlot,
    sample: RawHandSample,
    nowMs: number,
    nowSec: number,
    dtSec: number
  ): void {
    const prevTargetX = slot.targetX
    const prevTargetY = slot.targetY
    const filtered = slot.posFilter.filter(sample.x, sample.y, nowSec)
    slot.prevX = slot.x
    slot.prevY = slot.y
    slot.targetX = filtered.x
    slot.targetY = filtered.y
    const deltaDetect = nowMs - slot.prevDetectMs
    slot.detectIntervalMs =
      deltaDetect > 0 ? Math.max(16, Math.min(67, deltaDetect)) : 33
    slot.prevDetectMs = nowMs

    slot.vx = (slot.targetX - prevTargetX) / dtSec
    slot.vy = (slot.targetY - prevTargetY) / dtSec
    slot.pinchRatio = slot.pinchFilter.filter(sample.pinchRatio, nowSec)
    slot.present = true
    slot.lastSeenMs = nowMs
    slot.edges = sample.edges
    slot.palmFacing = sample.palmFacing
    const palm = slot.palmFilter.filter(sample.palmX, sample.palmY, nowSec)
    slot.palmX = palm.x
    slot.palmY = palm.y

    if (!slot.pinching) {
      if (sample.rawPose !== 'fist' && (sample.rawPose === 'pinch' || slot.pinchRatio < PINCH_ENGAGE_RATIO)) {
        slot.pinchOnFrames += 1
        if (slot.pinchOnFrames >= PINCH_ENGAGE_FRAMES) {
          slot.pinching = true
          slot.pinchOffSinceMs = null
          slot.pose = 'pinch'
        }
      } else {
        slot.pinchOnFrames = 0
      }
    } else {
      if (sample.rawPose === 'fist' || (slot.pinchRatio > PINCH_RELEASE_RATIO && sample.rawPose !== 'pinch')) {
        if (slot.pinchOffSinceMs === null) {
          slot.pinchOffSinceMs = nowMs
        } else if (nowMs - slot.pinchOffSinceMs >= PINCH_RELEASE_GRACE_MS) {
          slot.pinching = false
          slot.pinchOnFrames = 0
          slot.pinchOffSinceMs = null
        }
      } else {
        slot.pinchOffSinceMs = null
      }
    }

    if (slot.pinching) {
      slot.pose = 'pinch'
      slot.candidatePose = 'pinch'
      slot.candidateFrames = POSE_STABLE_FRAMES
    } else if (sample.rawPose === slot.candidatePose) {
      slot.candidateFrames += 1
      if (slot.candidateFrames >= POSE_STABLE_FRAMES) slot.pose = sample.rawPose
    } else {
      slot.candidatePose = sample.rawPose
      slot.candidateFrames = 1
    }
  }

  getSnapshot(nowMs: number): TrackingSnapshot {
    const alive = this.reusableAlive
    const presentSlots = this.reusablePresent
    const hands = this.reusableHands
    const edges = this.reusableEdges

    alive.length = 0
    presentSlots.length = 0
    hands.length = 0
    edges.left = 0
    edges.right = 0
    edges.top = 0
    edges.bottom = 0

    for (let i = 0; i < this.slots.length; i++) {
      const slot = this.slots[i]
      if (slot.present) {
        slot.alpha = Math.min(1, (nowMs - slot.firstSeenMs) / FADE_IN_MS)
        // Interpolate smoothly at display rate between ~30 Hz tracking samples
        const t = Math.max(
          0,
          Math.min(1, (nowMs - slot.prevDetectMs) / Math.max(16, slot.detectIntervalMs))
        )
        slot.x = slot.prevX + (slot.targetX - slot.prevX) * t
        slot.y = slot.prevY + (slot.targetY - slot.prevY) * t

        alive.push(slot)
        presentSlots.push(slot)
        if (slot.edges.left > edges.left) edges.left = slot.edges.left
        if (slot.edges.right > edges.right) edges.right = slot.edges.right
        if (slot.edges.top > edges.top) edges.top = slot.edges.top
        if (slot.edges.bottom > edges.bottom) edges.bottom = slot.edges.bottom
      } else {
        const elapsed = nowMs - slot.lastSeenMs
        slot.alpha = Math.max(0, 1 - elapsed / FADE_OUT_MS)
        if (slot.alpha > 0.005) alive.push(slot)
      }
    }

    this.slots.length = 0
    for (let i = 0; i < alive.length; i++) this.slots.push(alive[i])

    let leftId = -1
    let rightId = -1
    if (presentSlots.length === 1) {
      const s = presentSlots[0]
      if (s.x < 0.5) leftId = s.id
      else rightId = s.id
    } else if (presentSlots.length >= 2) {
      let minA = presentSlots[0]
      let minB = presentSlots[1]
      if (minB.x < minA.x) {
        const tmp = minA
        minA = minB
        minB = tmp
      }
      for (let i = 2; i < presentSlots.length; i++) {
        const s = presentSlots[i]
        if (s.x < minA.x) {
          minB = minA
          minA = s
        } else if (s.x < minB.x) {
          minB = s
        }
      }
      leftId = minA.id
      rightId = minB.id
    }

    for (let i = 0; i < alive.length; i++) {
      const s = alive[i]
      const v = s.view
      v.palmX = s.palmX
      v.palmY = s.palmY
      v.x = s.x
      v.y = s.y
      v.vx = s.vx
      v.vy = s.vy
      v.pinchRatio = s.pinchRatio
      v.pose = s.pose
      v.pinching = s.pinching
      v.palmFacing = s.palmFacing
      v.alpha = s.alpha
      v.present = s.present
      v.side = s.id === leftId ? 'left' : s.id === rightId ? 'right' : s.x < 0.5 ? 'left' : 'right'
      hands.push(v)
    }

    this.reusableSnapshot.timestamp = nowMs
    this.reusableSnapshot.activeCount = presentSlots.length
    return this.reusableSnapshot
  }
}
