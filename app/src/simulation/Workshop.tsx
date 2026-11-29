import { HoldToTalk } from "../ai/HoldToTalk";
import { recordStage } from '../ai/diagnostics';
import { annotationText } from './annotation-text';
import {
  Component,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentRef,
  type ReactNode,
} from "react";
import * as THREE from "three";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { OrbitControls } from "@react-three/drei/core/OrbitControls.js";
import {
  X,
  Pause,
  Play,
  RotateCcw,
  SlidersHorizontal,
  Eye,
  EyeOff,
  ChartNoAxesColumn,
  Info,
  Compass,
  ChevronDown,
  LoaderCircle,
  AlertTriangle,
  Mic,
} from "lucide-react";
import { WORKSHOP_LIVE_TOOLS, type Live3DToolResult } from "../ai/live3dSession";
import { useLive3DVoice } from "../ai/useLive3DVoice";
import { Live3DVoiceBar } from "../ai/Live3DVoiceBar";
import type {
  SceneInput,
  ScientificScene,
  SimulationRuntime,
  SimulationSnapshot,
  SimulationAnnotation,
  ParameterValue,
  Vector3,
} from "./contracts";
import { normalizeScene } from "./validation";
import { createSimulationRuntime, PendulumSimulationRuntime } from "./runtime";
import {
  createModelGraph,
  reconcileModelGraph,
  applyModelSnapshot,
  disposeModelGraph,
  modelBounds,
  type ModelGraph,
} from "./model-geometry";
import {
  fitZoom,
  cameraDistance,
  shouldReframe,
  settleCameraControls,
  VIEW_DIRECTIONS,
  restoreZoom,
  resizeZoom,
  type RetainedCamera,
  type WorkshopView,
} from "./camera";
import {
  layoutAnnotations,
  annotationCurve,
  formatMeasurement,
  type ProjectedAnnotation,
  type LabelRect,
} from "./annotation-layout";
import "./workshop.css";

export interface WorldPanelProps {
  scene: SceneInput;
  onClose: () => void;
  onSceneChange?: (scene: ScientificScene) => void;
  onSnapshot?: (snapshot: SimulationSnapshot) => void;
  onAnnotationSpeak?: (text: string) => void;
  apiKey?: string;
  tutorStyle?: "tutor" | "explain";
  sourceLabel?: string;
  syncState?: string;
  message?: string;
}
const retained = new Map<
  string,
  {
    runtime: SimulationRuntime;
    paused: boolean;
    speed: number;
    annotations: boolean;
  }
>();
const cameras = new Map<string, RetainedCamera>();
class WorkshopBoundary extends Component<
  { children: ReactNode; onClose: () => void },
  { error: string }
> {
  state = { error: "" };
  static getDerivedStateFromError(error: Error) {
    return { error: error.message || "The 3D view could not start." };
  }
  render() {
    return this.state.error ? (
      <div className="workshop-unavailable" role="alert">
        <AlertTriangle size={24} />
        <p>Unable to open this 3D view.</p>
        <small>{this.state.error}</small>
        <button onClick={this.props.onClose}>Return to notebook</button>
      </div>
    ) : (
      this.props.children
    );
  }
}
export function Workshop({
  scene: input,
  onClose,
  onSceneChange,
  onSnapshot,
  onAnnotationSpeak,
  apiKey,
  tutorStyle = "explain",
  syncState,
}: WorldPanelProps) {
  const incoming = useMemo(() => normalizeScene(input), [input]);
  const saved = useMemo(() => {
    let value = retained.get(incoming.id);
    if (!value || value.runtime.scene.family !== incoming.family) {
      value = {
        runtime: createSimulationRuntime(incoming),
        paused: false,
        speed: 1,
        annotations: true,
      };
      retained.set(incoming.id, value);
    }
    if (retained.size > 12) {
      const id = retained.keys().next().value!;
      retained.delete(id);
      cameras.delete(id);
    }
    return value;
  }, [incoming.id, incoming.family]);
  const runtime = saved.runtime;
  const [scene, setScene] = useState(incoming);
  const [paused, setPaused] = useState(saved.paused),
    [speed, setSpeed] = useState(saved.speed);
  const [annotations, setAnnotations] = useState(saved.annotations);
  const [panel, setPanel] = useState<
    "parameters" | "measurements" | "assumptions" | null
  >(null);
  const [viewMenu, setViewMenu] = useState(false);
  const [viewRequest, setViewRequest] = useState<{
    view: WorkshopView;
    revision: number;
  }>({
    view: "reset",
    revision: 0,
  });
  const viewerStarted = useRef(performance.now());
  const [ready, setReady] = useState(false),
    [contextLost, setContextLost] = useState(false),
    [error, setError] = useState("");
  const contextCleanup = useRef<(() => void) | null>(null);
  useEffect(() => () => contextCleanup.current?.(), []);
  const [measurements, setMeasurements] = useState<SimulationSnapshot>(() =>
    runtime.snapshot(),
  );
  const time = useRef<HTMLSpanElement>(null),
    lastHUD = useRef(0),
    lastSnapshot = useRef(0);
  const labelHeights = useRef(new Map<string, number>());
  const labelRefs = useRef(new Map<string, HTMLButtonElement>()),
    arrowRefs = useRef(new Map<string, SVGPathElement>()),
    valueRefs = useRef(new Map<string, HTMLSpanElement>());
  const captureFrameRef = useRef<(() => string | null) | null>(null);
  useEffect(() => {
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const id = (entry.target as HTMLElement).dataset.annotationId;
        if (id) labelHeights.current.set(id, entry.contentRect.height);
      }
    });
    for (const node of labelRefs.current.values()) observer.observe(node);
    return () => observer.disconnect();
  }, [scene.annotations.map((a) => a.id).join("|")]);
  useEffect(() => {
    runtime.reconcile(incoming);
    setScene(runtime.scene);
  }, [runtime, incoming]);
  useEffect(() => {
    if (runtime instanceof PendulumSimulationRuntime) return runtime.observeLab();
  }, [runtime]);
  useEffect(() => {
    runtime.setPaused(paused);
    saved.paused = paused;
  }, [runtime, paused, saved]);
  useEffect(() => {
    runtime.setSpeed(speed);
    saved.speed = speed;
  }, [runtime, speed, saved]);
  useEffect(() => {
    saved.annotations = annotations;
  }, [annotations, saved]);
  const frame = (snapshot: SimulationSnapshot, now: number) => {
    if (time.current)
      time.current.textContent = snapshot.time.toFixed(1) + " s";
    if (panel === "measurements" && now - lastHUD.current > 140) {
      lastHUD.current = now;
      setMeasurements(snapshot);
    }
    if (onSnapshot && now - lastSnapshot.current > 900) {
      lastSnapshot.current = now;
      onSnapshot(snapshot);
    }
  };
  const parameter = (id: string, value: ParameterValue) => {
    try {
      const next = runtime.setParameter(id, value);
      setScene(next);
      onSceneChange?.(next);
      setError("");
      const desc = next.parameters.find((p) => p.id === id);
      liveVoiceRef.current.notifyInteraction(
        `Student adjusted ${desc?.label || id} to ${value}${desc?.unit ? ` ${desc.unit}` : ""}.`,
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "This value is not supported.");
    }
  };
  const view = (kind: WorkshopView) => {
    setViewRequest((v) => ({ view: kind, revision: v.revision + 1 }));
    setViewMenu(false);
    liveVoiceRef.current.notifyInteraction(`Student changed camera view to ${kind}.`);
  };
  const liveVoice = useLive3DVoice({
    apiKey,
    tutorStyle,
    workspaceKind: "workshop",
    tools: WORKSHOP_LIVE_TOOLS,
    getContextSummary: () => {
      const snap = runtime.snapshot();
      const paramLines = scene.parameters
        .map(
          (p) =>
            `${p.id} ("${p.label}"): ${p.value}${p.unit ? ` ${p.unit}` : ""}` +
            (typeof p.min === "number" && typeof p.max === "number"
              ? ` [range ${p.min}..${p.max}]`
              : ""),
        )
        .join("; ");
      const measLines = scene.measurements
        .map((m) => {
          const val = snap.measurements[m.id];
          return `${m.label}: ${typeof val === "number" ? formatMeasurement(val, m.unit) : "n/a"}`;
        })
        .join("; ");
      return [
        `Simulation: ${scene.title} (family: ${scene.family})`,
        `Playback: ${paused ? "paused" : "running"} at ${speed}x, t=${snap.time.toFixed(2)}s`,
        paramLines ? `Parameters: ${paramLines}` : "",
        measLines ? `Live measurements: ${measLines}` : "",
      ]
        .filter(Boolean)
        .join("\n");
    },
    captureFrameJpeg: () => captureFrameRef.current?.() ?? null,
    onToolCall: (name, args): Live3DToolResult => {
      switch (name) {
        case "set_parameter": {
          const query = String(args.parameterId ?? "").trim().toLowerCase();
          const target =
            scene.parameters.find((p) => p.id.toLowerCase() === query) ||
            scene.parameters.find((p) => p.label.toLowerCase() === query) ||
            scene.parameters.find((p) => p.label.toLowerCase().includes(query));
          if (!target) {
            return {
              response: {
                ok: false,
                error: `Unknown parameter "${query}".`,
                availableParameters: scene.parameters.map((p) => ({ id: p.id, label: p.label })),
              },
            };
          }
          let val = Number(args.value);
          if (!Number.isFinite(val)) {
            return { response: { ok: false, error: "Invalid numeric value." } };
          }
          if (typeof target.min === "number") val = Math.max(target.min, val);
          if (typeof target.max === "number") val = Math.min(target.max, val);
          const next = runtime.setParameter(target.id, val);
          setScene(next);
          onSceneChange?.(next);
          const formatted = formatMeasurement(val, target.unit);
          return {
            response: { ok: true, parameterId: target.id, label: target.label, value: val },
            actionLabel: `${target.label} → ${formatted}`,
          };
        }
        case "set_playback": {
          const playing = Boolean(args.playing);
          setPaused(!playing);
          if (typeof args.speed === "number" && Number.isFinite(args.speed)) {
            const targetSpeed = args.speed;
            const allowed = [0.25, 0.5, 1, 2];
            const nearest = allowed.reduce((a, b) =>
              Math.abs(b - targetSpeed) < Math.abs(a - targetSpeed) ? b : a,
            );
            setSpeed(nearest);
            return {
              response: { ok: true, playing, speed: nearest },
              actionLabel: playing ? `Playing at ${nearest}×` : "Paused",
            };
          }
          return {
            response: { ok: true, playing },
            actionLabel: playing ? "Resumed" : "Paused",
          };
        }
        case "set_camera_view": {
          const v = String(args.view ?? "reset") as WorkshopView;
          const valid: WorkshopView[] = ["reset", "front", "side", "isometric"];
          const chosen = valid.includes(v) ? v : "reset";
          setViewRequest((prev) => ({ view: chosen, revision: prev.revision + 1 }));
          return {
            response: { ok: true, view: chosen },
            actionLabel: `View: ${chosen}`,
          };
        }
        case "reset_simulation": {
          runtime.reset();
          setMeasurements(runtime.snapshot());
          return {
            response: { ok: true },
            actionLabel: "Reset simulation",
          };
        }
        case "get_live_measurements": {
          const snap = runtime.snapshot();
          const readings: Record<string, string> = {};
          for (const m of scene.measurements) {
            const v = snap.measurements[m.id];
            if (typeof v === "number") readings[m.label] = formatMeasurement(v, m.unit);
          }
          return {
            response: {
              ok: true,
              timeSeconds: Number(snap.time.toFixed(2)),
              paused,
              speed,
              readings,
              parameters: scene.parameters.map((p) => ({
                id: p.id,
                label: p.label,
                value: p.value,
                unit: p.unit,
              })),
            },
          };
        }
        default:
          return { response: { ok: false, error: `Unknown tool "${name}"` } };
      }
    },
  });
  const liveVoiceRef = useRef(liveVoice);
  liveVoiceRef.current = liveVoice;
  return (
    <section
      className="world-panel workshop"
      data-lesson-workspace="physics"
      data-ready={ready && !contextLost ? "true" : "false"}
      data-scene-title={scene.title}
      aria-label="Interactive scientific workshop"
      onWheel={(e) => e.stopPropagation()}
      onTouchMove={(e) => e.stopPropagation()}
    >
      <header className="workshop-header">
        <div className="workshop-title">
          <span className="workshop-title-mark" />
          {scene.title}
        </div>
        <div className="workshop-header-actions">
          {syncState && syncState !== "Synced" && (
            <span className="workshop-sync" aria-label={syncState}>
              <LoaderCircle size={13} />
            </span>
          )}

          <button
            className={annotations ? "is-active" : ""}
            aria-label={annotations ? "Hide annotations" : "Show annotations"}
            title={annotations ? "Hide annotations" : "Show annotations"}
            onClick={() => setAnnotations((v) => !v)}
          >
            {annotations ? <Eye size={17} /> : <EyeOff size={17} />}
          </button>
          <button
            className={panel === "measurements" ? "is-active" : ""}
            aria-label="Measurements"
            title="Measurements"
            aria-expanded={panel === "measurements"}
            onClick={() =>
              setPanel((v) => (v === "measurements" ? null : "measurements"))
            }
          >
            <ChartNoAxesColumn size={17} />
          </button>
          <button
            className={panel === "parameters" ? "is-active" : ""}
            aria-label="Parameters"
            title="Parameters"
            aria-expanded={panel === "parameters"}
            onClick={() =>
              setPanel((v) => (v === "parameters" ? null : "parameters"))
            }
          >
            <SlidersHorizontal size={17} />
          </button>
          <button
            className={panel === "assumptions" ? "is-active" : ""}
            aria-label="Model assumptions"
            title="Model assumptions"
            aria-expanded={panel === "assumptions"}
            onClick={() =>
              setPanel((v) => (v === "assumptions" ? null : "assumptions"))
            }
          >
            <Info size={17} />
          </button>
          <i />
          <button
            onClick={onClose}
            aria-label="Close 3D panel"
            title="Return to notebook"
          >
            <X size={20} />
          </button>
        </div>
      </header>
      <div className="workshop-stage">
        <WorkshopBoundary onClose={onClose}>
          <Canvas
            orthographic
            shadows
            dpr={[1, 1.5]}
            resize={{ offsetSize: true }}
            camera={{ position: [1, 0.2, 6], zoom: 110, near: 0.01, far: 200 }}
            gl={{
              antialias: true,
              alpha: false,
              powerPreference: "high-performance",
              toneMapping: THREE.ACESFilmicToneMapping,
              toneMappingExposure: 1.06,
            }}
            onCreated={({ gl }) => {
              recordStage({ stage: "viewer-loading", ms: performance.now() - viewerStarted.current, outcome: "ok", count: scene.objects.length });
              const dom = gl.domElement;
              const onLost = (event: Event) => {
                event.preventDefault();
                setContextLost(true);
              };
              const onRestored = () => {
                setContextLost(false);
              };
              dom.addEventListener("webglcontextlost", onLost, false);
              dom.addEventListener("webglcontextrestored", onRestored, false);
              contextCleanup.current?.();
              contextCleanup.current = () => {
                dom.removeEventListener("webglcontextlost", onLost, false);
                dom.removeEventListener("webglcontextrestored", onRestored, false);
              };
            }}
          >
            <WorkshopStage
              scene={scene}
              runtime={runtime}
              viewRequest={viewRequest}
              annotations={annotations}
              reservedRight={panel ? 288 : 0}
              labels={labelRefs.current}
              labelHeights={labelHeights.current}
              arrows={arrowRefs.current}
              values={valueRefs.current}
              captureFrameRef={captureFrameRef}
              onUserInteract={(summary) => liveVoiceRef.current.notifyInteraction(summary)}
              onFrame={frame}
              onReady={() => setReady(true)}
            />
          </Canvas>
        </WorkshopBoundary>
        {!ready && (
          <div className="workshop-loading">
            <LoaderCircle size={22} />
            Opening the workshop…
          </div>
        )}
        {contextLost && (
          <div className="workshop-unavailable" role="alert">
            <AlertTriangle size={24} />
            <p>3D graphics paused</p>
            <small>
              Your browser temporarily paused WebGL to free memory. Return to the notebook and
              reopen to resume.
            </small>
            <button onClick={onClose}>Return to notebook</button>
          </div>
        )}
        {annotations && (
          <div
            className="workshop-annotations"
            aria-label="Educational annotations"
          >
            <svg aria-hidden="true">
              <defs>
                <marker
                  id="workshop-arrowhead"
                  markerWidth="7"
                  markerHeight="7"
                  refX="5.8"
                  refY="3.5"
                  orient="auto"
                >
                  <path
                    d="M1 1 L6 3.5 L1 6"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1"
                  />
                </marker>
              </defs>
              {scene.annotations
                .slice()
                .sort((a, b) => b.priority - a.priority)
                .slice(0, 5)
                .map((a) => (
                  <path
                    key={a.id}
                    ref={(node) => {
                      if (node) arrowRefs.current.set(a.id, node);
                      else arrowRefs.current.delete(a.id);
                    }}
                    className="workshop-arrow"
                    markerEnd="url(#workshop-arrowhead)"
                  />
                ))}
            </svg>
            {scene.annotations
              .slice()
              .sort((a, b) => b.priority - a.priority)
              .slice(0, 5)
              .map((a, i) => (
                <button
                  key={a.id}
                  ref={(node) => {
                    if (node) labelRefs.current.set(a.id, node);
                    else labelRefs.current.delete(a.id);
                  }}
                  className="workshop-annotation"
                  data-annotation-id={a.id}
                  style={
                    {
                      "--annotation-delay": `${-i * 1.17}s`,
                      "--annotation-duration": `${4.8 + i * 0.39}s`,
                    } as React.CSSProperties
                  }
                  onClick={() =>
                    onAnnotationSpeak?.(
                      annotationSpeech(a, scene, runtime.snapshot()),
                    )
                  }
                  aria-label={`Explain ${a.title}`}
                  title={onAnnotationSpeak ? "Hear this explanation" : a.text}
                >
                  <span className="annotation-ink" style={{ animation: "none", transform: "none" }}>
                    <strong>{a.title}</strong>
                    <span data-annotation-text>{annotationText(a, scene, runtime.snapshot())}</span>
                    {a.measurementId && (
                      <em
                        ref={(node) => {
                          if (node) valueRefs.current.set(a.id, node);
                          else valueRefs.current.delete(a.id);
                        }}
                      />
                    )}
                  </span>
                </button>
              ))}
          </div>
        )}
        {panel && (
          <aside
            className="workshop-popover"
            aria-label={
              panel === "parameters"
                ? "Simulation parameters"
                : panel === "measurements"
                  ? "Live measurements"
                  : "Model assumptions"
            }
          >
            <header>
              <span>
                {panel === "parameters"
                  ? "Parameters"
                  : panel === "measurements"
                    ? "Measurements"
                    : "About this model"}
              </span>
              <button onClick={() => setPanel(null)} aria-label="Close panel">
                <X size={15} />
              </button>
            </header>
            {panel === "parameters" && (
              <div className="workshop-parameters">
                {scene.parameters.length ? (
                  scene.parameters.map((p) => (
                    <label
                      className="workshop-parameter" data-parameter-id={p.id}
                      key={p.id}
                      title={p.description}
                    >
                      <span className="parameter-heading">
                        <span>{p.label}</span>
                        <output>
                          {typeof p.value === "number"
                            ? formatMeasurement(p.value, p.unit)
                            : p.control === "toggle"
                              ? ""
                              : String(p.value)}
                        </output>
                      </span>
                      {p.control === "slider" ? (
                        <input
                          type="range"
                          aria-label={p.label + (p.unit ? " in " + p.unit : "")}
                          value={Number(p.value)}
                          min={p.min}
                          max={p.max}
                          step={p.step}
                          onChange={(e) =>
                            parameter(p.id, Number(e.target.value))
                          }
                        />
                      ) : p.control === "number" ? (
                        <input
                          type="number"
                          aria-label={p.label}
                          value={Number(p.value)}
                          min={p.min}
                          max={p.max}
                          step={p.step}
                          onChange={(e) => {
                            if (e.target.value !== "")
                              parameter(p.id, Number(e.target.value));
                          }}
                        />
                      ) : p.control === "toggle" ? (
                        <input
                          type="checkbox"
                          aria-label={p.label}
                          checked={Boolean(p.value)}
                          onChange={(e) => parameter(p.id, e.target.checked)}
                        />
                      ) : (
                        <select
                          aria-label={p.label}
                          value={String(p.value)}
                          onChange={(e) => parameter(p.id, e.target.value)}
                        >
                          {p.options?.map((o) => (
                            <option key={o.value} value={o.value}>
                              {o.label}
                            </option>
                          ))}
                        </select>
                      )}
                    </label>
                  ))
                ) : (
                  <p className="workshop-note">
                    This model has no adjustable parameters.
                  </p>
                )}
              </div>
            )}
            {panel === "measurements" && (
              <div className="workshop-measurements">
                {scene.measurements.length ? (
                  scene.measurements.map((m) => (
                    <div key={m.id}>
                      <span>{m.label}</span>
                      <output className="wp-metric-val">
                        {formatMeasurement(
                          measurements.measurements[m.id],
                          m.unit,
                        )}
                      </output>
                    </div>
                  ))
                ) : (
                  <p className="workshop-note">
                    No measurements were defined for this model.
                  </p>
                )}
              </div>
            )}
            {panel === "assumptions" && (
              <div className="workshop-assumptions">
                <p>
                  {scene.family === "pendulum"
                    ? "Planar pendulum dynamics."
                    : scene.family === "gears"
                      ? "Ideal external spur gears."
                      : "Damped spring–mass dynamics."}
                </p>
                {scene.assumptions.map((a, i) => (
                  <p key={i}>{a}</p>
                ))}
                <p className="workshop-note">
                  The tiled workshop is a visual reference, not a collision
                  surface.
                </p>
              </div>
            )}
          </aside>
        )}
        <div className="workshop-view-controls">
          <button
            aria-label="Camera views"
            aria-expanded={viewMenu}
            onClick={() => setViewMenu((v) => !v)}
          >
            <Compass size={16} />
            <span>View</span>
            <ChevronDown size={12} />
          </button>
          {viewMenu && (
            <div className="workshop-view-menu">
              <button onClick={() => view("front")}>Front</button>
              <button onClick={() => view("side")}>Side</button>
              <button onClick={() => view("isometric")}>Isometric</button>
              <button onClick={() => view("reset")}>Reset View</button>
            </div>
          )}
        </div>
        <Live3DVoiceBar
          status={liveVoice.status}
          detail={liveVoice.detail}
          muted={liveVoice.muted}
          micLevel={liveVoice.micLevel}
          aiLevel={liveVoice.aiLevel}
          caption={liveVoice.caption}
          actionChip={liveVoice.actionChip}
          bottomOffset={72}
          onToggleMute={liveVoice.toggleMute}
          onStop={liveVoice.stop}
          onSendText={liveVoice.sendText}
        />
        <div className="workshop-playback" aria-label="Playback">
          <HoldToTalk
            className={`live3d-trigger-btn ${liveVoice.isActive ? "is-active" : ""}`}
            label="Hold to talk in Workshop"
            title="Live back-and-forth voice with markr while it sees your 3D simulation"
            recording={liveVoice.recording} onPress={liveVoice.pressToTalk} onRelease={liveVoice.releaseToTalk} onCancel={liveVoice.cancelTalk}
          >
            <span
              className={`live3d-trigger-dot ${
                liveVoice.status === "listening" ||
                liveVoice.status === "speaking" ||
                liveVoice.status === "muted"
                  ? "is-live"
                  : liveVoice.status === "connecting"
                    ? "is-connecting"
                    : ""
              }`}
            />
            <Mic size={16} />
          </HoldToTalk>
          <button
            onClick={() => {
              setPaused((v) => {
                const next = !v;
                liveVoiceRef.current.notifyInteraction(
                  next ? "Student paused the simulation." : "Student resumed the simulation.",
                );
                return next;
              });
            }}
            aria-label={paused ? "Resume" : "Pause"}
            title={paused ? "Play" : "Pause"}
          >
            {paused ? <Play size={17} /> : <Pause size={17} />}
          </button>
          <button
            aria-label="Reset"
            title="Reset simulation"
            onClick={() => {
              runtime.reset();
              setMeasurements(runtime.snapshot());
              liveVoiceRef.current.notifyInteraction("Student reset the simulation.");
            }}
          >
            <RotateCcw size={16} />
          </button>
          <i />
          <select
            aria-label="Playback speed"
            value={speed}
            onChange={(e) => setSpeed(Number(e.target.value))}
          >
            {[0.25, 0.5, 1, 2].map((s) => (
              <option key={s} value={s}>
                {s}×
              </option>
            ))}
          </select>
          <span ref={time} className="workshop-time">
            0.0 s
          </span>
        </div>
        {error && (
          <div role="alert" className="workshop-error">
            {error}
            <button aria-label="Dismiss error" onClick={() => setError("")}>
              <X size={14} />
            </button>
          </div>
        )}
        <div className="workshop-interaction-hint">
          Drag to orbit <span>·</span> Scroll to zoom <span>·</span> Drag an
          object to explore
        </div>
      </div>
    </section>
  );
}
function annotationSpeech(
  a: SimulationAnnotation,
  scene: ScientificScene,
  snapshot: SimulationSnapshot,
) {
  const measurement = scene.measurements.find((m) => m.id === a.measurementId);
  return `${a.title}. ${annotationText(a, scene, snapshot)}${measurement ? " " + measurement.label + ": " + formatMeasurement(snapshot.measurements[measurement.id], measurement.unit) + "." : ""}`;
}

interface StageProps {
  scene: ScientificScene;
  runtime: SimulationRuntime;
  viewRequest: { view: WorkshopView; revision: number };
  annotations: boolean;
  reservedRight: number;
  labels: Map<string, HTMLButtonElement>;
  labelHeights: Map<string, number>;
  arrows: Map<string, SVGPathElement>;
  values: Map<string, HTMLSpanElement>;
  captureFrameRef: React.MutableRefObject<(() => string | null) | null>;
  onUserInteract?: (summary: string) => void;
  onFrame: (snapshot: SimulationSnapshot, now: number) => void;
  onReady: () => void;
}
function WorkshopStage({
  scene,
  runtime,
  viewRequest,
  annotations,
  reservedRight,
  labels,
  labelHeights,
  arrows,
  values,
  captureFrameRef,
  onUserInteract,
  onFrame,
  onReady,
}: StageProps) {
  const { camera, gl, scene: threeScene, size } = useThree();
  const liveCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const interactRef = useRef(onUserInteract);
  interactRef.current = onUserInteract;
  useEffect(() => {
    captureFrameRef.current = () => {
      const dom = gl.domElement;
      if (!dom || dom.width < 4 || dom.height < 4) return null;
      gl.render(threeScene, camera);
      const scale = Math.min(1, 640 / dom.width, 360 / dom.height);
      const dw = Math.max(2, Math.round(dom.width * scale));
      const dh = Math.max(2, Math.round(dom.height * scale));
      if (!liveCanvasRef.current) {
        liveCanvasRef.current = document.createElement("canvas");
      }
      if (liveCanvasRef.current.width !== dw || liveCanvasRef.current.height !== dh) {
        liveCanvasRef.current.width = dw;
        liveCanvasRef.current.height = dh;
      }
      const ctx = liveCanvasRef.current.getContext("2d");
      if (!ctx) return null;
      ctx.drawImage(dom, 0, 0, dw, dh);
      const url = liveCanvasRef.current.toDataURL("image/jpeg", 0.68);
      const idx = url.indexOf(",");
      return idx >= 0 ? url.slice(idx + 1) : null;
    };
    return () => {
      captureFrameRef.current = null;
    };
  }, [gl, threeScene, camera, captureFrameRef]);
  const controls = useRef<ComponentRef<typeof OrbitControls> | null>(null);
  const model = useMemo(() => createModelGraph(scene), [runtime]);
  const bounds = useMemo(() => modelBounds(scene, true), [scene]);
  const previousBounds = useRef(bounds);
  const fit = useRef<{
    position: THREE.Vector3;
    target: THREE.Vector3;
    zoom: number;
  } | null>(null);
  const latest = useRef({ scene, annotations, reservedRight, onFrame });
  latest.current = { scene, annotations, reservedRight, onFrame };
  const drag = useRef<{
    id: string;
    pointer: number;
    kind: string;
    plane: THREE.Plane;
    offset: THREE.Vector3;
  } | null>(null);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const allPointers = useRef(new Map<number, { x: number; y: number; type: string }>());
  const multi = useRef<{ distance: number; x: number; y: number } | null>(null);
  const reduced = useRef(
    window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  const cameraInitialized = useRef(false);
  const lastSize = useRef(size);
  const sizeRef = useRef(size);
  sizeRef.current = size;
  const lastSavedCamera = useRef<{
    px: number;
    py: number;
    pz: number;
    tx: number;
    ty: number;
    tz: number;
    zoom: number;
    w: number;
    h: number;
  } | null>(null);
  const requestView = (view: WorkshopView, immediate = false) => {
    const b = modelBounds(latest.current.scene, true),
      target = new THREE.Vector3(...b.center);
    const direction = new THREE.Vector3(...VIEW_DIRECTIONS[view]).normalize();
    const position = target
      .clone()
      .addScaledVector(direction, cameraDistance(b));
    const zoom = fitZoom(b, size.width, size.height);
    if (immediate) {
      camera.position.copy(position);
      if (camera instanceof THREE.OrthographicCamera) camera.zoom = zoom;
      controls.current?.target.copy(target);
      camera.lookAt(target);
      camera.updateProjectionMatrix();
      controls.current?.update();
    } else fit.current = { position, target, zoom };
  };
  useEffect(() => {
    const saved = cameras.get(scene.id);
    if (saved) {
      // The source can grow while the modal is closed. Compare against the geometry that
      // the retained camera actually framed, rather than initializing both bounds as new.
      if (saved.bounds) previousBounds.current = saved.bounds;
      camera.position.fromArray(saved.position);
      controls.current?.target.fromArray(saved.target);
      if (camera instanceof THREE.OrthographicCamera)
        camera.zoom = restoreZoom(saved, size.width, size.height);
      camera.lookAt(new THREE.Vector3(...saved.target));
      camera.updateProjectionMatrix();
      controls.current?.update();
    } else requestView("reset", true);
    cameraInitialized.current = true;
    return () => {
      if (controls.current)
        cameras.set(scene.id, {
          position: camera.position.toArray(),
          target: controls.current.target.toArray(),
          zoom: "zoom" in camera ? Number(camera.zoom) : 1,
          width: lastSize.current.width,
          height: lastSize.current.height,
          bounds: previousBounds.current,
        });
    };
  }, [runtime]);
  useEffect(() => {
    camera.near = Math.max(0.001, bounds.radius * 0.001);
    camera.far = Math.max(200, bounds.radius * 30);
    camera.updateProjectionMatrix();
    reconcileModelGraph(model, scene);
    if (
      cameraInitialized.current &&
      shouldReframe(previousBounds.current, bounds, camera)
    ) {
      const target = new THREE.Vector3(...bounds.center),
        direction = camera.position
          .clone()
          .sub(controls.current?.target || target)
          .normalize();
      fit.current = {
        target,
        position: target
          .clone()
          .addScaledVector(direction, cameraDistance(bounds)),
        zoom: Math.min(
          "zoom" in camera ? Number(camera.zoom) : 100,
          fitZoom(bounds, size.width, size.height),
        ),
      };
    }
    previousBounds.current = bounds;
  }, [scene, model, bounds, camera, size]);
  useEffect(() => {
    if (viewRequest.revision) requestView(viewRequest.view);
  }, [viewRequest]);
  useEffect(() => {
    if (
      lastSize.current.width !== size.width ||
      lastSize.current.height !== size.height
    ) {
      const ratio = resizeZoom(
        1,
        bounds,
        lastSize.current.width,
        lastSize.current.height,
        size.width,
        size.height,
      );
      if (camera instanceof THREE.OrthographicCamera) {
        camera.zoom *= ratio;
        if (fit.current) fit.current.zoom *= ratio;
        camera.updateProjectionMatrix();
      }
      lastSize.current = size;
    }
  }, [size, camera, bounds]);
  useEffect(() => () => disposeModelGraph(model), [model]);
  useEffect(() => {
    const dom = gl.domElement,
      ray = new THREE.Raycaster(),
      ndc = new THREE.Vector2(),
      hit = new THREE.Vector3();
    const rayAt = (x: number, y: number) => {
      const r = dom.getBoundingClientRect();
      ndc.set(
        ((x - r.left) / r.width) * 2 - 1,
        -((y - r.top) / r.height) * 2 + 1,
      );
      ray.setFromCamera(ndc, camera);
    };
    const finish = () => {
      if (drag.current) {
        const held = drag.current;
        drag.current = null;
        runtime.releaseObject(held.id);
        interactRef.current?.(`Student dragged and released 3D object "${held.id}".`);
        try {
          dom.releasePointerCapture(held.pointer);
        } catch {}
      }
      for (const pid of pointers.current.keys()) {
        try {
          dom.releasePointerCapture(pid);
        } catch {}
      }
      pointers.current.clear();
      allPointers.current.clear();
      multi.current = null;
      if (controls.current) controls.current.enabled = true;
      dom.style.cursor = "grab";
    };
    const down = (e: PointerEvent) => {
      if (e.button !== 0) return;
      if (drag.current) {
        if (drag.current.kind === "pen" && e.pointerType === "touch") {
          e.stopImmediatePropagation();
          e.preventDefault();
          return;
        }
        allPointers.current.set(e.pointerId, {
          x: e.clientX,
          y: e.clientY,
          type: e.pointerType,
        });
        pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (pointers.current.size >= 2) {
          // Transition cleanly from object drag into two-finger pinch/pan; never resume stale object drag.
          runtime.releaseObject(drag.current.id);
          drag.current = null;
          const p = [...pointers.current.values()];
          multi.current = {
            distance: Math.max(1, Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y)),
            x: (p[0].x + p[1].x) / 2,
            y: (p[0].y + p[1].y) / 2,
          };
        }
        e.stopImmediatePropagation();
        e.preventDefault();
        try {
          dom.setPointerCapture(e.pointerId);
        } catch {}
        return;
      }
      if (multi.current) {
        allPointers.current.set(e.pointerId, {
          x: e.clientX,
          y: e.clientY,
          type: e.pointerType,
        });
        pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
        const p = [...pointers.current.values()];
        if (p.length >= 2) {
          multi.current = {
            distance: Math.max(1, Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y)),
            x: (p[0].x + p[1].x) / 2,
            y: (p[0].y + p[1].y) / 2,
          };
        }
        e.stopImmediatePropagation();
        e.preventDefault();
        try {
          dom.setPointerCapture(e.pointerId);
        } catch {}
        return;
      }
      allPointers.current.set(e.pointerId, {
        x: e.clientX,
        y: e.clientY,
        type: e.pointerType,
      });
      // If a first finger is already orbiting on the background, let OrbitControls handle
      // the two-finger pinch/pan instead of hijacking the second finger into an object drag.
      if (allPointers.current.size > 1) return;
      rayAt(e.clientX, e.clientY);
      const found = ray
        .intersectObjects([...model.objects.values()], true)
        .find((result) => {
          const id = result.object.userData.objectId;
          return latest.current.scene.objects.some(
            (o) => o.id === id && o.kind !== "anchor",
          );
        });
      if (!found) return;
      const id = found.object.userData.objectId,
        object = latest.current.scene.objects.find((o) => o.id === id)!,
        position = runtime.snapshot().positions[id] || object.position;
      // Fall back to a camera-facing plane if viewing nearly edge-on to Z so side-view drags stay finite.
      const normal =
        Math.abs(ray.ray.direction.z) < 0.08
          ? camera.getWorldDirection(new THREE.Vector3()).negate()
          : new THREE.Vector3(0, 0, 1);
      const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(
        normal,
        new THREE.Vector3(...position),
      );
      if (!ray.ray.intersectPlane(plane, hit)) return;
      const offset =
        object.kind === "gear"
          ? new THREE.Vector3()
          : new THREE.Vector3(...position).sub(hit);
      drag.current = {
        id,
        pointer: e.pointerId,
        kind: e.pointerType,
        plane,
        offset,
      };
      pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      fit.current = null;
      if (controls.current) controls.current.enabled = false;
      runtime.dragObject(id, hit.clone().add(offset).toArray());
      dom.style.cursor = "grabbing";
      e.stopImmediatePropagation();
      e.preventDefault();
      try {
        dom.setPointerCapture(e.pointerId);
      } catch {}
    };
    const move = (e: PointerEvent) => {
      if (allPointers.current.has(e.pointerId)) {
        const entry = allPointers.current.get(e.pointerId)!;
        entry.x = e.clientX;
        entry.y = e.clientY;
      }
      if ((!drag.current && !multi.current) || !pointers.current.has(e.pointerId))
        return;
      e.stopImmediatePropagation();
      e.preventDefault();
      pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (multi.current) {
        if (pointers.current.size < 2) return;
        const p = [...pointers.current.values()],
          distance = Math.max(1, Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y)),
          x = (p[0].x + p[1].x) / 2,
          y = (p[0].y + p[1].y) / 2,
          old = multi.current;
        if (camera instanceof THREE.OrthographicCamera) {
          const z = fitZoom(
            modelBounds(latest.current.scene, true),
            sizeRef.current.width,
            sizeRef.current.height,
          );
          camera.zoom = THREE.MathUtils.clamp(
            (camera.zoom * distance) / Math.max(old.distance, 1),
            z * 0.28,
            z * 6,
          );
          const right = new THREE.Vector3().setFromMatrixColumn(
              camera.matrixWorld,
              0,
            ),
            up = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 1),
            pan = right
              .multiplyScalar(-(x - old.x) / camera.zoom)
              .add(up.multiplyScalar((y - old.y) / camera.zoom));
          camera.position.add(pan);
          controls.current?.target.add(pan);
          camera.updateProjectionMatrix();
          controls.current?.update();
        }
        multi.current = { distance, x, y };
        return;
      }
      if (!drag.current) return;
      rayAt(e.clientX, e.clientY);
      if (ray.ray.intersectPlane(drag.current.plane, hit)) {
        const point = hit.clone().add(drag.current.offset);
        runtime.dragObject(drag.current.id, point.toArray());
      }
    };
    const up = (e: PointerEvent) => {
      allPointers.current.delete(e.pointerId);
      if ((!drag.current && !multi.current) || !pointers.current.has(e.pointerId))
        return;
      e.stopImmediatePropagation();
      try {
        dom.releasePointerCapture(e.pointerId);
      } catch {}
      pointers.current.delete(e.pointerId);
      if (multi.current) {
        if (pointers.current.size === 0) finish();
        return;
      }
      if (!pointers.current.size || e.pointerId === drag.current?.pointer)
        finish();
    };
    const onGesture = (e: Event) => e.preventDefault();
    const visibility = () => {
      if (document.hidden) finish();
    };
    dom.addEventListener("pointerdown", down, true);
    dom.addEventListener("pointermove", move, true);
    dom.addEventListener("pointerup", up, true);
    dom.addEventListener("pointercancel", up, true);
    dom.addEventListener("lostpointercapture", up, true);
    dom.addEventListener("gesturestart", onGesture, { passive: false });
    dom.addEventListener("gesturechange", onGesture, { passive: false });
    window.addEventListener("blur", finish);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      finish();
      dom.removeEventListener("pointerdown", down, true);
      dom.removeEventListener("pointermove", move, true);
      dom.removeEventListener("pointerup", up, true);
      dom.removeEventListener("pointercancel", up, true);
      dom.removeEventListener("lostpointercapture", up, true);
      dom.removeEventListener("gesturestart", onGesture);
      dom.removeEventListener("gesturechange", onGesture);
      window.removeEventListener("blur", finish);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [camera, gl, model, runtime]);
  const stageReady = useRef(false);
  const projected = useMemo(() => new THREE.Vector3(), []);
  const annotationLayout = useRef<{
    scene: ScientificScene;
    width: number;
    height: number;
    rightInset: number;
    measuredHeights: string;
    camera: number[];
    placements: Map<string, LabelRect>;
  } | null>(null);
  const authoredTarget = (a: SimulationAnnotation): Vector3 | undefined => {
    if (!a.targetId) return a.position;
    const source = latest.current.scene;
    const object = source.objects.find((o) => o.id === a.targetId);
    if (object) return object.position;
    const connection = source.connections.find((c) => c.id === a.targetId);
    if (!connection) return a.position;
    const from = source.objects.find((o) => o.id === connection.from)?.position;
    const to = source.objects.find((o) => o.id === connection.to)?.position;
    return from && to ? [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2, (from[2] + to[2]) / 2] : a.position;
  };
  useFrame((_, delta) => {
    runtime.step(Math.min(delta, 0.05));
    const snapshot = runtime.snapshot(),
      now = performance.now();
    applyModelSnapshot(model, snapshot, Math.min(delta, 0.05));
    if (!stageReady.current) { stageReady.current = true; onReady(); }
    if (fit.current && controls.current && !drag.current) {
      const goal = fit.current,
        alpha = reduced.current ? 1 : 1 - Math.exp(-Math.min(delta, 0.05) * 9);
      camera.position.lerp(goal.position, alpha);
      controls.current.target.lerp(goal.target, alpha);
      if (camera instanceof THREE.OrthographicCamera) {
        camera.zoom = THREE.MathUtils.lerp(camera.zoom, goal.zoom, alpha);
        camera.updateProjectionMatrix();
      }
      controls.current.update();
      if (
        camera.position.distanceToSquared(goal.position) < 0.00001 &&
        controls.current.target.distanceToSquared(goal.target) < 0.00001
      )
        fit.current = null;
    }
    latest.current.onFrame(snapshot, now);
    if (controls.current) {
      const p = camera.position;
      const t = controls.current.target;
      const z = "zoom" in camera ? Number(camera.zoom) : 100;
      const prev = lastSavedCamera.current;
      if (
        !prev ||
        Math.abs(prev.px - p.x) > 1e-5 ||
        Math.abs(prev.py - p.y) > 1e-5 ||
        Math.abs(prev.pz - p.z) > 1e-5 ||
        Math.abs(prev.tx - t.x) > 1e-5 ||
        Math.abs(prev.ty - t.y) > 1e-5 ||
        Math.abs(prev.tz - t.z) > 1e-5 ||
        Math.abs(prev.zoom - z) > 1e-5 ||
        prev.w !== size.width ||
        prev.h !== size.height
      ) {
        lastSavedCamera.current = {
          px: p.x,
          py: p.y,
          pz: p.z,
          tx: t.x,
          ty: t.y,
          tz: t.z,
          zoom: z,
          w: size.width,
          h: size.height,
        };
        cameras.set(scene.id, {
          position: [p.x, p.y, p.z],
          target: [t.x, t.y, t.z],
          zoom: z,
          width: size.width,
          height: size.height,
          bounds,
        });
      }
    }
    if (latest.current.annotations) {
      const source = latest.current.scene;
      const measuredHeights = source.annotations.map((a) => `${a.id}:${labelHeights.get(a.id) || 0}`).join("|");
      const previous = annotationLayout.current;
      const needsLayout = !previous || previous.scene !== source || previous.width !== size.width || previous.height !== size.height || previous.rightInset !== latest.current.reservedRight || previous.measuredHeights !== measuredHeights || camera.matrixWorld.elements.some((v, i) => Math.abs(v - previous.camera[i]) > 1e-5) || camera.projectionMatrix.elements.some((v, i) => Math.abs(v - previous.camera[i + 16]) > 1e-5);
      if (needsLayout) {
        const items: ProjectedAnnotation[] = [];
        for (const a of source.annotations) {
          // Text placement follows the authored experiment, never the instantaneous bob/rod pose.
          const target = authoredTarget(a);
          if (!target) continue;
          projected.fromArray(target).project(camera);
          if (projected.z < -1 || projected.z > 1) continue;
          const targetX = ((projected.x + 1) * size.width) / 2;
          const targetY = ((1 - projected.y) * size.height) / 2;
          projected.set(target[0] + a.offset[0], target[1] + a.offset[1], target[2] + a.offset[2]).project(camera);
          items.push({ id: a.id, targetX, targetY, x: ((projected.x + 1) * size.width) / 2, y: ((1 - projected.y) * size.height) / 2, priority: a.priority, height: labelHeights.get(a.id) });
        }
        // Reserve the whole motion envelope. Avoiding only the current pose made labels
        // jump between sides and allowed the moving object to pass through the prose.
        const envelope = modelBounds(source, true);
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (const x of [envelope.min[0], envelope.max[0]])
          for (const y of [envelope.min[1], envelope.max[1]])
            for (const z of [envelope.min[2], envelope.max[2]]) {
              projected.set(x, y, z).project(camera);
              const screenX = ((projected.x + 1) * size.width) / 2;
              const screenY = ((1 - projected.y) * size.height) / 2;
              minX = Math.min(minX, screenX); maxX = Math.max(maxX, screenX);
              minY = Math.min(minY, screenY); maxY = Math.max(maxY, screenY);
            }
        annotationLayout.current = {
          scene: source, width: size.width, height: size.height,
          rightInset: latest.current.reservedRight, measuredHeights,
          camera: [...camera.matrixWorld.elements, ...camera.projectionMatrix.elements],
          placements: layoutAnnotations(items, size.width, size.height, { x: minX - 18, y: minY - 18, w: maxX - minX + 36, h: maxY - minY + 36 }, latest.current.reservedRight),
        };
      }
      const placements = annotationLayout.current!.placements;
      const targets = new Map<string, { x: number; y: number }>();
      for (const a of source.annotations) {
        let target: Vector3 | undefined = a.position;
        if (a.targetId) {
          target = snapshot.positions[a.targetId];
          if (!target) {
            const connection = source.connections.find((c) => c.id === a.targetId);
            if (connection) {
              const from = snapshot.positions[connection.from], to = snapshot.positions[connection.to];
              if (from && to) target = [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2, (from[2] + to[2]) / 2];
            }
          }
        }
        if (target) {
          projected.fromArray(target).project(camera);
          if (projected.z >= -1 && projected.z <= 1) targets.set(a.id, { x: ((projected.x + 1) * size.width) / 2, y: ((1 - projected.y) * size.height) / 2 });
        }
        const prose = labels.get(a.id)?.querySelector('[data-annotation-text]');
        const text = annotationText(a, source, snapshot);
        if (prose && prose.textContent !== text) prose.textContent = text;
        if (a.measurementId) {
          const measurement = source.measurements.find((m) => m.id === a.measurementId);
          const node = values.get(a.id);
          if (node) node.textContent = formatMeasurement(snapshot.measurements[a.measurementId], measurement?.unit);
        }
      }
      for (const a of latest.current.scene.annotations) {
        const node = labels.get(a.id),
          arrow = arrows.get(a.id),
          rect = placements.get(a.id),
          target = targets.get(a.id);
        if (!node || !arrow) continue;
        const visible = Boolean(rect && target);
        node.style.opacity = visible ? "1" : "0";
        node.style.pointerEvents = visible ? "auto" : "none";
        arrow.style.opacity = visible ? ".58" : "0";
        if (rect && target) {
          node.style.transform = `translate(${rect.x}px,${rect.y}px)`;
          node.style.width = rect.w + "px";
          arrow.setAttribute(
            "d",
            annotationCurve(
              rect,
              target.x,
              target.y,
              0,
            ),
          );
        }
      }
    }
  });
  const zoom = fitZoom(bounds, size.width, size.height),
    distance = cameraDistance(bounds);
  return (
    <>
      <color attach="background" args={["#101010"]} />
      <ambientLight intensity={0.5} />
      <hemisphereLight args={["#dde2eb", "#151517", 1.2]} />
      <directionalLight
        position={[bounds.center[0] - 3, bounds.max[1] + 5, 5]}
        intensity={5.2}
        color="#ffffff"
        castShadow
        shadow-mapSize={[1024, 1024]}
        shadow-camera-left={-bounds.radius * 2}
        shadow-camera-right={bounds.radius * 2}
        shadow-camera-top={bounds.radius * 2}
        shadow-camera-bottom={-bounds.radius * 2}
        shadow-bias={-0.0002}
      />
      <directionalLight
        position={[bounds.center[0] + 4, bounds.center[1] + 1, 3]}
        intensity={2.2}
        color="#d5dce6"
      />
      <directionalLight
        position={[bounds.center[0] + 1, bounds.max[1] + 2, -4]}
        intensity={6}
        color="#f5f7ff"
      />
      <WorkshopGrid
        center={bounds.center}
        radius={bounds.radius}
        bottom={bounds.min[1]}
      />
      <primitive object={model.root} />
      <OrbitControls
        ref={controls}
        makeDefault
        enableDamping
        dampingFactor={0.14}
        rotateSpeed={0.65}
        zoomSpeed={0.65}
        panSpeed={0.7}
        enablePan
        minPolarAngle={Math.PI * 0.16}
        maxPolarAngle={Math.PI * 0.84}
        minZoom={zoom * 0.28}
        maxZoom={zoom * 6}
        minDistance={distance * 0.3}
        maxDistance={distance * 5}
        mouseButtons={{
          LEFT: THREE.MOUSE.ROTATE,
          MIDDLE: THREE.MOUSE.DOLLY,
          RIGHT: THREE.MOUSE.PAN,
        }}
        touches={{ ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN }}
        onStart={() => {
          fit.current = null;
        }}
        onEnd={() => {
          if (controls.current) settleCameraControls(controls.current);
        }}
      />
    </>
  );
}
function WorkshopGrid({
  center,
  radius,
  bottom,
}: {
  center: Vector3;
  radius: number;
  bottom: number;
}) {
  const floor = bottom - Math.max(0.3, radius * 0.18),
    extent = Math.max(8, radius * 9),
    tile = Math.max(0.16, radius / 8),
    wallZ = center[2] - Math.max(1.8, radius * 1.6);
  const geometry = useMemo(() => {
    const positions: number[] = [];
    for (
      let n = -Math.ceil(extent / tile);
      n <= Math.ceil(extent / tile);
      n++
    ) {
      const v = n * tile;
      positions.push(v, 0, -extent, v, 0, extent, -extent, 0, v, extent, 0, v);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    return g;
  }, [extent, tile]);
  useEffect(() => () => geometry.dispose(), [geometry]);
  return (
    <group name="visual-workshop-no-collisions">
      <group position={[center[0], floor, center[2]]}>
        <mesh rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
          <planeGeometry args={[extent * 2, extent * 2]} />
          <meshBasicMaterial color="#111111" toneMapped={false} />
        </mesh>
        <lineSegments geometry={geometry} position={[0, 0.002, 0]}>
          <lineBasicMaterial
            color="#e2e5eb"
            transparent
            opacity={0.085}
            depthWrite={false}
          />
        </lineSegments>
      </group>
      <group
        position={[center[0], center[1], wallZ]}
        rotation={[Math.PI / 2, 0, 0]}
      >
        <mesh rotation={[-Math.PI / 2, 0, 0]}>
          <planeGeometry args={[extent * 2, extent * 2]} />
          <meshBasicMaterial color="#101010" toneMapped={false} />
        </mesh>
        <lineSegments geometry={geometry} position={[0, 0.003, 0]}>
          <lineBasicMaterial
            color="#f0f0f2"
            transparent
            opacity={0.038}
            depthWrite={false}
          />
        </lineSegments>
      </group>
    </group>
  );
}
