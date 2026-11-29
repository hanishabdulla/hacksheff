# Pearce Copilot — Progress & Checkpoint Log

## Autonomous Configuration & Decisions Log
- **Branch**: `feature/pearce-copilot` (rebased onto `origin/main` `24d4164`, preserving Hanish's Off-Grid + local recognition + audio cache work; `sachin/tiger-data` untouched at `d094476`).
- **Hero Model**: **2-Cylinder Engine** (`app/public/models/2CylinderEngine.glb`) — `121,496` triangles, `82` nodes (`67` mesh nodes across `29` unique meshes).
- **Joe's Off-Limits Files**: `app/src/pearce/hud.ts`, `app/src/simulation/annotation-layout.ts`, `app/src/simulation/annotation-text.ts`, callout sync block in `app/src/pearce/PearcePanel.tsx`, and `.pearce-tutor-dock`. Hooks exposed cleanly via `src/copilot/events.ts` and `getPartScreenAnchors()`.
- **Tests**: Node built-in `node:test` runner via `npm test` (`tsx --test`); no `vitest` added.
- **Offline Architecture**: Reuses Hanish's `app/src/notebook/offGrid.ts` (`isNetworkBlocked`, `useOffGrid`), `audioCache.ts`, and `voice.ts`.

---

## Phase 0 — Recon & Mac Metal GPU Baseline (Completed)
**Environment**: Chrome on Apple M2 (`ANGLE Metal Renderer: Apple M2`), `1280×800 @ 2x DPR`, MediaPipe `GPU` delegate, `P`-toggle Perf HUD (`app/src/pearce/PerfHud.tsx` + `app/src/pearce/perfMonitor.ts`).

### 2-Cylinder Engine (`2CylinderEngine.glb`) — Baseline vs Post-Rebase
| Scenario | Phase 0 FPS | Rebased FPS | p50 / p95 (ms) | Longest 10s (ms) | Track FPS / Lat | Draw Calls | Triangles |
| --- | ---: | ---: | ---: | ---: | --- | ---: | ---: |
| `idle` | 60.0 | 60.0 | 16.7 / 16.7 | 16.8 | off | 231 | 121,498 |
| `one-hand rotate` | 60.0 | 60.0 | 16.7 / 16.7 | 16.8 | 20.0 fps · 16.2 ms (GPU) | 231 | 121,498 |
| `two-hand scale` | 60.0 | — | 16.7 / 16.7 | 16.8 | 20.0 fps · 15.7 ms (GPU) | 231 | 121,498 |
| `explode` | 60.0 | — | 16.7 / 16.8 | 16.8 | 20.0 fps · 15.2 ms (GPU) | 231 | 121,498 |
| `section` | 60.0 | — | 16.7 / 16.8 | 16.8 | 20.0 fps · 15.6 ms (GPU) | 348 | 242,994 |
| `while TTS audio plays` | 51.0 | 60.0 | 16.7 / 16.8 | 166.7 → 16.8 | 20.0 fps · 15.1 ms (GPU) | 231 | 121,498 |

---

## Step 0 — Shared Copilot Contracts (Completed)
- Added `app/src/copilot/types.ts`, `app/src/copilot/events.ts`, `app/src/copilot/provider.ts`.
- Wired `src/copilot/*.test.ts` into `app/package.json`.

---

## Coordinator Core — Priorities 1, 2, 8 & Phase 1 Engine (Completed)
- **Strict Gesture Gate & Radial Menu (`app/src/pearce/types.ts`, `pose.ts`, `handTracker.ts`, `gestureEngine.ts`, `RadialMenu.tsx`, `gestureEngine.test.ts`)**:
  - Nothing mutates the CAD model unless a pinch is active (`pinch`-gated orbit, scale/pan, section drag, explode pull, and inspect pull); removed two-fist explode, open-palm mode cycling, and auto-reset.
  - Added `palmFacing` heuristic + 0.6s palm-facing dwell -> 5-sector `RadialMenu` (`VIEW`, `SECTION`, `INSPECT`, `EXPLODE`, `RESET`), where pinch selects and anything else cancels cleanly.
  - Tracking loss freezes state immediately; re-anchors on every new grab; attract auto-rotate runs only before first interaction or after 30s idle with no hands (stops instantly when a hand appears).
  - ~30 Hz tracking throttle (`MIN_DETECT_INTERVAL_MS = 32`, `480×360` on iPad / `640×480` on Mac), zero-alloc pose interpolation, `29/29` unit tests in `pearce` test suite.
- **Privacy Fix A & Barge-In Core (`app/src/ai/live3dSession.ts`, `useLive3DVoice.ts`, `PearcePanel.tsx`, `viewer.ts`)**:
  - Disabled camera/viewport frame streaming in Pearce CAD mode by default (`shareView = false`), adding `"Share view with AI"` toggle (default OFF); when enabled, captures low-res async JPEG (`320×180`, `toBlob`) off the hot path without extra `renderer.render()`.
  - Added `bargeIn()` / `onBargeIn` interrupt path and `systemPromptOverride`.
- **Phase 1 Renderer & CAD Improvements (`viewer.ts`, `materials.ts`, `section.ts`, `explode.ts`, `cad.ts`, `load.ts`)**:
  - Switched `ChalkCadMaterials` to `MeshLambertMaterial` + toggleable edges; removed `PMREMGenerator`/`RoomEnvironment` overhead.
  - Added render-on-demand (`dirty` settle), adaptive quality (`full` -> `reduced-dpr` -> `no-edges`), zero-alloc `getActivePartCallout()` and `getPartScreenAnchors()`, 2-finger touch twist/roll, X/Y/Z `SectionController`, selective per-part `AssemblyExploder`, FNV-1a OpenCASCADE tessellation LRU cache, GLTF `node_<idx>` tagging, and `mergeLogicalParts()`.
  - Reordered `MODEL_CATALOG[0]` to `2cylinder-engine` and added keyboard shortcuts (`1`/`2`/`3`/`4`, `R`, `E`, `P`).

### Coordinator Core Verification (`2CylinderEngine.glb`, Apple M2 Metal GPU, before mesh merge)
| Scenario | Render FPS | Frame p50 / p95 (ms) | Work p95 (ms) | Longest 10s (ms) | Track FPS / Lat | Draw Calls | Triangles |
| --- | ---: | ---: | ---: | ---: | --- | ---: | ---: |
| `idle` | 60.0 | 16.7 / 16.7 | 2.1 | 16.8 | off | 231 | 121,498 |
| `one-hand rotate` | 60.0 | 16.7 / 16.7 | 1.3 | 16.8 | 20.0 fps · 16.8 ms (GPU) | 231 | 121,498 |
| `two-hand scale` | 60.0 | 16.7 / 16.7 | 1.4 | 16.8 | 20.0 fps · 17.0 ms (GPU) | 231 | 121,498 |
| `explode` (`EXPLODE` mode) | 60.0 | 16.7 / 16.7 | 1.2 | 16.8 | 20.0 fps · 17.0 ms (GPU) | 231 | 121,498 |
| `section` | 60.0 | 16.7 / 16.7 | 1.4 | 16.8 | 20.0 fps · 18.2 ms (GPU) | 348 | 242,994 |
| `while TTS audio plays` | 60.0 | 16.7 / 16.8 | 0.2 | 16.8 | 20.0 fps · 16.5 ms (GPU) | 231 | 121,498 |

---

## Wave 1 Merges & Phase 3 Copilot Integration (Completed)
- **Merged Wave 1 branches**: `copilot/lane-u-judge-ui` (`da795d5`), `copilot/lane-c-commands` (`8d794f9`), `copilot/lane-m-manifest` (`ad2aec7`), generating `docs/engine-parts.png` (`23` logical parts covering all `67` mesh nodes, `17` marked `UNVERIFIED` pending Sachin's review).
- **Wired Logical Part Merging + Copilot Core (`PearcePanel.tsx`, `gestureEngine.ts`, `RadialMenu.tsx`, `app/src/copilot/README.md`)**:
  - Merged `2CylinderEngine.glb` leaf meshes via `mergeLogicalParts`, reducing draw calls from `231` → **`47`** (`348` → **`72`** in section mode) and active JS work p95 down to `0.2–0.9 ms`.
  - Connected `CopilotCommandExecutor`, `COPILOT_LIVE_TOOLS`, text-only manifest prompt summary (`buildManifestPromptSummary`), `CopilotEventBus`, `CommandCaption` + barge-in, `JudgeOnboarding`, `PartManifestDevView` (`L` key), both-palms-open `1.0s` reset, `.cp-big-reset` Reset button, and `window.__pearceCopilot` hooks (`getPartScreenAnchors`, `events`).

### Phase 3 Verification (`2CylinderEngine.glb` with Logical Part Merging, Apple M2 Metal GPU)
| Scenario | Render FPS | Frame p50 / p95 (ms) | Work p95 (ms) | Longest 10s (ms) | Track FPS / Lat | Draw Calls | Triangles |
| --- | ---: | ---: | ---: | ---: | --- | ---: | ---: |
| `idle` | 60.0 | 16.7 / 16.8 | 0.9 | 33.3 | off | **47** | 121,498 |
| `one-hand rotate` | 60.0 | 16.7 / 16.7 | 0.4 | 16.8 | 20.0 fps · 15.0 ms (GPU) | **47** | 121,498 |
| `two-hand scale` | 60.0 | 16.7 / 16.7 | 0.6 | 16.8 | 21.0 fps · 15.4 ms (GPU) | **47** | 121,498 |
| `explode` (`EXPLODE` mode) | 60.0 | 16.7 / 16.7 | 0.5 | 16.8 | 20.0 fps · 15.1 ms (GPU) | **47** | 121,498 |
| `section` | 60.0 | 16.7 / 16.8 | 0.5 | 16.8 | 20.0 fps · 15.0 ms (GPU) | **72** | 242,994 |
| `while TTS audio plays` | 60.0 | 16.7 / 16.8 | 0.2 | 16.8 | 20.0 fps · 14.9 ms (GPU) | **47** | 121,498 |
