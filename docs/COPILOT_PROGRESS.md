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

## Step 0 — Shared Copilot Contracts (In Progress)
- Added `app/src/copilot/types.ts`, `app/src/copilot/events.ts`, `app/src/copilot/provider.ts`.
- Wired `src/copilot/*.test.ts` into `app/package.json`.
- Next: Launch Wave 1 parallel lanes (Lane M: Manifest + Ref Sheet, Lane C: Deterministic Commands, Lane U: Judge UI + PWA + Soak Plan) while executing core Priorities 1, 2, 8 & Phase 1 on `feature/pearce-copilot`.
