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

```dotenv
# Existing browser-side Gemini integration: use a restricted personal demo key.
VITE_GEMINI_API_KEY=
# These are server-only. Never use a VITE_ prefix.
ELEVENLABS_API_KEY=
ELEVENLABS_VOICE_ID=JBFqnCBsd6RMkjVDRZzb
ELEVENLABS_MODEL_ID=eleven_flash_v2_5
PORT=4173
```

Gemini can also be configured in Settings and is stored locally on the device. The supplied ElevenLabs credential is configured only in the ignored local environment; no credential belongs in Git or the client bundle. The default voice is George, configurable through the environment.

```bash
npm run build
npm start                 # production app and /api/tts on port 4173
npm run preview           # same production server, including TTS
```

Deploy `app/` to a Node host with the server environment configured, or use the Vercel Vite preset with `app/` as root: `api/tts.mjs` is the serverless adapter. A static-only Vite deployment does not provide `/api/tts`. The existing personal Gemini integration remains browser-side; a shared production service should proxy Gemini credentials too. Existing tldraw licensing requirements still apply.

## Live demonstration

1. Open the sample notebook. Add the Gemini key in **Settings**.
2. Select **Explore** and circle a sentence. Tap the small microphone when you want to speak; first use requests permission. Selection never starts recording automatically, even with a previously granted permission or an older auto-listen preference.
3. Ask “Why does the mass not change the period?” Stop speaking: the default silence threshold is 1.8 seconds. Settings also controls pause length and microphone sensitivity. A keyboard button provides typed input.
4. Hear ElevenLabs with captions timed from its actual character alignment. Mute, replay and dismiss are available. Audio errors retain the written answer; there is no automatic browser-voice fallback.
5. Circle the complete pendulum (ceiling, rod and red bob) and ask for a simulation. A static transparent preview appears in nearby whitespace. A crowded page gives a placement explanation instead of covering notes.
6. Choose **Select** to drag or resize it. Hover for pin/unpin, open and delete controls; on touch these controls remain visible. Click to expand, or long-press with a finger in Select mode. Pencil writing does not expand the attachment.
7. Expand the attachment into the black tiled workshop. Drag and release the bob; drag empty space to orbit, scroll to zoom, or right-drag to pan. On touch, use one finger to orbit and two fingers to pinch/pan. **View** offers Front, Side, Isometric and Reset View. Pause/reset/speed float below the model; parameters, measurements and assumptions are compact collapsible panels. Tap a handwritten annotation for a spoken explanation.
8. Change the relevant parameters chosen for this diagram. Close the viewer and add a second connected rod and bob to the original drawing. After drawing settles, Gemini updates the linked model and its transparent preview automatically. Associations restore after reload; no re-selection is needed. Changed source labels take precedence over manual controls; otherwise supported manual values survive source updates.
9. Switch to engineering, circle the complete gear pair and choose **Simulate**. This uses the local gear runtime, with tooth-count ratios and opposite rotation at each mesh. Add a third visibly meshing gear to the original drawing to update the assembly. **3D** opens the native Pearce CAD workspace inside Chalk, with local contour-based diagram conversion, STEP/GLB assemblies and an external Pearce link. The library also includes local CAD assembly shortcuts.
10. Upload PNG/JPEG/WebP (up to 8 MB). Choose a normal notebook image, a new source/model attachment, or an existing destination. Pearce stores uploaded diagrams as local 3D components and supports assembly positioning. These CAD assets remain separate from the validated scientific simulation and do not change its physics.

Without Gemini, drawing and local physics work. **chalk → Reference pendulum · local** adds an explicitly labelled reference, not handwriting recognition. The library can also add the last saved experiment. Notebook pages, previews, assets and attachment placement live in tldraw IndexedDB. Wait briefly for autosave before closing the browser.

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

Real ElevenLabs requests through the development and production proxies returned MP3 audio and alignment; the production response also decoded and played in Chrome with synchronized captions. A live browser iframe loaded Pearce with title `PEARCE — Spatial 3D CAD`; the checked response had neither X-Frame-Options nor CSP framing restrictions. The subsequent Gemini API-version fix was verified with live explanation and simulation requests (HTTP 200) from the browser. This workshop pass also verified real Gemini v2 pendulum and gear recognition from labelled PNG fixtures and a real ElevenLabs annotation response (audio plus alignment). These are separate from mocked browser tests and are not a broad handwriting benchmark. Physical iPad testing has not been performed. See [the notebook implementation report](docs/NOTEBOOK_REDESIGN.md).

## Structure and limits

- `src/notebook/`: paper/shell controls, pages, samples, attachment shape, placement, one-shot Three.js preview, viewer adapters, image workflow, ElevenLabs playback and silence detection.
- `src/simulation/`: v2 scene contracts/validation, runtime capabilities, dynamic controls, pendulum/gear/spring runtimes, persistent source associations, shared model geometry, workshop, camera and annotations.
- `src/worlds/`: Gemini interpretation, lasso/capture, source tracking, legacy scene compatibility and the retained RK4 pendulum solver. Its viewer entry delegates to the workshop.
- `server/tts.mjs`: server-only ElevenLabs proxy shared by Vite, Node production and the Vercel adapter.
- Legacy generated-widget shapes, AI tools, sessions and notebook data remain registered/available in source. Normal explanations now use the contextual pipeline and ElevenLabs, with no permanent chat panel or Gemini-native voice.

Supported simulation families are single/double planar pendulums, ideal external spur-gear trains and one vertical damped spring–mass system. Gear motion uses deterministic no-slip ratios, not torque/contact dynamics. Springs use Hooke's law and viscous damping. No runtime implements collisions or molecular dynamics; unsupported mechanisms ask for clarification. The tiled room is visual only. Dynamic controls are restricted to validated runtime capabilities; Gemini cannot supply executable code. See [workshop architecture and limits](docs/WORKSHOP_ARCHITECTURE.md).

Up to eight linked attachments on the active page are observed by default, with two interpretation requests at a time. The last valid scene remains usable if interpretation fails. New cloud interpretation and ElevenLabs speech require connectivity; local Pearce CAD conversion and bundled models work once loaded; generated physics, rendering and supported parameter changes run locally. Initial app loading still needs the server. There is no service worker or claim of offline AI. Text corrections/hints remain contextual replies; broader legacy canvas-generation tools are not exposed by the compact Explore UI.

ElevenLabs audio is buffered with provider alignment before Web Audio playback for reliable Safari decoding/cancellation. Incremental streaming is not implemented. Expanded runtimes and camera views are retained in memory (up to 12), not serialized velocity checkpoints across browser reloads. Search does not OCR handwritten strokes. The native Pearce workspace supports local outline-based extrusion/revolution and CAD inspection; this does not imply an additional scientific physics solver. Handwritten workshop labels use the locally bundled Caveat font under the [SIL Open Font License 1.1](app/public/fonts/Caveat-OFL.txt).
