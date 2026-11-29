import { useEffect, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Mic,
  Pause,
  Play,
  Square,
  X,
} from "lucide-react";
import { isNetworkBlocked, useOffGrid } from "../notebook/offGrid";
import { OFFLINE_QUICK_CHIPS } from "./offlineFallback";
import "./copilot-ui.css";

export type OfflineTourStatus =
  "idle" | "playing" | "paused" | "interrupted" | "completed";
export interface OfflineControlsBarProps {
  hasTour?: boolean;
  offGrid?: boolean;
  darkSurface?: boolean;
  tourActive?: boolean;
  tourStatus?: OfflineTourStatus;
  tourStepIndex?: number;
  tourTotalSteps?: number;
  tourStepTitle?: string;
  onStartTour?: () => void;
  onTourBack?: () => void;
  onTourNext?: () => void;
  onTourPauseResume?: () => void;
  onTourStop?: () => void;
  onRunChip: (id: string) => void;
  narration?: string;
  interrupted?: boolean;
  onCarryOn?: () => void;
  onDismissInterrupt?: () => void;
  voiceActive?: boolean;
  onVoice?: () => void;
}
export function OfflineControlsBar(p: OfflineControlsBarProps) {
  const [offGrid] = useOffGrid();
  const [, tick] = useState(0);
  useEffect(() => {
    const sync = () => tick((v) => v + 1);
    window.addEventListener("online", sync);
    window.addEventListener("offline", sync);
    return () => {
      window.removeEventListener("online", sync);
      window.removeEventListener("offline", sync);
    };
  }, []);
  const offline = p.offGrid ?? (offGrid || isNetworkBlocked());
  const index = p.tourStepIndex ?? 0;
  const playing = p.tourStatus === "playing";
  return (
    <div className="markr-dock" data-interrupted={Boolean(p.interrupted)}>
      {(p.tourActive || p.interrupted) && (
        <section
          className={`markr-narration ${p.interrupted ? "is-interrupted" : ""}`}
          aria-live="polite"
          aria-label="Narration"
        >
          <span className="markr-orb" aria-hidden="true" />
          <div>
            {p.interrupted ? (
              <>
                <strong>Paused — Shall I carry on?</strong>
                <p>
                  You’re in control. Explore, then pick up where we left off.
                </p>
              </>
            ) : (
              <>
                <span className="markr-section-label">
                  STEP {index + 1} / {p.tourTotalSteps} · {p.tourStepTitle}
                </span>
                <p>{p.narration}</p>
              </>
            )}
          </div>
          {p.interrupted && (
            <div className="markr-interrupt-actions">
              <button className="markr-primary" onClick={p.onCarryOn}>
                <Play size={16} />
                Carry on
              </button>
              <button
                className="markr-pill"
                onClick={p.onDismissInterrupt}
                aria-label="Dismiss interruption"
              >
                <X size={17} />
              </button>
            </div>
          )}
        </section>
      )}
      {offline && p.hasTour !== false && (
        <div
          className="markr-offline-actions"
          role="toolbar"
          aria-label="Offline CAD quick actions"
        >
          {OFFLINE_QUICK_CHIPS.filter((c) => c.id !== "tour").map((c) => (
            <button
              key={c.id}
              className="markr-pill"
              onClick={() => p.onRunChip(c.id)}
            >
              {c.label}
            </button>
          ))}
        </div>
      )}
      {p.tourActive ? (
        <div
          className="markr-tour-controls"
          role="region"
          aria-label="Guided tour controls"
        >
          <span className="markr-tour-count">
            {String(index + 1).padStart(2, "0")}
            <small> / {String(p.tourTotalSteps).padStart(2, "0")}</small>
          </span>
          <button
            className="markr-pill"
            disabled={index === 0}
            onClick={p.onTourBack}
            aria-label="Previous tour step"
          >
            <ChevronLeft size={18} />
            <span>Back</span>
          </button>
          <button
            className="markr-pill"
            onClick={p.onTourPauseResume}
            aria-label={playing ? "Pause guided tour" : "Carry on guided tour"}
          >
            {playing ? <Pause size={17} /> : <Play size={17} />}
            <span>{playing ? "Pause" : "Carry on"}</span>
          </button>
          <button
            className={p.interrupted ? "markr-pill markr-ink" : "markr-primary"}
            disabled={index >= (p.tourTotalSteps ?? 0) - 1}
            onClick={p.onTourNext}
            aria-label="Next tour step"
          >
            Next
            <ChevronRight size={18} />
          </button>
          <button
            className="markr-pill"
            onClick={p.onTourStop}
            aria-label="Stop guided tour"
          >
            <Square size={16} />
            <span>Stop</span>
          </button>
        </div>
      ) : (
        !p.voiceActive && (
          <div className="markr-start-controls">
            {p.hasTour !== false && (
              <button
                className={p.interrupted ? "markr-pill" : "markr-primary"}
                onClick={p.onStartTour || (() => p.onRunChip("tour"))}
                aria-label="Break it down: start the guided tour"
              >
                Break it down
                <span className="markr-play">
                  <Play size={18} fill="currentColor" />
                </span>
              </button>
            )}
            {p.onVoice && (
              <button
                className="markr-pill markr-talk"
                disabled={offline}
                onClick={p.onVoice}
                title={
                  offline
                    ? "Live conversation needs an internet connection"
                    : "Start live conversation"
                }
              >
                <Mic size={19} />
                Talk to markr<kbd>T</kbd>
              </button>
            )}
          </div>
        )
      )}
    </div>
  );
}
