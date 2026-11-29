import test from 'node:test'
import assert from 'node:assert/strict'
import { PearcePerfMonitor } from './perfMonitor'

test('PearcePerfMonitor computes fps, p50/p95 frame and work times, and 10s spike window', () => {
  const monitor = new PearcePerfMonitor()

  // Feed 60 frames at ~16.6ms from t=1000..1996, with one 48ms spike inside the 2s window
  let t = 1000
  for (let i = 0; i < 60; i++) {
    const dt = i === 30 ? 48 : 16.6
    t += dt
    const work = i === 30 ? 22.5 : 3.2
    monitor.recordFrame(t, dt, work, 112, 121496, 2)
  }

  const snap = monitor.getSnapshot(t)
  assert.equal(snap.sampleCount, 60)
  assert.equal(snap.drawCalls, 112)
  assert.equal(snap.triangles, 121496)
  assert.equal(snap.pixelRatio, 2)
  assert.equal(snap.qualityTier, 'full')
  assert.ok(snap.fps > 55 && snap.fps < 61, `expected fps ~58.5, got ${snap.fps}`)
  assert.ok(Math.abs(snap.frameP50Ms - 16.6) < 0.05)
  assert.ok(Math.abs(snap.workP50Ms - 3.2) < 0.05)
  assert.equal(snap.longestFrame10sMs, 48)
  assert.ok(snap.frameP95Ms >= 16.6)

  // Feed 100 more stable frames so the 48ms spike falls outside the 2s p95 window but stays inside 10s
  for (let i = 0; i < 100; i++) {
    t += 16.6
    monitor.recordFrame(t, 16.6, 2.5, 112, 121496, 2)
  }
  const midSnap = monitor.getSnapshot(t)
  assert.ok(Math.abs(midSnap.frameP95Ms - 16.6) < 0.05)
  assert.equal(midSnap.longestFrame10sMs, 48)

  // Advance well past 10s with stable 16.6ms frames -> spike expires from longestFrame10sMs
  for (let i = 0; i < 600; i++) {
    t += 16.6
    monitor.recordFrame(t, 16.6, 2.5, 112, 121496, 2)
  }
  const lateSnap = monitor.getSnapshot(t)
  assert.ok(Math.abs(lateSnap.longestFrame10sMs - 16.6) < 0.05)
})

test('PearcePerfMonitor computes p95 accurately on ordered latency spread', () => {
  const monitor = new PearcePerfMonitor()
  let t = 1000
  for (let i = 1; i <= 20; i++) {
    t += 20
    monitor.recordFrame(t, i, i * 0.5, 10, 500, 1)
  }
  const snap = monitor.getSnapshot(t)
  // 20 samples [1..20]: p50 = index 9 => 10, p95 = index ceil(19)-1=18 => 19
  assert.equal(snap.frameP50Ms, 10)
  assert.equal(snap.frameP95Ms, 19)
  assert.equal(snap.workP50Ms, 5)
  assert.equal(snap.workP95Ms, 9.5)
})

test('PearcePerfMonitor tracks hand-tracking fps, latency, stale decay, and reset', () => {
  const monitor = new PearcePerfMonitor()
  for (let i = 1; i <= 30; i++) {
    const ts = 5000 + i * (1000 / 30)
    monitor.recordTracking(ts, i >= 29 ? 20 : 8, 'GPU')
  }

  const activeSnap = monitor.getSnapshot(6000)
  assert.equal(activeSnap.trackingDelegate, 'GPU')
  assert.equal(activeSnap.trackingFps, 30)
  assert.ok(activeSnap.trackingLatencyMs > 8 && activeSnap.trackingLatencyMs < 9)
  assert.equal(activeSnap.trackingLatencyP95Ms, 20)

  // Stale (> 1000ms after last sample) drops tracking fps & latency to 0
  const staleSnap = monitor.getSnapshot(7500)
  assert.equal(staleSnap.trackingFps, 0)
  assert.equal(staleSnap.trackingLatencyMs, 0)
  assert.equal(staleSnap.trackingLatencyP95Ms, 0)

  monitor.recordFrame(7500, 16.6, 2.0, 50, 1000, 2)
  monitor.reset()
  const cleared = monitor.getSnapshot(7500)
  assert.equal(cleared.sampleCount, 0)
  assert.equal(cleared.fps, 0)
  assert.equal(cleared.longestFrame10sMs, 0)
  assert.equal(cleared.trackingFps, 0)
})
