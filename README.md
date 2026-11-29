# Chalk

A notebook for handwritten science, contextual tutoring, and interactive models. One persistent tldraw editor stays mounted while transparent model attachments expand into an interactive viewer.

## Run

Requires Node 22+ and npm.

```bash
cd app
npm ci
cp .env.example .env.local  # only for a fresh setup; preserve an existing .env.local
npm run dev
```

Open http://localhost:5173. Choose **Open sample notebook** to add three editable pages: physics, engineering and chemistry. Existing notes are retained under the original `chalk-tutor-v1` persistence key. On a notebook with existing content, use **chalk → Add science sample pages**. Sample insertion is always explicit.

The drawing toolbar provides pen, eraser, highlighter, Explore, text, selection and image insertion. Scroll vertically to see the neighbouring notebook pages, or use the page grid, arrows or Add page to navigate. The sheets stay horizontally centred. Writing starts only on paper and stops at the paper edge. **Fit page** restores the paper framing. Search finds typed and sample text across pages; handwritten strokes require Gemini interpretation.

## Environment and production

Provider credentials are **server-only**: set `GEMINI_API_KEY`, `ELEVENLABS_API_KEY` and optional ElevenLabs voice/model settings in the ignored `app/.env.local` or deployment environment. Do not set VITE-prefixed provider keys. Settings no longer stores personal provider keys; old local Gemini keys are removed.

```bash
npm run build
npm start                 # production application and protected API routes, port4173
```

Vite development automatically issues demo sessions only to loopback clients. For a production-build check on localhost, explicitly use `CHALK_DEV=true npm start`; this does not authorize LAN/remote clients. Local notebook, saved physics, CAD and supported reference visuals remain usable without cloud access.

Remote hosting requires HTTPS, `CHALK_PUBLIC_ORIGIN`, a private `CHALK_DEMO_ACCESS_CODE`, and a random `CHALK_SESSION_SECRET` (32+ characters). Enter the shared demo code once in Settings; an HttpOnly cookie and session-specific CSRF token protect subsequent cloud requests. Provider keys never enter the browser. Per-session, per-IP and global budgets/concurrency limits protect Gemini and ElevenLabs.

Serverless or multiple instances additionally require durable Upstash-compatible Redis REST with EVAL support. A single persistent Node process may explicitly select the memory limiter; its counters reset on restart. Missing production access/quota configuration fails closed. See [.env.example](app/.env.example) and [service deployment requirements](app/server/STABILISATION.md). Never deploy a public unprotected provider proxy. The Vercel configuration provides the same security headers and API adapters; other hosts must apply equivalent headers and sufficiently long function deadlines. Existing tldraw licensing requirements still apply.

## Live demonstration

1. Open the sample notebook. Connect demo access in **Settings** when prompted. No individual provider keys are needed.
2. Select **Explore** and circle a sentence. Tap the small microphone when you want to speak; first use requests permission. Selection never starts recording automatically, even with a previously granted permission or an older auto-listen preference.
3. Ask “Why does the mass not change the period?” Stop speaking: the default silence threshold is 1.8 seconds. Settings also controls pause length and microphone sensitivity. A keyboard button provides typed input.
4. Hear ElevenLabs with captions timed from its actual character alignment. Mute, replay and dismiss are available. Audio errors retain the written answer; there is no automatic browser-voice fallback.
5. Circle the complete pendulum (ceiling, rod and red bob) and ask for a simulation. A static transparent preview appears in nearby whitespace. A crowded page gives a placement explanation instead of covering notes.
6. Choose **Select** to drag or resize it. Hover for pin/unpin, open and delete controls; on touch these controls remain visible. Click to expand, or long-press with a finger in Select mode. Pencil writing does not expand the attachment.
7. Expand the attachment into the black tiled workshop. Drag and release the bob; drag empty space to orbit, scroll to zoom, or right-drag to pan. On touch, use one finger to orbit and two fingers to pinch/pan. **View** offers Front, Side, Isometric and Reset View. Pause/reset/speed float below the model; parameters, measurements and assumptions are compact collapsible panels. Tap a handwritten annotation for a spoken explanation.
8. Change the relevant parameters chosen for this diagram. Close the viewer and add a second connected rod and bob to the original drawing. After drawing settles, Gemini updates the linked model and its transparent preview automatically. Associations restore after reload; no re-selection is needed. Changed source labels take precedence over manual controls; otherwise supported manual values survive source updates.
9. Switch to engineering, circle the complete gear pair and choose **Simulate**. This uses the local gear runtime, with tooth-count ratios and opposite rotation at each mesh. Add a third visibly meshing gear to the original drawing to update the assembly. **3D** opens the native Pearce CAD workspace inside Chalk, with local contour-based diagram conversion, STEP/GLB assemblies and an external Pearce link. The library also includes local CAD assembly shortcuts.
10. Upload PNG/JPEG/WebP (up to 8 MB). Choose a normal notebook image, a new source/model attachment, or a compatible CAD destination. Scientific attachments are excluded and rejected at the write boundary. Pearce stores uploaded diagrams as local 3D components and supports assembly positioning. Save View persists a versioned assembly snapshot (part identities, positions/rotations/scales, visibility/removals and inspection settings) as well as the transparent preview. These CAD assets remain separate from the validated scientific simulation and do not change its physics.

Without a cloud connection, drawing and already saved local models work. **chalk → Reference pendulum · local** adds an explicitly labelled reference, not handwriting recognition. The library can also add the last saved experiment. Notebook pages, previews, assets and attachment placement live in tldraw IndexedDB. Wait briefly for autosave before closing the browser.

## Tiger Data

Chalk keeps the notebook editable while offline. With **Share anonymous lab data with my class** enabled (the demo default), a separate IndexedDB outbox records pendulum run parameters, 30 Hz state and energy samples, and activity categories. It sends batches when connected and removes them after an acknowledgement. Class Lab receives a random device UUID and allowlisted topic labels. Names, notebook content, and question text stay out of telemetry. Turning sharing off discards unsent data and stops recording new lab activity.

From `app/`, set the server-only `TIGER_DATABASE_URL` in the ignored `.env.local` or inject it into the Node process environment. Use a Tiger Data PostgreSQL connection URL with `sslmode=require`. Chalk enforces certificate and hostname verification when connecting.

```bash
npm run db:check
npm run db:migrate  # safe to run again
npm run db:seed     # adds 30 labelled simulated runs and compresses eligible chunks
npm run build
npm start
```

On the Vultr VM, inject the same server environment variables into the Node production service. Keep credentials out of Git and client-side Vite variables. If Tiger Data IP allowlisting is enabled, add the VM's outbound IP. Serve the app over HTTPS through a reverse proxy that preserves the public Host header so browser secure-context features and same-origin API requests work. The telemetry and Class Lab routes run in the Node server on the same origin as Chalk.

To demo, open **chalk → Class Lab** for the simulated runs, fitted period curve, and compression stats. Open **chalk → Reference pendulum · local**, then open its attachment. For a run to count toward the small-angle fit, drag the bob near vertical before releasing it. Let it run for at least eight simulated seconds, return to the notebook, and reopen Class Lab to see the point for this device. Block `/api/telemetry/batch` while running another trial to see the queued sample count, then unblock it to see the run sync. The app needs to be open before going offline.

With a migrated, seeded database and the production server running, `node scripts/tiger-lab-smoke.mjs` verifies the live and offline paths in a fresh browser and adds two real test trials to Class Lab.

## iPad

Use trusted HTTPS on the iPad; plain LAN HTTP cannot access the microphone. Localhost is secure on the development computer only. A reverse proxy or HTTPS tunnel can forward port 5173, including `/api/tts`. Grant microphone access from a tap. Recording always uses tap-to-speak, including on Safari. AudioContext is unlocked in explicit selection/microphone/replay gestures. Microphone tracks are released after a turn, cancellation, page switch or backgrounding.

Safe areas, touch controls, Pencil mode, reduced motion and portrait/landscape layouts are implemented. Chrome viewport and emulated-pointer tests are not physical iPad/Safari validation.

## Verification

```bash
npm test
npm run build
npm run test:browser       # dev server must be running on port 5173
node scripts/workshop-smoke.mjs  # optional focused rerun of the included gear suite
```

Run these commands from `app/`; start `npm run dev` in another terminal before either browser command. Browser tests use installed macOS Chrome (or `CHROME_PATH`, or Playwright Chromium), real pointer input, real AudioWorklet capture of synthetic microphone audio, mocked Gemini and mocked TTS, and the native local Pearce WebGL workspace. Screenshots go to ignored `app/artifacts/browser/`. The notebook suite covers editable pages, persistence, Explore, voice, alpha previews, attachments, viewer transitions, single-to-double updates, image upload and tablet viewports. The included workshop script exercises v2 gear controls, two-to-three live updates, overrides/reload, camera gestures and desktop/tablet screenshots. These fixtures test application integration, not real handwriting recognition.

Existing browser fixtures are distinct from real provider checks. The original [feature audit](FEATURE_AUDIT.md) remains unchanged; [post-fix results](FEATURE_AUDIT_POSTFIX.md) records current evidence, first-attempt/recovered edit rates, security checks and remaining limitations. Physical iPad/Pencil/Safari and actual webcam gestures have not been validated.

Additional checks from `app/`: `node scripts/cad-persistence-smoke.mjs`, `node scripts/widget-security-smoke.mjs`, and `node scripts/ipad-3d-smoke.mjs`. Set `BASE_URL` (or `CHALK_URL` for the widget test) to the running server. `EXPECT_OFFLINE_RELOAD=1` makes the CAD probe require a production service-worker-controlled disconnected reload. Live scripts use real configured providers and consume quota: `scripts/live-stabilisation.mjs` and `scripts/live-tutoring-stabilisation.mjs`. Synthetic outline ink and recorded audio do not establish human handwriting or physical-device accuracy.

## Structure and limits

- `src/notebook/`: paper/shell controls, pages, samples, attachment shape, placement, one-shot Three.js preview, viewer adapters, image workflow, ElevenLabs playback and silence detection.
- `src/simulation/`: v2 scene contracts/validation, runtime capabilities, dynamic controls, pendulum/gear/spring runtimes, persistent source associations, shared model geometry, workshop, camera and annotations.
- `src/worlds/`: Gemini interpretation, lasso/capture, source tracking, legacy scene compatibility and the retained RK4 pendulum solver. Its viewer entry delegates to the workshop.
- `server/tts.mjs`: server-only ElevenLabs proxy shared by Vite, Node production and the Vercel adapter.
- `src/ai/service.ts`: protected shared AI transport, central model identifiers and cancellation. Contextual tutoring includes scoped recent conversation and hint-only Tutor mode; Explain mode gives direct explanations. Settings offers deterministic clearing of AI marks on the current page.
- `src/shapes/widgetSubset.ts` and `public/widgets/`: validated declarative educational visuals and reviewed fixed runtimes. Original widget/diagram dispatch paths are connected to Explore; model-authored executable HTML/JavaScript is not run.

Supported simulation families are single/double planar pendulums, ideal external spur-gear trains and one vertical damped spring–mass system. Gear motion uses deterministic no-slip ratios, not torque/contact dynamics. Springs use Hooke's law and viscous damping. No runtime implements collisions or molecular dynamics; unsupported mechanisms ask for clarification. The tiled room is visual only. Scientific controls are restricted to validated runtime capabilities; unsupported formulas/code are rejected. Annotation quantities can bind to runtime measurements and parameters; old frozen numerical prose is replaced with current model facts. See [workshop architecture and limits](docs/WORKSHOP_ARCHITECTURE.md).

Up to eight linked attachments on the active page are observed by default, with two interpretation requests at a time. The last valid scene remains usable if interpretation fails. New cloud interpretation and ElevenLabs speech require connectivity; local Pearce CAD conversion and bundled models work once loaded; generated physics, rendering and supported parameter changes run locally. A production service worker caches the required app shell, build chunks, local font and trusted widget code. Large CAD/WASM/hand-tracking assets are cached on first use, rather than all downloaded on installation. Warm saved notebooks/models reload offline; previously uncached optional assets require connectivity. Cloud APIs and credentials are never cached. Source edits made offline remain pending and resume when connectivity/demo access returns. New arbitrary offline diagram inference and new ElevenLabs speech are unsupported. Explicitly labelled local references do not claim to interpret new handwriting.

ElevenLabs audio is buffered with provider alignment before Web Audio playback for reliable Safari decoding/cancellation. Incremental streaming is not implemented. Expanded runtimes and camera views are retained in memory (up to 12), not serialized velocity checkpoints across browser reloads. Search does not OCR handwritten strokes. The native Pearce workspace supports local outline-based extrusion/revolution and CAD inspection; this does not imply an additional scientific physics solver. Handwritten workshop labels use the locally bundled Caveat font under the [SIL Open Font License 1.1](app/public/fonts/Caveat-OFL.txt).

Secure conceptual visuals cover polynomial/tangent graphs, sine waves, binomial experiments, polygon transforms, sorting, ideal RC charging, gear ratios and bounded primitive technical illustrations. They are separate from validated scientific3D physics. Legacy arbitrary HTML shows an explicit upgrade state; it is never executed. The opaque-origin widget executes only two fixed inline programs authorized by exact SHA-256 hashes, validates every data/state message, and has no model-controlled network/navigation capability. It makes no script-resource requests, including offline. See [widget architecture/security](app/src/shapes/STABILISATION.md).

Live source interpretation permits one validation-aware corrective response; each candidate must pass the same physical validator. Failed or ambiguous interpretations keep the last valid attachment. Diagnostics retain bounded stage timings/counts, not selected images, audio or prompts. See [remediation tracker](REMEDIATION_TRACKER.md).
