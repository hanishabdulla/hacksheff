# Pearce Copilot — Architecture & Overlay Integration Hooks

This module provides deterministic CAD scene control, part manifest resolution, guided tours, offline fallback controls, and read-only overlay hooks for Pearce Mode (`PearcePanel.tsx`).

## Privacy Guarantee (Default-OFF View Sharing)

In Pearce/CAD mode, `shareView` defaults to `false`:
- `captureLiveFrameJpeg` / viewport frame streaming is disabled by default.
- Gemini Live receives ONLY the text manifest summary (`buildManifestPromptSummary(manifest)`) and structured live state (`getState()`).
- Enabling **"Share view with AI"** explicitly enables opt-in asynchronous low-resolution JPEG capture (`320×180`, `canvas.toBlob`) off the render hot path.

## Hooks for Overlay / Annotation Consumers (e.g. `hud.ts`, `annotation-*.ts`)

PearcePanel mounts an integration bridge on `window.__pearceCopilot` whenever the 3D stage is active:

```ts
interface PearceCopilotBridge {
  /** Zero-allocation per-frame projected 2D normalized screen coordinates `[0..1]` per logical part. */
  getPartScreenAnchors: () => PartScreenAnchor[]
  /** Shared typed event bus (`commandExecuted`, `partHighlighted`, `narration`, `tourStep`). */
  events: CopilotEventBus
  /** Current deterministic assembly state (`CopilotViewState`). */
  getState: () => CopilotViewState
  /** Active `PartManifest` when loaded (e.g. `2cylinder-engine`), or `null`. */
  getManifest: () => PartManifest | null
}
```

### Zero-Allocation Screen Anchors (`getPartScreenAnchors`)

Call `window.__pearceCopilot?.getPartScreenAnchors()` inside an animation/HUD loop:
- Returns a reused array of `PartScreenAnchor` objects updated in-place (`partId`, `x`, `y` normalized `[0..1]`, `visible`, NDC `depth`).
- `partId` matches `PartManifestEntry.id` when a manifest is active (e.g. `"crankshaft"`, `"left-piston"`), or the part's `stableId` otherwise.
- Hidden parts and parts behind the camera plane have `visible: false`.

### Typed Event Bus (`CopilotEventBus`)

Subscribe with `const unsub = window.__pearceCopilot?.events.on(eventName, handler)`:

| Event | Payload | Fired When |
| --- | --- | --- |
| `commandExecuted` | `{ command, args, result }` | Any tool/tour/chip command (`explode`, `isolate`, `show`, `hide`, `highlight`, `focus`, `section`, `reset`, `select`, `count`, `measure`, `getState`) runs |
| `partHighlighted` | `{ partId: string \| null }` | Highlighted part changes via command or selection |
| `narration` | `{ text, partId?, startMs, endMs? }` | Guided tour narration or offline fallback explanation starts or is interrupted |
| `tourStep` | `{ index, step }` | Guided tour advances or rewinds to a `TourStep` |

## Developer Reference Shortcuts (Pearce Stage)

- `1` / `2` / `3` / `4`: Switch interaction mode (`VIEW`, `SECTION`, `INSPECT`, `EXPLODE`)
- `R`: Reset camera, section cut, and explode state
- `E`: Toggle assembly explode
- `P`: Toggle Perf HUD (FPS, p50/p95 frame time, draw calls, triangles, quality tier)
- `L`: Toggle Part Manifest Developer Reference Overlay (`PartManifestDevView`, showing `node_*` mappings and `[UNVERIFIED]` items)
