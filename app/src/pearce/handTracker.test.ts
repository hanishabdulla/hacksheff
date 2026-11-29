import test from 'node:test'
import assert from 'node:assert/strict'
import { HandTracker } from './handTracker'
import { classifyHandSample } from './pose'

test('A closed fist stays a fist even when thumb and index fingertips touch', () => {
  const landmarks = Array.from({ length: 21 }, () => ({ x: .5, y: .55, z: 0, visibility: 1 }))
  landmarks[0] = { ...landmarks[0], y: .8 }
  landmarks[5] = { ...landmarks[5], x: .4, y: .6 }
  landmarks[17] = { ...landmarks[17], x: .6, y: .6 }
  landmarks[9] = { ...landmarks[9], y: .6 }
  for (const tip of [4, 8, 12, 16, 20]) landmarks[tip] = { ...landmarks[tip], y: .75 }
  landmarks[4].x = .51
  const sample = classifyHandSample(1, landmarks, landmarks, false)
  assert.equal(sample.rawPose, 'fist')
  assert.ok(sample.pinchRatio < .27)
  assert.ok(Math.abs(sample.y - .625) < 1e-6, 'fists track the palm instead of curled fingertips')
  const tracker = new HandTracker({} as HTMLVideoElement)
  const input = tracker as unknown as { reconcileSlots: (samples: typeof sample[], image: typeof landmarks[], world: typeof landmarks[], now: number) => void }
  for (const now of [1000, 1033, 1066, 1100, 1133, 1200]) input.reconcileSlots([sample], [landmarks], [landmarks], now)
  const hand = tracker.getSnapshot(1250).hands[0]
  assert.equal(hand.pose, 'fist')
  assert.equal(hand.pinching, false)
})

test('Finger taps with curled fingers are pinches when the index is forward of the knuckles', () => {
  const landmarks = Array.from({ length:21 }, () => ({ x:.5, y:.5, z:0, visibility:1 }))
  landmarks[0].y = .8
  landmarks[5] = { ...landmarks[5], x:.4, y:.6 }
  landmarks[17] = { ...landmarks[17], x:.6, y:.6 }
  landmarks[9].y = .6
  for (const tip of [12,16,20]) landmarks[tip].y = .75
  landmarks[8].y = .53
  landmarks[4] = { ...landmarks[4], x:.51, y:.53 }
  const sample = classifyHandSample(1,landmarks,landmarks,false)
  assert.equal(sample.rawPose,'pinch')
  const tracker = new HandTracker({} as HTMLVideoElement)
  const input = tracker as unknown as { reconcileSlots: (s: typeof sample[], im: typeof landmarks[], w: typeof landmarks[], t:number) => void }
  for (const t of [1000,1033,1066,1100,1200]) input.reconcileSlots([sample],[landmarks],[landmarks],t)
  const hand = tracker.getSnapshot(1250).hands[0]
  assert.equal(hand.pinching,true)
  assert.equal(hand.pose,'pinch')
  assert.ok(Number.isFinite(hand.palmX))
})
