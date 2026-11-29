import type { NormalizedLandmark } from '@mediapipe/tasks-vision'
import type { EdgeProximity, PoseKind, RawHandSample } from './types'

export const PINCH_ENGAGE_RATIO = 0.27
export const PINCH_RELEASE_RATIO = 0.42

const BOX_X_MIN = 0.14
const BOX_X_MAX = 0.86
const BOX_Y_MIN = 0.1
const BOX_Y_MAX = 0.9
const EDGE_MARGIN = 0.08

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v
}

function dist3(a: NormalizedLandmark, b: NormalizedLandmark): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)
}

function remap(v: number, min: number, max: number): number {
  return clamp01((v - min) / (max - min))
}

export function classifyHandSample(
  id: number,
  imageLandmarks: NormalizedLandmark[],
  worldLandmarks: NormalizedLandmark[],
  wasPinching: boolean
): RawHandSample {
  const w = worldLandmarks.length === 21 ? worldLandmarks : imageLandmarks
  const wrist = w[0]
  const palmWidth = Math.max(dist3(w[5], w[17]), 1e-4)
  const pinchRatio = dist3(w[4], w[8]) / palmWidth

  const isExtended = (tipIdx: number, pipIdx: number, mcpIdx: number): boolean => {
    const tipToWrist = dist3(w[tipIdx], wrist)
    const pipToWrist = dist3(w[pipIdx], wrist)
    const mcpToWrist = dist3(w[mcpIdx], wrist)
    return tipToWrist > pipToWrist * 1.07 && tipToWrist > mcpToWrist * 1.18
  }

  const isCurled = (tipIdx: number, pipIdx: number): boolean =>
    dist3(w[tipIdx], wrist) < dist3(w[pipIdx], wrist) * 1.04

  const indexExt = isExtended(8, 6, 5)
  const middleExt = isExtended(12, 10, 9)
  const ringExt = isExtended(16, 14, 13)
  const pinkyExt = isExtended(20, 18, 17)

  const indexCurled = isCurled(8, 6)
  const middleCurled = isCurled(12, 10)
  const ringCurled = isCurled(16, 14)
  const pinkyCurled = isCurled(20, 18)

  const pinchThreshold = wasPinching ? PINCH_RELEASE_RATIO : PINCH_ENGAGE_RATIO

  let rawPose: PoseKind = 'open'
  if (indexCurled && middleCurled && ringCurled && pinkyCurled && dist3(w[8], wrist) < dist3(w[5], wrist) * 0.95) {
    rawPose = 'fist'
  } else if (pinchRatio < pinchThreshold) {
    rawPose = 'pinch'
  } else if (indexExt && middleCurled && ringCurled && pinkyCurled) {
    rawPose = 'point'
  } else if (
    (indexExt ? 1 : 0) + (middleExt ? 1 : 0) + (ringExt ? 1 : 0) + (pinkyExt ? 1 : 0) >= 3
  ) {
    rawPose = 'open'
  } else {
    rawPose = pinchRatio < PINCH_RELEASE_RATIO ? 'pinch' : 'open'
  }

  const thumbImg = imageLandmarks[4]
  const indexImg = imageLandmarks[8]
  const palmImg = imageLandmarks[9]
  const wristImg = imageLandmarks[0]
  const indexMcpImg = imageLandmarks[5]
  const pinkyMcpImg = imageLandmarks[17]

  const palmProjWidth = Math.hypot(indexMcpImg.x - pinkyMcpImg.x, indexMcpImg.y - pinkyMcpImg.y)
  const palmProjLength = Math.max(
    Math.hypot(palmImg.x - wristImg.x, palmImg.y - wristImg.y),
    1e-4
  )
  const palmFacing = rawPose === 'open' && palmProjWidth / palmProjLength >= 0.42

  const rawAnchorX = rawPose === 'fist' ? 1 - palmImg.x : rawPose === 'point' ? 1 - indexImg.x : 1 - (thumbImg.x + indexImg.x) * 0.5
  const rawAnchorY = rawPose === 'fist' ? palmImg.y : rawPose === 'point' ? indexImg.y : (thumbImg.y + indexImg.y) * 0.5

  const x = remap(rawAnchorX, BOX_X_MIN, BOX_X_MAX)
  const y = remap(rawAnchorY, BOX_Y_MIN, BOX_Y_MAX)
  const palmX = remap(1 - palmImg.x, BOX_X_MIN, BOX_X_MAX)
  const palmY = remap(palmImg.y, BOX_Y_MIN, BOX_Y_MAX)

  let minX = 1
  let maxX = 0
  let minY = 1
  let maxY = 0
  for (let i = 0; i < imageLandmarks.length; i++) {
    const mx = 1 - imageLandmarks[i].x
    const my = imageLandmarks[i].y
    if (mx < minX) minX = mx
    if (mx > maxX) maxX = mx
    if (my < minY) minY = my
    if (my > maxY) maxY = my
  }

  const edges: EdgeProximity = {
    left: clamp01((EDGE_MARGIN - minX) / EDGE_MARGIN),
    right: clamp01((maxX - (1 - EDGE_MARGIN)) / EDGE_MARGIN),
    top: clamp01((EDGE_MARGIN - minY) / EDGE_MARGIN),
    bottom: clamp01((maxY - (1 - EDGE_MARGIN)) / EDGE_MARGIN),
  }

  return { id, x, y, palmX, palmY, pinchRatio, rawPose, palmFacing, edges }
}
