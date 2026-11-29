import { useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  Bookmark,
  Box,
  Camera,
  Check,
  CircleHelp,
  Ellipsis,
  Expand,
  ExternalLink,
  Hand,
  Layers,
  LockKeyhole,
  Moon,
  Orbit,
  RotateCcw,
  Scissors,
  Sun,
  Upload,
  Volume2,
} from "lucide-react";
import type { Appearance } from "./appearance";
import type { InteractionMode, RenderMode } from "./types";
import { MODEL_CATALOG } from "./load";

interface Props {
  title: string;
  partCount: number;
  verifiedCount?: number;
  offline: boolean;
  tracking: "off" | "loading" | "live" | "error";
  hands: number;
  appearance: Appearance;
  setAppearance: (value: Appearance) => void;
  renderMode: RenderMode;
  setRenderMode: (value: RenderMode) => void;
  interactionMode: InteractionMode;
  setInteractionMode: (value: InteractionMode) => void;
  shareView: boolean;
  onShareView: () => void;
  sfx: boolean;
  onSfx: () => void;
  partsOpen: boolean;
  onParts: () => void;
  onHands: () => void;
  onReset: () => void;
  onClose: () => void;
  onImport: () => void;
  onSave?: () => void;
  saved: boolean;
  onExplode: () => void;
  onRebuild: () => void;
  rebuildActive: boolean;
  onConvert: () => void;
  modelId: string;
  onModel: (id: string) => void;
  onHelp: () => void;
}
const STYLES: [RenderMode, string][] = [
  ["paper", "Paper"],
  ["machined", "Machined"],
  ["graphite", "Graphite"],
  ["blueprint", "Blueprint"],
  ["xray", "X-Ray"],
];
export function WorkspaceChrome(p: Props) {
  const [menu, setMenu] = useState<"more" | "style" | null>(null);
  const popover = useRef<HTMLDivElement>(null);
  const [online, setOnline] = useState(navigator.onLine);
  useEffect(() => {
    const sync = () => setOnline(navigator.onLine);
    window.addEventListener("online", sync);
    window.addEventListener("offline", sync);
    return () => {
      window.removeEventListener("online", sync);
      window.removeEventListener("offline", sync);
    };
  }, []);
  useEffect(() => {
    if (!menu) return;
    const outside = (e: PointerEvent) => {
      if (
        !popover.current?.contains(e.target as Node) &&
        !(e.target as Element).closest("[data-workspace-menu]")
      )
        setMenu(null);
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setMenu(null);
      }
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape, true);
    };
  }, [menu]);
  return (
    <>
      <header className="markr-header">
        <div className="markr-heading">
          <button
            className="markr-pill markr-back"
            onClick={p.onClose}
            aria-label="Close viewer"
          >
            <ArrowLeft size={17} />
            <span>Back to notebook</span>
          </button>
          <div className="markr-model-heading">
            <small>NOTEBOOK / SAVED ATTACHMENT</small>
            <strong>{p.title}</strong>
            <span>
              {p.partCount} parts
              {p.verifiedCount !== undefined
                ? ` · ${p.verifiedCount} mappings verified`
                : ""}
            </span>
          </div>
        </div>
        <div className="markr-header-actions">
          <span className="markr-pill markr-connectivity" role="status">
            <i data-online={!p.offline && online} />
            {p.offline || !online ? "Off the grid" : "Online"}
          </span>
          <button
            className="markr-pill"
            onClick={p.onHands}
            aria-pressed={p.tracking === "live"}
          >
            <Hand size={17} />
            <span>
              {p.tracking === "live"
                ? `Hands · ${p.hands} tracked`
                : p.tracking === "loading"
                  ? "Starting…"
                  : "Enable hands"}
            </span>
          </button>
          <button className="markr-pill markr-ink" onClick={p.onReset}>
            <RotateCcw size={17} />
            <span>Reset</span>
          </button>
        </div>
      </header>
      <nav className="markr-rail" aria-label="CAD tools">
        <div className="markr-brand" aria-label="markr">
          <span />
          <span />
          <span />
          <i />
        </div>
        <button data-lesson-control="cad-parts" onClick={p.onParts} aria-pressed={p.partsOpen}>
          <Layers size={21} />
          <span>Parts</span>
        </button>
        <button
          data-workspace-menu
          onClick={() => setMenu(menu === "style" ? null : "style")}
          aria-expanded={menu === "style"}
          aria-label="Display style"
        >
          <Box size={21} />
          <span>{STYLES.find(([id]) => id === p.renderMode)?.[1]}</span>
        </button>
        <button
          data-pearce-mode="section"
          onClick={() =>
            p.setInteractionMode(
              p.interactionMode === "SECTION" ? "VIEW" : "SECTION",
            )
          }
          aria-pressed={p.interactionMode === "SECTION"}
        >
          <Scissors size={21} />
          <span>Section</span>
        </button>
        <button
          data-pearce-mode="explode"
          onClick={p.onExplode}
          aria-pressed={p.interactionMode === "EXPLODE"}
        >
          <Expand size={21} />
          <span>Explode</span>
        </button>
        <button
          onClick={p.onRebuild}
          aria-pressed={p.rebuildActive}
          disabled={p.partCount < 2}
        >
          <RotateCcw size={21} />
          <span>Rebuild</span>
        </button>
        {p.onSave && (
          <button onClick={p.onSave}>
            <Bookmark size={21} />
            <span>{p.saved ? "Saved" : "Save view"}</span>
          </button>
        )}
        <button onClick={p.onImport}>
          <Upload size={21} />
          <span>Import</span>
        </button>
        <button
          data-workspace-menu
          onClick={() => setMenu(menu === "more" ? null : "more")}
          aria-expanded={menu === "more"}
        >
          <Ellipsis size={21} />
          <span>More</span>
        </button>
      </nav>
      {menu && (
        <div
          ref={popover}
          className="markr-tools-popover"
          role="region"
          aria-label={menu === "more" ? "More tools" : "Display style"}
        >
          <div className="markr-section-label">
            {menu === "style" ? "DISPLAY STYLE" : "WORKSPACE"}
          </div>
          {menu === "style" ? (
            STYLES.map(([id, label]) => (
              <button
                key={id}
                className="markr-menu-row"
                aria-pressed={p.renderMode === id}
                onClick={() => p.setRenderMode(id)}
              >
                <span>{label}</span>
                {p.renderMode === id && <Check size={17} />}
              </button>
            ))
          ) : (
            <>
              <label className="markr-field">
                Appearance
                <select
                  aria-label="Appearance"
                  value={p.appearance}
                  onChange={(e) =>
                    p.setAppearance(e.target.value as Appearance)
                  }
                >
                  <option value="system">System</option>
                  <option value="light">Light</option>
                  <option value="dark">Dark</option>
                </select>
                <span className="markr-appearance-icons">
                  <Sun size={15} />
                  <Moon size={15} />
                </span>
              </label>
              <label className="markr-field">
                Library model
                <select
                  aria-label="Choose bundled CAD assembly"
                  value={p.modelId}
                  onChange={(e) => p.onModel(e.target.value)}
                >
                  <option value="" disabled>
                    Current assembly
                  </option>
                  {MODEL_CATALOG.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                </select>
              </label>
              <button
                className="markr-menu-row"
                role="switch"
                aria-checked={p.shareView}
                onClick={p.onShareView}
              >
                <span>
                  <Camera size={17} />
                  Share view with AI
                </span>
                <i className="markr-switch" data-on={p.shareView} />
              </button>
              <p className="markr-privacy">
                <LockKeyhole size={14} />
                {p.shareView
                  ? "Low-resolution viewport images may be shared during live voice."
                  : "AI gets part data and scene state. View sharing is off."}
              </p>
              <button
                className="markr-menu-row"
                role="switch"
                aria-checked={p.sfx}
                onClick={p.onSfx}
              >
                <span>
                  <Volume2 size={17} />
                  Tactile sound
                </span>
                <i className="markr-switch" data-on={p.sfx} />
              </button>
              <button
                className="markr-menu-row"
                onClick={() => {
                  p.setInteractionMode("VIEW");
                  setMenu(null);
                }}
              >
                <span>
                  <Orbit size={17} />
                  Orbit / view
                </span>
              </button>
              <button
                className="markr-menu-row"
                onClick={() => {
                  p.onConvert();
                  setMenu(null);
                }}
              >
                <span>
                  <Box size={17} />
                  2D → 3D conversion
                </span>
              </button>
              <a className="markr-menu-row" href="https://pearce.cydev.cfd" target="_blank" rel="noopener noreferrer"><span><ExternalLink size={17} />Open Pearce</span></a>
              <button
                className="markr-menu-row"
                onClick={() => {
                  p.onHelp();
                  setMenu(null);
                }}
              >
                <span>
                  <CircleHelp size={17} />
                  Gesture guide
                </span>
              </button>
            </>
          )}
        </div>
      )}
    </>
  );
}
