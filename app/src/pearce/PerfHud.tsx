import { useEffect, useState } from 'react'
import type { PearcePerfMonitor, PerfSnapshot } from './perfMonitor'

export interface PerfHudProps {
  monitor: PearcePerfMonitor
  darkSurface?: boolean
}

export function PerfHud({ monitor, darkSurface = false }: PerfHudProps) {
  const [snap, setSnap] = useState<PerfSnapshot>(() => monitor.getSnapshot())

  useEffect(() => {
    setSnap(monitor.getSnapshot())
    const timer = setInterval(() => {
      setSnap(monitor.getSnapshot())
    }, 250)
    return () => clearInterval(timer)
  }, [monitor])

  const trackText =
    snap.trackingDelegate === 'off'
      ? 'off'
      : `${snap.trackingFps.toFixed(1)} fps · ${snap.trackingLatencyMs.toFixed(1)} ms (${snap.trackingDelegate})`

  return (
    <aside
      className={`pearce-perf-hud ${darkSurface ? 'is-dark' : ''}`}
      aria-label="Performance metrics"
    >
      <div className="pearce-perf-head">
        <strong>PERF · P to hide</strong>
        <span>
          tier: {snap.qualityTier} · dpr {snap.pixelRatio.toFixed(1)}
        </span>
      </div>
      <dl className="pearce-perf-grid">
        <dt>Render FPS</dt>
        <dd>{snap.fps.toFixed(1)}</dd>
        <dt>Frame p50 / p95</dt>
        <dd>
          {snap.frameP50Ms.toFixed(1)} / {snap.frameP95Ms.toFixed(1)} ms
        </dd>
        <dt>Work p50 / p95</dt>
        <dd>
          {snap.workP50Ms.toFixed(1)} / {snap.workP95Ms.toFixed(1)} ms
        </dd>
        <dt>Longest (10s)</dt>
        <dd>{snap.longestFrame10sMs.toFixed(1)} ms</dd>
        <dt>Tracking</dt>
        <dd>{trackText}</dd>
        <dt>Draw / Tris</dt>
        <dd>
          {snap.drawCalls} calls · {snap.triangles.toLocaleString()} tris
        </dd>
        <dt>JS Heap</dt>
        <dd>{snap.jsHeapMb !== null ? `${snap.jsHeapMb.toFixed(1)} MB` : 'n/a'}</dd>
      </dl>
    </aside>
  )
}
