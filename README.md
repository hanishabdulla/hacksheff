# markr

A notebook for handwritten science, contextual tutoring, and interactive models. One persistent tldraw editor stays mounted while transparent model attachments expand into an interactive viewer.

## Run

Requires Node 22+ and npm.

```bash
cd app
npm ci
cp .env.example .env.local  # only for a fresh setup; preserve an existing .env.local
npm run dev
```

Open http://localhost:5173. On a fresh installation, open **My science notebook** from Home for five editable lesson pages: pendulum, Dijkstra, gear train, piston/crankshaft and two-cylinder engine. Existing notebooks remain under the original `chalk-tutor-v1` persistence key; use **Notebook tools → Add or restore five demonstration pages** to add the lessons without replacing your work.

Choose a page and select **Guided Lesson**, or hold the Ask markr microphone, wait for Recording, say **“Explain this page to me”**, then release. Prepared English narration progressively annotates the page, operates Explore and launches a local interactive experiment. All28 narration clips and models are bundled; production PWA caching supports disconnected playback. See [guided lesson architecture, demo and verification](docs/GUIDED_LESSONS.md).

The drawing toolbar provides pen, eraser, highlighter, Explore, text, selection, Ask markr and image insertion. Scroll vertically to see the neighbouring notebook pages, or use the page grid, arrows or Add page to navigate. The sheets stay horizontally centred. Writing starts only on paper and stops at the paper edge. **Fit page** restores the paper framing. Search finds typed and sample text across pages; handwritten strokes require Gemini interpretation.

## Environment and production

Provider credentials are **server-only**: set `GEMINI_API_KEY` in the ignored `app/.env.local` or deployment environment. Do not set VITE-prefixed provider keys. Settings no longer stores personal provider keys; old local Gemini keys are removed.

```bash
npm run build
npm start                 # production application and protected API routes, port4173
```

Vite development automatically issues demo sessions only to loopback clients. For a production-build check on localhost, explicitly use `CHALK_DEV=true npm start`; this does not authorize LAN/remote clients. Local notebook, saved physics, CAD and supported reference visuals remain usable without cloud access.

Remote hosting requires HTTPS, `CHALK_PUBLIC_ORIGIN`, a private `CHALK_DEMO_ACCESS_CODE`, and a random `CHALK_SESSION_SECRET` (32+ characters). Enter the shared demo code once in Settings; an HttpOnly cookie and session-specific CSRF token protect subsequent cloud requests. Provider keys never enter the browser. Per-session, per-IP and global budgets/concurrency limits protect Gemini generation and Live token issuance.

Serverless or multiple instances additionally require durable Upstash-compatible Redis REST with EVAL support. A single persistent Node process may explicitly select the memory limiter; its counters reset on restart. Missing production access/quota configuration fails closed. See [.env.example](app/.env.example) and [service deployment requirements](app/server/STABILISATION.md). Never deploy a public unprotected provider proxy. The Vercel configuration provides the same security headers and API adapters; other hosts must apply equivalent headers and sufficiently long function deadlines. Existing tldraw licensing requirements still apply.

## Live demonstration

1. Open the sample notebook. Connect demo access in **Settings** when prompted. No individual provider keys are needed.
2. Select **Explore** and circle a sentence. Hold the small microphone, wait for Recording, speak and release to submit; first use requests permission. Selection never starts recording automatically, even with a previously granted permission or an older auto-listen preference.
3. Ask “Why does the mass not change the period?” Stop speaking: the default silence threshold is 1.8 seconds. Settings also controls pause length and microphone sensitivity. A keyboard button provides typed input.
4. Hear the prepared explanation through Gemini Live native audio with streamed transcription captions. Mute, replay and dismiss remain available. Read-aloud never opens the microphone; audio/network errors retain the written explanation.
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

Use trusted HTTPS on the iPad; plain LAN HTTP cannot access the microphone. Localhost is secure on the development computer only. A reverse proxy or HTTPS tunnel can forward port 5173, including `/api/live-token`. Grant microphone access from a tap. Recording always uses tap-to-speak, including on Safari. AudioContext is unlocked in explicit selection/microphone/replay gestures. Microphone tracks are released after a turn, cancellation, page switch or backgrounding.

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

- `src/notebook/`: paper/shell controls, pages, samples, attachment shape, placement, one-shot Three.js preview, viewer adapters, image workflow, Gemini Live read-aloud and Explore silence detection.
- `src/simulation/`: v2 scene contracts/validation, runtime capabilities, dynamic controls, pendulum/gear/spring runtimes, persistent source associations, shared model geometry, workshop, camera and annotations.
- `src/worlds/`: Gemini interpretation, lasso/capture, source tracking, legacy scene compatibility and the retained RK4 pendulum solver. Its viewer entry delegates to the workshop.
- `server/liveToken.mjs`: authenticated, single-use ephemeral Gemini Live tokens shared by notebook and 3D voice. The permanent Gemini key stays on the server.
- `src/ai/service.ts`: protected shared AI transport, central model identifiers and cancellation. Contextual tutoring includes scoped recent conversation and hint-only Tutor mode; Explain mode gives direct explanations. Settings offers deterministic clearing of AI marks on the current page.
- `src/shapes/widgetSubset.ts` and `public/widgets/`: validated declarative educational visuals and reviewed fixed runtimes. Original widget/diagram dispatch paths are connected to Explore; model-authored executable HTML/JavaScript is not run.

Supported simulation families are single/double planar pendulums, ideal external spur-gear trains and one vertical damped spring–mass system. Gear motion uses deterministic no-slip ratios, not torque/contact dynamics. Springs use Hooke's law and viscous damping. No runtime implements collisions or molecular dynamics; unsupported mechanisms ask for clarification. The tiled room is visual only. Scientific controls are restricted to validated runtime capabilities; unsupported formulas/code are rejected. Annotation quantities can bind to runtime measurements and parameters; old frozen numerical prose is replaced with current model facts. See [workshop architecture and limits](docs/WORKSHOP_ARCHITECTURE.md).

Up to eight linked attachments on the active page are observed by default, with two interpretation requests at a time. The last valid scene remains usable if interpretation fails. New cloud interpretation and Gemini Live audio require connectivity; local Pearce CAD conversion and bundled models work once loaded; generated physics, rendering and supported parameter changes run locally. A production service worker caches the required app shell, build chunks, local font and trusted widget code. Large CAD/WASM/hand-tracking assets are cached on first use, rather than all downloaded on installation. Warm saved notebooks/models reload offline; previously uncached optional assets require connectivity. Cloud APIs and credentials are never cached. Source edits made offline remain pending and resume when connectivity/demo access returns. New arbitrary offline diagram inference and new Gemini Live audio are unsupported. Explicitly labelled local references do not claim to interpret new handwriting.

Gemini Live streams native PCM audio through the shared Web Audio engine. Captions use Live transcription, without invented word-level alignment. One voice owner prevents competing microphone/playback sessions; switching pages, colours or workspaces cancels the previous session. Expanded runtimes and camera views are retained in memory (up to 12), not serialized velocity checkpoints across browser reloads. Search does not OCR handwritten strokes. The native Pearce workspace supports local outline-based extrusion/revolution and CAD inspection; this does not imply an additional scientific physics solver. Handwritten workshop labels use the locally bundled Caveat font under the [SIL Open Font License 1.1](app/public/fonts/Caveat-OFL.txt).

Secure conceptual visuals cover polynomial/tangent graphs, sine waves, binomial experiments, polygon transforms, sorting, ideal RC charging, gear ratios and bounded primitive technical illustrations. They are separate from validated scientific3D physics. Legacy arbitrary HTML shows an explicit upgrade state; it is never executed. The opaque-origin widget executes only two fixed inline programs authorized by exact SHA-256 hashes, validates every data/state message, and has no model-controlled network/navigation capability. It makes no script-resource requests, including offline. See [widget architecture/security](app/src/shapes/STABILISATION.md).

Live source interpretation permits one validation-aware corrective response; each candidate must pass the same physical validator. Failed or ambiguous interpretations keep the last valid attachment. Diagnostics retain bounded stage timings/counts, not selected images, audio or prompts. See [remediation tracker](REMEDIATION_TRACKER.md).

## Ask Chalk / Layers

The **Ask Chalk** toolbar button opens a small pill directly beneath its four-point star icon. Select a colour, then tap the microphone and speak about the whole page. The menu has no text field. Opening the tool never requests microphone access. Explore remains a separate targeted lasso for explanation, simulation and CAD generation.

Each page has independent orange, blue, violet and green conversations. Selecting a colour resumes its persisted history; an eye button appears beneath a colour only after that conversation has completed AI marks. It independently hides/reveals those marks. Hold a colour (or right-click it) to clear its conversation and AI marks, with confirmation. Student ink is never identified by colour. A full-page export includes offscreen student notes and images; settled drawing changes refresh context after a short debounce. AI marks and generated attachments are excluded from student context and scientific source tracking.

Annotations are locked, durable `chalk-mark` vector shapes with explicit page/session ownership. Circles, boxes, highlights, arrows and bounded freehand paths trace progressively, with smooth, slightly heavier lines and gently asymmetric circles. Straight strokes and arrow endpoints stay accurate. Notes derive progressive pen centre-lines from the same locally bundled handwriting font and nearby text size used by the notebook. No new dependency or font download is required. Grounding reuses the existing validated Gemini target resolver. Exact quoted text uses the notebook browser layout for targeting; other targets use tight vision boxes without snapping to neighbouring shapes. Grounded marks queue before narration and wait for their spoken cue at the native audio playback clock. Captions use a wider, scrollable region instead of clipping long explanations. Reduced motion shortens the pen reveal.

Gemini Live and new interpretation require connectivity; saved layers, histories, writing and models remain available offline. Reconnection replays bounded saved conversation history into a fresh ephemeral Live session; transport/session tokens are never persisted. Verification: `node scripts/layers-smoke.mjs` (mocked Live/grounding, actual browser audio/storage) and `npm run build`. Real-provider and physical iPad evidence must be reported separately.

AI session marks use thicker strokes and a restrained colour glow to distinguish them from student writing. Captions have a black background. The tutor now favours relevant highlights, short handwritten explanations and multi-stroke teaching sketches; local pixel whitespace detection places notes/sketches beside the source even inside otherwise empty text/image bounds. The transient glowing arrow cursor follows grounded targets and spoken cues, fades in during explanation and slowly fades after playback. It tracks paper coordinates through scrolling/zooming and does not intercept Pencil/touch input or become saved ink. Reduced motion removes cursor travel.
