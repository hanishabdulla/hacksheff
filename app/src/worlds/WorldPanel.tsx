import {
  Component,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ErrorInfo,
  type ReactNode,
} from 'react'
import * as THREE from 'three'
import { Canvas } from '@react-three/fiber'
import {
  AlertTriangle,
  Compass,
  Eye,
  EyeOff,
  Info,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  SlidersHorizontal,
  X,
} from 'lucide-react'
import type { WorldScene } from './contracts'
import { PendulumRuntime } from './physics'
import { detectWebGLSupport, normalizeCeramicColor } from './visual-materials'
import { PendulumStage, type PendulumSnapshot } from './visual-scene'
import './world-panel.css'

type SceneObject = WorldScene['objects'][number]
type BobObject = Extract<SceneObject, { kind: 'bob' }>
type SceneConnection = WorldScene['connections'][number]

export interface WorldPanelProps {
  scene: WorldScene
  onClose: () => void
  onSceneChange?: (scene: WorldScene) => void
  onSnapshot?: (snapshot: ReturnType<PendulumRuntime['snapshot']>) => void
  sourceLabel?: string
  syncState?: string
  message?: string
}

const SPEED_OPTIONS = [
  { label: '0.25×', value: 0.25 },
  { label: '0.5×', value: 0.5 },
  { label: '1×', value: 1 },
  { label: '2×', value: 2 },
] as const

const GRAVITY_PRESETS = [
  { label: 'Moon', value: 1.62 },
  { label: 'Mars', value: 3.72 },
  { label: 'Earth', value: 9.81 },
  { label: 'Jupiter', value: 24.79 },
] as const

const SNAPSHOT_EMIT_INTERVAL_MS = 1000
const HUD_UPDATE_INTERVAL_MS = 60

interface ErrorBoundaryState {
  hasError: boolean
  errorMessage: string
}

class WorldErrorBoundary extends Component<
  { children: ReactNode; onRetry: () => void },
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = { hasError: false, errorMessage: '' }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error?.message || 'Unexpected 3D exhibit rendering error.',
    }
  }

  componentDidCatch(_error: Error, _info: ErrorInfo) {
    // Handled gracefully by fallback card
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="wp-fallback" role="alert">
          <div className="wp-fallback-card">
            <AlertTriangle size={24} color="#c2593f" />
            <h3 className="wp-fallback-title">3D Exhibit Paused</h3>
            <p className="wp-fallback-desc">{this.state.errorMessage}</p>
            <button
              type="button"
              className="wp-retry-btn"
              onClick={() => {
                this.setState({ hasError: false, errorMessage: '' })
                this.props.onRetry()
              }}
            >
              <RefreshCw size={14} />
              Reload Exhibit
            </button>
          </div>
        </div>
      )
    }
    return this.props.children
  }
}

function getBobLabel(bob: BobObject, idx: number): string {
  const maybeLabel = (bob as { label?: unknown }).label
  if (typeof maybeLabel === 'string' && maybeLabel.trim().length > 0) {
    return maybeLabel.trim()
  }
  return `Bob ${idx + 1}`
}

function formatAssumptionsNote(assumptions: WorldScene['assumptions']): string {
  const baseline = 'Planar XY · Point-mass bobs · Massless inextensible rods/ropes'
  if (Array.isArray(assumptions)) {
    const items = assumptions.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    if (items.length > 0) {
      return items.join(' · ')
    }
  }
  return baseline
}

const retainedRuntimes = new Map<string, PendulumRuntime>()

export function WorldPanel({
  scene,
  onClose,
  onSceneChange,
  onSnapshot,
  sourceLabel,
  syncState,
  message,
}: WorldPanelProps) {
  // Single persistent PendulumRuntime mounted once; reconciled without remounting Canvas
  const runtimeRef = useRef<PendulumRuntime | null>(null)
  if (!runtimeRef.current) {
    runtimeRef.current = retainedRuntimes.get(scene.id) || new PendulumRuntime(scene)
    retainedRuntimes.set(scene.id, runtimeRef.current)
    if (retainedRuntimes.size > 12) retainedRuntimes.delete(retainedRuntimes.keys().next().value!)
  }
  const runtime = runtimeRef.current

  const webglCheck = useMemo(() => detectWebGLSupport(), [])
  const [canvasReady, setCanvasReady] = useState(false)
  const [remountKey, setRemountKey] = useState(0)
  const [localScene, setLocalScene] = useState<WorldScene>(scene)

  const [paused, setPaused] = useState(false)
  const [speed, setSpeed] = useState(1)
  const [showTrails, setShowTrails] = useState(true)
  const [showControls, setShowControls] = useState(true)
  const [resetCounter, setResetCounter] = useState(0)
  const [cameraResetCounter, setCameraResetCounter] = useState(0)

  const bobs = useMemo(
    () => localScene.objects.filter((obj): obj is BobObject => obj.kind === 'bob'),
    [localScene.objects]
  )

  const [selectedBobId, setSelectedBobId] = useState<string | null>(() => bobs[0]?.id ?? null)

  // Keep selectedBobId valid if bobs change during reconciliation
  useEffect(() => {
    if (bobs.length === 0) {
      setSelectedBobId(null)
      return
    }
    if (!selectedBobId || !bobs.some((b) => b.id === selectedBobId)) {
      setSelectedBobId(bobs[0].id)
    }
  }, [bobs, selectedBobId])

  const selectedBob = useMemo(
    () => bobs.find((b) => b.id === selectedBobId) ?? bobs[0] ?? null,
    [bobs, selectedBobId]
  )

  const selectedConnection: SceneConnection | null = useMemo(() => {
    if (!selectedBob) return localScene.connections[0] ?? null
    return (
      localScene.connections.find((c) => c.to === selectedBob.id) ??
      localScene.connections.find((c) => c.from === selectedBob.id) ??
      localScene.connections[0] ??
      null
    )
  }, [localScene.connections, selectedBob])

  // Reconcile incoming scene updates into persistent PendulumRuntime without remounting
  const lastReconciledRef = useRef<WorldScene>(scene)
  useEffect(() => {
    setLocalScene(scene)
    if (lastReconciledRef.current !== scene) {
      runtime.reconcile(scene)
      lastReconciledRef.current = scene
    }
  }, [runtime, scene])

  // Sync runtime playback controls
  useEffect(() => {
    runtime.setPaused(paused)
  }, [runtime, paused])

  useEffect(() => {
    runtime.setSpeed(speed)
  }, [runtime, speed])

  // Ref-driven DOM nodes for live telemetry (zero React state updates per frame)
  const timeValRef = useRef<HTMLDivElement | null>(null)
  const keValRef = useRef<HTMLDivElement | null>(null)
  const peValRef = useRef<HTMLDivElement | null>(null)
  const totalValRef = useRef<HTMLDivElement | null>(null)
  const keBarRef = useRef<HTMLDivElement | null>(null)
  const peBarRef = useRef<HTMLDivElement | null>(null)
  const bobAngleRefs = useRef<Map<string, HTMLSpanElement>>(new Map())

  const lastHudUpdateRef = useRef<number>(0)
  const lastSnapshotEmitRef = useRef<number>(0)
  const onSnapshotRef = useRef(onSnapshot)
  onSnapshotRef.current = onSnapshot

  const writeHudFromSnapshot = useCallback((snap: PendulumSnapshot) => {
    if (timeValRef.current) {
      timeValRef.current.textContent = `${snap.time.toFixed(2)} s`
    }
    if (keValRef.current) {
      keValRef.current.textContent = `${snap.kinetic.toFixed(2)} J`
    }
    if (peValRef.current) {
      peValRef.current.textContent = `${snap.potential.toFixed(2)} J`
    }
    if (totalValRef.current) {
      totalValRef.current.textContent = `${snap.totalEnergy.toFixed(2)} J`
    }

    const kePos = Math.max(0, snap.kinetic)
    const pePos = Math.max(0, snap.potential)
    const energySum = kePos + pePos
    if (keBarRef.current && peBarRef.current) {
      if (energySum > 1e-5) {
        keBarRef.current.style.width = `${(kePos / energySum) * 100}%`
        peBarRef.current.style.width = `${(pePos / energySum) * 100}%`
      } else {
        keBarRef.current.style.width = '0%'
        peBarRef.current.style.width = '0%'
      }
    }

    for (const [id, el] of bobAngleRefs.current.entries()) {
      const rad = snap.angles[id] ?? 0
      const deg = (rad * 180) / Math.PI
      const omega = snap.velocities[id] ?? 0
      el.textContent = `${deg.toFixed(1)}° (${rad.toFixed(2)} rad) · ${omega.toFixed(2)} rad/s`
    }
  }, [])

  // Populate initial HUD readout immediately on mount/reconcile
  useEffect(() => {
    writeHudFromSnapshot(runtime.snapshot())
  }, [runtime, localScene, writeHudFromSnapshot])

  const handleFrameSnapshot = useCallback(
    (snap: PendulumSnapshot) => {
      const now = performance.now()
      if (now - lastHudUpdateRef.current >= HUD_UPDATE_INTERVAL_MS) {
        lastHudUpdateRef.current = now
        writeHudFromSnapshot(snap)
      }
      if (onSnapshotRef.current && now - lastSnapshotEmitRef.current >= SNAPSHOT_EMIT_INTERVAL_MS) {
        lastSnapshotEmitRef.current = now
        onSnapshotRef.current(snap)
      }
    },
    [writeHudFromSnapshot]
  )

  const handleReset = useCallback(() => {
    runtime.reset()
    setResetCounter((c) => c + 1)
    const snap = runtime.snapshot()
    writeHudFromSnapshot(snap)
    lastSnapshotEmitRef.current = performance.now()
    onSnapshotRef.current?.(snap)
  }, [runtime, writeHudFromSnapshot])

  const emitSceneUpdate = useCallback(
    (nextScene: WorldScene) => {
      setLocalScene(nextScene)
      runtime.reconcile(nextScene)
      lastReconciledRef.current = nextScene
      onSceneChange?.(nextScene)
    },
    [runtime, onSceneChange]
  )

  const handleGravityChange = useCallback(
    (nextGravity: number) => {
      const clamped = Math.max(0.1, Math.min(35, Math.round(nextGravity * 100) / 100))
      runtime.setGravity(clamped)
      const nextScene: WorldScene = { ...localScene, gravity: clamped }
      setLocalScene(nextScene)
      lastReconciledRef.current = nextScene
      onSceneChange?.(nextScene)
    },
    [runtime, localScene, onSceneChange]
  )

  const handleLengthChange = useCallback(
    (connectionId: string, nextLength: number) => {
      const clamped = Math.max(0.25, Math.min(4.0, Math.round(nextLength * 100) / 100))
      const nextScene: WorldScene = {
        ...localScene,
        connections: localScene.connections.map((c) =>
          c.id === connectionId ? { ...c, length: clamped } : c
        ),
      }
      emitSceneUpdate(nextScene)
    },
    [localScene, emitSceneUpdate]
  )

  const handleMassChange = useCallback(
    (bobId: string, nextMass: number) => {
      const clamped = Math.max(0.1, Math.min(10.0, Math.round(nextMass * 100) / 100))
      const nextScene: WorldScene = {
        ...localScene,
        objects: localScene.objects.map((obj) =>
          obj.id === bobId && obj.kind === 'bob' ? { ...obj, mass: clamped } : obj
        ),
      }
      emitSceneUpdate(nextScene)
    },
    [localScene, emitSceneUpdate]
  )

  const assumptionsNote = useMemo(
    () => formatAssumptionsNote(localScene.assumptions),
    [localScene.assumptions]
  )

  return (
    <aside className="world-panel" aria-label="Interactive 3D Pendulum Exhibit">
      {/* Header */}
      <header className="wp-header">
        <div className="wp-title-group">
          <div className="wp-title-row">
            <span className="wp-emblem" aria-hidden="true" />
            <h2 className="wp-title">{localScene.title || 'Pendulum Exhibit'}</h2>
          </div>
          {(sourceLabel || syncState) && (
            <div className="wp-badges">
              {sourceLabel && (
                <span className="wp-badge wp-badge--source">{sourceLabel}</span>
              )}
              {syncState && (
                <span className="wp-badge wp-badge--sync">{syncState}</span>
              )}
            </div>
          )}
        </div>

        <div className="wp-header-actions">
          <button
            type="button"
            className={`wp-icon-btn ${showTrails ? 'wp-icon-btn--active' : ''}`}
            onClick={() => setShowTrails((v) => !v)}
            title={showTrails ? 'Hide path trails' : 'Show path trails'}
            aria-label={showTrails ? 'Hide path trails' : 'Show path trails'}
          >
            {showTrails ? <Eye size={16} /> : <EyeOff size={16} />}
          </button>
          <button
            type="button"
            className={`wp-icon-btn ${showControls ? 'wp-icon-btn--active' : ''}`}
            onClick={() => setShowControls((v) => !v)}
            title={showControls ? 'Hide physics controls' : 'Show physics controls'}
            aria-label={showControls ? 'Hide physics controls' : 'Show physics controls'}
          >
            <SlidersHorizontal size={16} />
          </button>
          <button
            type="button"
            className="wp-icon-btn"
            onClick={onClose}
            title="Close 3D panel"
            aria-label="Close 3D panel"
          >
            <X size={16} />
          </button>
        </div>
      </header>

      {/* Optional message / status banner */}
      {message && (
        <div className="wp-message">
          <Info size={14} style={{ flexShrink: 0, color: '#c2593f' }} />
          <span>{message}</span>
        </div>
      )}

      {/* 3D Viewport */}
      <div className="wp-stage-wrap">
        <div className="wp-stage-overlay-top">
          <span className="wp-stage-pill">
            Drag bob in XY plane · Orbit to inspect
          </span>
          <button
            type="button"
            className="wp-stage-btn"
            onClick={() => setCameraResetCounter((c) => c + 1)}
            title="Reset camera angle"
          >
            <Compass size={13} />
            Reset View
          </button>
        </div>

        {!webglCheck.supported ? (
          <div className="wp-fallback" role="alert">
            <div className="wp-fallback-card">
              <AlertTriangle size={24} color="#c2593f" />
              <h3 className="wp-fallback-title">WebGL 3D Unavailable</h3>
              <p className="wp-fallback-desc">
                {webglCheck.reason ||
                  'Hardware-accelerated WebGL is unavailable in this browser context. Physics telemetry remains active below.'}
              </p>
            </div>
          </div>
        ) : (
          <WorldErrorBoundary
            onRetry={() => {
              setCanvasReady(false)
              setRemountKey((k) => k + 1)
            }}
          >
            {!canvasReady && (
              <div className="wp-loading-overlay" aria-live="polite">
                <div className="wp-spinner" />
                <div style={{ fontSize: 13, fontWeight: 600 }}>Preparing 3D Exhibit…</div>
              </div>
            )}
            <Canvas
              key={remountKey}
              shadows="soft"
              dpr={[1, 1.5]}
              camera={{ position: [0.6, 1.4, 5.2], fov: 40, near: 0.1, far: 60 }}
              gl={{
                antialias: true,
                powerPreference: 'high-performance',
                toneMapping: THREE.ACESFilmicToneMapping,
                toneMappingExposure: 1.04,
              }}
              onCreated={() => setCanvasReady(true)}
            >
              <PendulumStage
                runtime={runtime}
                scene={localScene}
                selectedBobId={selectedBob?.id ?? null}
                onSelectBob={setSelectedBobId}
                showTrails={showTrails}
                resetCounter={resetCounter}
                cameraResetCounter={cameraResetCounter}
                onFrameSnapshot={handleFrameSnapshot}
                onCanvasReady={() => setCanvasReady(true)}
              />
            </Canvas>
          </WorldErrorBoundary>
        )}
      </div>

      {/* Live Measurements & Energy Strip */}
      <section className="wp-telemetry" aria-label="Live Physics Measurements">
        <div className="wp-metrics-grid">
          <div className="wp-metric">
            <div className="wp-metric-label">Time</div>
            <div className="wp-metric-val" ref={timeValRef}>
              0.00 s
            </div>
          </div>
          <div className="wp-metric wp-metric--ke">
            <div className="wp-metric-label">Kinetic</div>
            <div className="wp-metric-val" ref={keValRef}>
              0.00 J
            </div>
          </div>
          <div className="wp-metric wp-metric--pe">
            <div className="wp-metric-label">Potential</div>
            <div className="wp-metric-val" ref={peValRef}>
              0.00 J
            </div>
          </div>
          <div className="wp-metric">
            <div className="wp-metric-label">Total E</div>
            <div className="wp-metric-val" ref={totalValRef}>
              0.00 J
            </div>
          </div>
        </div>

        <div className="wp-energy-bar-track" aria-hidden="true">
          <div className="wp-energy-bar-ke" ref={keBarRef} style={{ width: '0%' }} />
          <div className="wp-energy-bar-pe" ref={peBarRef} style={{ width: '0%' }} />
        </div>

        {bobs.length > 0 && (
          <div className="wp-bob-readouts">
            {bobs.map((bob, idx) => {
              const color = normalizeCeramicColor(bob.color, idx)
              const isSelected = selectedBob?.id === bob.id
              return (
                <button
                  key={bob.id}
                  type="button"
                  className={`wp-bob-chip ${isSelected ? 'wp-bob-chip--selected' : ''}`}
                  onClick={() => setSelectedBobId(bob.id)}
                  title={`Select Bob ${idx + 1} (${bob.mass.toFixed(2)} kg)`}
                >
                  <span className="wp-bob-swatch" style={{ background: color }} />
                  <span>{getBobLabel(bob, idx)}</span>
                  <span
                    ref={(el) => {
                      if (el) bobAngleRefs.current.set(bob.id, el)
                      else bobAngleRefs.current.delete(bob.id)
                    }}
                  >
                    0.0° (0.00 rad) · 0.00 rad/s
                  </span>
                </button>
              )
            })}
          </div>
        )}
      </section>

      {/* Transport & Graph Controls */}
      {showControls && (
        <section className="wp-controls" aria-label="Simulation Controls">
          <div className="wp-transport-row">
            <div className="wp-btn-group">
              <button
                type="button"
                className="wp-primary-btn"
                onClick={() => setPaused((p) => !p)}
              >
                {paused ? <Play size={14} /> : <Pause size={14} />}
                {paused ? 'Resume' : 'Pause'}
              </button>
              <button type="button" className="wp-secondary-btn" onClick={handleReset}>
                <RotateCcw size={14} />
                Reset
              </button>
            </div>

            <div className="wp-speed-group" role="group" aria-label="Playback speed">
              {SPEED_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  className={`wp-speed-btn ${speed === opt.value ? 'wp-speed-btn--active' : ''}`}
                  onClick={() => setSpeed(opt.value)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="wp-sliders-grid">
            {/* Gravity Control */}
            <div className="wp-slider-block">
              <div className="wp-slider-head">
                <span>Gravity</span>
                <span className="wp-slider-value">{localScene.gravity.toFixed(2)} m/s²</span>
              </div>
              <input
                type="range"
                className="wp-range"
                min={0.5}
                max={25}
                step={0.05}
                value={localScene.gravity}
                onChange={(e) => handleGravityChange(Number(e.target.value))}
                aria-label="Gravity in meters per second squared"
              />
              <div className="wp-preset-row">
                {GRAVITY_PRESETS.map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    className={`wp-preset-chip ${
                      Math.abs(localScene.gravity - preset.value) < 0.08
                        ? 'wp-preset-chip--active'
                        : ''
                    }`}
                    onClick={() => handleGravityChange(preset.value)}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Length Control for Selected Bob's Connection */}
            {selectedConnection && (
              <div className="wp-slider-block">
                <div className="wp-slider-head">
                  <span>
                    {selectedConnection.kind === 'rope' ? 'Rope' : 'Rod'} Length
                    {bobs.length > 1 && selectedBob
                      ? ` (${getBobLabel(selectedBob, bobs.findIndex((b) => b.id === selectedBob.id))})`
                      : ''}
                  </span>
                  <span className="wp-slider-value">
                    {selectedConnection.length.toFixed(2)} m
                  </span>
                </div>
                <input
                  type="range"
                  className="wp-range"
                  min={0.35}
                  max={3.5}
                  step={0.05}
                  value={selectedConnection.length}
                  onChange={(e) =>
                    handleLengthChange(selectedConnection.id, Number(e.target.value))
                  }
                  aria-label="Pendulum rod or rope length in meters"
                />
              </div>
            )}

            {/* Mass Control for Selected Bob */}
            {selectedBob && (
              <div className="wp-slider-block">
                <div className="wp-slider-head">
                  <span>
                    Mass
                    {bobs.length > 1
                      ? ` (${getBobLabel(selectedBob, bobs.findIndex((b) => b.id === selectedBob.id))})`
                      : ''}
                  </span>
                  <span className="wp-slider-value">{selectedBob.mass.toFixed(2)} kg</span>
                </div>
                <input
                  type="range"
                  className="wp-range"
                  min={0.2}
                  max={6.0}
                  step={0.1}
                  value={selectedBob.mass}
                  onChange={(e) => handleMassChange(selectedBob.id, Number(e.target.value))}
                  aria-label="Bob mass in kilograms"
                />
              </div>
            )}
          </div>
        </section>
      )}

      {/* Discreet Scientific Assumption Footer */}
      <footer className="wp-assumption-footer" title={assumptionsNote}>
        <div className="wp-assumption-text">
          <Info size={12} style={{ flexShrink: 0 }} />
          <span>Model: {assumptionsNote}</span>
        </div>
      </footer>
    </aside>
  )
}
