# Chalk worlds engineering report

Implemented on `feature/chalk-worlds` from clean `origin/main` at `5c7cc43`. The repository was cloned into the existing empty workspace, fetched, and inspected before architecture work. No changes were pushed or merged into main.

## Delivered

- Dedicated irregular Explore lasso using tldraw geometry and page/screen transforms. Selection overlays never become ink. Captures contain only selected student shapes, clipped to the region.
- Anchored microphone, hold/tap recording, text alternative, AI intent routing, clarification, and the existing Tutor/Explain distinction.
- Continuous split-screen notebook/world transition and reverse camera restoration. The original editor remains mounted.
- Warm museum-style Three.js exhibit with procedural local reflections, brass support, glazed complementary bobs, trails, angle/energy readouts, orbit/zoom, bob dragging, gravity, mass, length, pause, speed, and reset controls.
- Locally computed single and coupled double-pendulum dynamics. Live diagram additions reconcile into the existing solver and Canvas while preserving the retained joint's angle and velocity.
- Debounced association of relevant ink and connected additions, synchronous invalidation, abortable interpretation and annotation, bounded waits, stable IDs, and validation of every incoming scene.
- Labelled reference experiments and local scene persistence/replay. Cloud interpretation is separate from simulation execution.

## Agents and models actually used

| Assignment | Provider instance | Model and effort |
| --- | --- | --- |
| Architecture and contracts | ChatGPT A2 (`codex_9d8fdde7-483b-4847-a933-5f0a4ccdbb51`) | `gpt-6.2-astra`, high |
| Physics, validation, reconciliation | ChatGPT A2 | `gpt-6.2-astra`, high |
| 3D rendering and exhibit styling | `antigravity` | `gemini-4-hydrogen`, high |
| Explore selection and contextual prompt | ChatGPT A2 | `gpt-6.2-sol`, high |
| Multimodal interpretation and live sync | ChatGPT A2 | `gpt-6.2-sol`, high |
| Independent integrated review | Separate `codex` instance | `gpt-6.2-astra`, high |
| Principal integration, review fixes, final QA | ChatGPT A2 | `gpt-6.1-sol`, high |

Runtime capabilities were discovered before delegation. The standalone Claude provider was disabled. Implementation specialists used separate T3-managed worktrees with explicit file ownership; QA reviewed the integrated working directory read-only. Following the user's later instruction, all remaining work used only the principal GPT 6.1 Sol at high reasoning.

## Architecture decisions and files

The graph uses versioned JSON with anchors, bobs, directed rods/ropes, SI quantities, stable IDs, and separate physical/decorative properties. The MVP validates one anchor and a one/two-bob chain. A 240 Hz RK4 mathematical solver provides physically meaningful planar motion without adding a general rigid-body engine. This makes the supported demonstration deterministic and keeps the scientific assumptions explicit.

New functionality lives under `app/src/worlds/`: contracts, validator, examples, solver, rendering/material helpers, lasso/capture, interpretation, synchronisation, orchestration hook, demo sketch and styles. Shared changes are limited to `App.tsx`, the existing audio/session/canvas adapters, dependency manifests, and documentation. `app/scripts/browser-smoke.mjs` provides reproducible integration checks. See the [architecture DAG and motion timeline](CHALK_ARCHITECTURE.md) and [physical model](../app/src/worlds/PHYSICS.md).

Dependencies added: Three.js, Fiber 9, Drei 10; development types, tsx and Playwright. React 19 and the existing lockfile workflow are retained. The 3D bundle loads on demand; no HDRI or 3D font network calls are needed.

## Verification and limits

The original production build passed before implementation, with a pre-existing Vite large-chunk warning. The integrated build also passes and retains that warning; Three.js is split into a lazy world bundle. Unit tests cover scene validation, numerical constraints and energy, stable identities, chain conversion, invalid AI payloads, intent routing, cancellation, audio-buffer ownership, synchronizer races and geometry/capture transforms.

Final commands: `npm test` **37/37 passed**; `npm run build` **passed**; `npm run test:browser` **passed**; `git diff --check` **passed**. `npm run dev` was started and served the integration checks on port 5173.

Browser integration uses Chrome at iPad landscape viewport dimensions, software WebGL, real mouse input, synthetic microphone input, emulated pen events and mocked Gemini responses. It verifies selected-image/audio transport, the same Canvas through single-to-double updates, actual physical dragging, orbit/zoom, controls, reverse transition and saved local playback while the browser is offline. Screenshots in ignored `app/artifacts/browser/` are test evidence from mocked interpretation, not evidence of live recognition.

Viewport checks passed at **1180×820** and **1024×768**, including denied-microphone text fallback and an assertion that the contextual prompt leaves the drawn bob visible. A 1.5 s sample during the double pendulum produced 45 frame intervals: **33.3 ms median, 50 ms p95** on software WebGL. This is about 30 FPS in this test environment and does not establish the target iPad's frame rate.

The independent reviewer identified seven issues concerning camera framing, stale requests, canceled strokes, annotation cancellation, unrelated selection state, association-envelope drift, and rapid microphone restart. The principal addressed them and added targeted regression coverage.

Live Gemini handwriting/intent accuracy and real speech were not exercised by the automated suite. Actual iPad Safari, Apple Pencil palm rejection, microphone permissions over HTTPS, sustained GPU performance and 60 FPS remain unverified. Existing generated-widget and image-generation paths are retained, but their live cloud outputs were not retested.

The simulation is planar, frictionless, point-mass dynamics with massless fixed links, taut-rope approximation and no collisions. Dragging releases from rest. Stable identity matching targets append/remove at the distal end of the chain; arbitrary reparenting is outside the demonstrated scope. There is no service worker or offline AI recognition. A fresh app load still needs its server, and new interpretation needs Gemini.

New links/bobs materialize smoothly and the camera expands with their reach. Removal and parameter/constraint edits currently apply atomically rather than animating the physical change over time.

## Demonstrate and remaining work

Run `cd app && npm ci && npm run dev`. Connect Gemini, draw or load the explicit sample, circle it with Explore, then ask to bring it to life. Drag/release the bob, change parameters, and draw a second rod/circle. Ask why the motion changed, then close the world. Use the explicitly labelled reference worlds when demonstrating without a connection. [README](../README.md) includes environment and iPad HTTPS instructions.

Before presenting: test a real Gemini key and handwriting on the target iPad over trusted HTTPS; verify speech and Pencil interaction; rehearse the append operation and reference fallback; measure sustained device frame time. Broader scientific scene types, service-worker caching and general rigid-body interactions remain deferred.
