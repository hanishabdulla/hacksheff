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
7. Drag and release the simulated bob, rotate/zoom, pause/reset, and adjust gravity, mass and length. Close the viewer; the original page, camera and attachment remain in place. The runtime pauses while closed and is retained in memory for reopening.
8. Add a second connected rod and bob to the associated source diagram. Gemini reinterprets the change; retained IDs preserve the running mechanism where topology permits. Reselect a saved source after reloading to reconnect its live synchronizer.
9. Switch to engineering, circle the gear pair, and choose **3D**. The attachment opens Pearce. Its source preview is the actual selected drawing, not an invented generated model. **Model transfer is pending** and clearly indicated. The header always offers an external-tab link.
10. Upload PNG/JPEG/WebP (up to 8 MB). Choose a normal notebook image, a new source/model attachment, or an existing destination. Generation/merging requests are stored using the typed integration contract and labelled pending; they do not alter the physical scene.

Without Gemini, drawing and local physics work. **chalk → Reference pendulum · local** adds an explicitly labelled reference, not handwriting recognition. The library can also add the last saved experiment. Notebook pages, previews, assets and attachment placement live in tldraw IndexedDB. Wait briefly for autosave before closing the browser.

## iPad

Use trusted HTTPS on the iPad; plain LAN HTTP cannot access the microphone. Localhost is secure on the development computer only. A reverse proxy or HTTPS tunnel can forward port 5173, including `/api/tts`. Grant microphone access from a tap. Recording always uses tap-to-speak, including on Safari. AudioContext is unlocked in explicit selection/microphone/replay gestures. Microphone tracks are released after a turn, cancellation, page switch or backgrounding.

Safe areas, touch controls, Pencil mode, reduced motion and portrait/landscape layouts are implemented. Chrome viewport and emulated-pointer tests are not physical iPad/Safari validation.

## Verification

```bash
npm test
npm run build
npm run test:browser       # dev server must be running on port 5173
```

Browser tests use installed macOS Chrome (or `CHROME_PATH`, or Playwright Chromium), real pointer input, real AudioWorklet capture of synthetic microphone audio, mocked Gemini and mocked TTS, and a mocked Pearce document. Screenshots go to ignored `app/artifacts/browser/`. The suite verifies editable pages, local persistence, Explore capture and cancellation, audio transport, aligned playback, static alpha previews, drag/pin, viewer transitions, live single-to-double updates, image upload, and tablet viewports.

Real ElevenLabs requests through the development and production proxies returned MP3 audio and alignment; the production response also decoded and played in Chrome with synchronized captions. A live browser iframe loaded Pearce with title `PEARCE — Spatial 3D CAD`; the checked response had neither X-Frame-Options nor CSP framing restrictions. The subsequent Gemini API-version fix was verified with live explanation and simulation requests (HTTP 200) from the browser. Physical iPad testing has not been performed. See [the notebook implementation report](docs/NOTEBOOK_REDESIGN.md).

## Structure and limits

- `src/notebook/`: paper/shell controls, pages, samples, attachment shape, placement, one-shot Three.js preview, viewer adapters, image workflow, ElevenLabs playback and silence detection.
- `src/worlds/`: existing validated scene interpretation, lasso/capture, synchronization, RK4 pendulum solver, and expanded React Three Fiber viewer.
- `server/tts.mjs`: server-only ElevenLabs proxy shared by Vite, Node production and the Vercel adapter.
- Legacy generated-widget shapes, AI tools, sessions and notebook data remain registered/available in source. Normal explanations now use the contextual pipeline and ElevenLabs, with no permanent chat panel or Gemini-native voice.

Physics supports one fixed support and one/two point masses in a planar chain, with massless links, no collisions and no friction. Other simulation types ask for clarification; inspection can open Pearce without pretending a model has been transferred. Text corrections/hints are contextual replies; the broader legacy canvas-generation tools are not exposed by the new compact Explore UI. Only the latest linked source is actively synchronized in a session. New cloud interpretation, ElevenLabs speech and Pearce require connectivity; initial app loading still needs the server. There is no service worker or claim of fully offline AI.

ElevenLabs audio is buffered with provider alignment before Web Audio playback for reliable Safari decoding/cancellation. Incremental streaming is not implemented. Expanded runtimes are retained in memory (up to 12), not serialized velocity checkpoints across browser reloads. Search does not OCR handwritten strokes. Pearce must supply its real model-generation/asset-transfer contract before source images can become inspectable generated models.
