# markr / Pearce Living Ink redesign

Implemented on `feature/markr-living-ink`, based on the supplied twelve-board dark HTML export and dark-mode handoff. The application still opens real CAD models and runs the existing gesture engine, copilot commands, saved attachments, and local tour.

## Implemented

- Floating notebook-return header, real part and verification counts, connectivity status, hand control, and reset.
- Compact tool rail; display styles, import, save view, section, explode, rebuild, and secondary tools remain connected.
- More → Appearance offers System / Light / Dark, persisted independently under `markr-theme`. System changes are observed live. Explicit material choices survive theme changes.
- One shared light/dark token palette. Dark ink controls remain slate. Offline status never changes appearance.
- Graphite Lambert materials, clipped linework, orange selection, and a mode-specific cool rim light. Graphite participates in saved CAD state and voice render-mode commands.
- Optional hand onboarding with local-camera explanation, completion states, and touch alternatives.
- Manifest-backed part inspector with verified/unverified mappings, purpose, linked parts, focus, isolate, visibility, and reassembly actions.
- Tour narration above the dock, short-lived command captions at top-left, and an interruption state using the same narration surface. Carry on takes primary emphasis during interruption.
- Local tour and quick controls offline; cloud voice has connecting, speaking, muted, error, typed input, end, and retry controls.
- Local reference fonts with original OFL notices; no new UI or theme library.
- Responsive camera framing and controls, including reduced-motion styling.

The original HUD, annotation layout/text modules, protected callout-sync block, and tutor-dock positioning remain unchanged. Existing callouts therefore retain their renderer rather than replacing them with the static labels in the design export. Model artwork in the app is live WebGL, not the reference's screenshots.

## Verification

- `npm run build`: passed. Existing bundle-size and mixed-import warnings remain.
- `npm test`: 222 passed, 0 failed.
- `node scripts/markr-workspace-smoke.mjs`: passed against localhost. Covers system/explicit themes, persistence, material overrides, inspector navigation, guided tour, interruption, offline actions, rebuild, voice error/retry availability, desktop/tablet/phone layout, and notebook return. Screenshots are ignored under `app/artifacts/browser/markr/`.
- Graphite GPU benchmark: Apple M2 Metal, Chrome headless, 1280×800 at 2× DPR. Idle, synthetic rotate, explode and section all measured 60.0 fps. Normal scenarios retained 47 draw calls; section retained 72. This uses actual MediaPipe GPU tracking with synthetic gesture poses, not a human gesture accuracy test.

Run from `app/`:

```sh
npm run dev -- --host localhost --port 5175 --strictPort
BASE_URL=http://localhost:5175 node scripts/markr-workspace-smoke.mjs
npm run build
BENCH_MODELS=2cylinder-engine BENCH_SCENARIOS=idle,rotate,explode,section BENCH_RENDER_MODE=Graphite node scripts/pearce-perf-bench.mjs
```

## Review on a physical device

Physical iPad Safari/Pencil and real webcam gesture tracking still need hands-on validation. The automated voice failure check uses a controlled API error; it does not certify microphone audio quality or a complete live spoken conversation. Existing unverified engine mappings remain explicitly unverified. No changes have been merged or pushed to main.
