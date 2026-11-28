# Chalk

An educational notebook that connects a student's drawing to an interactive physical world. Draw a pendulum, circle it with **Explore**, and ask Chalk to explain it or bring it to life. Keep drawing to change the running experiment.

Built for HackSheffield 11. Existing voice tutoring, notebook annotations, generated HTML widgets, image generation, and local tldraw persistence are retained.

## Run locally

Requires Node 22+ and npm. Use the committed lockfile:

```bash
cd app
npm ci
npm run dev
```

Open the displayed localhost address. Use **Open local notebook without a key** for drawing and explicitly labelled reference experiments. To enable handwriting interpretation and the AI tutor, supply your Gemini key in the startup screen or Settings and connect the tutor. Alternatively create `app/.env.local`:

```dotenv
VITE_GEMINI_API_KEY=your_personal_demo_key
```

Environment files are ignored by Git. This is a client-side hackathon app: the browser needs the key to call Gemini and the existing settings store it locally. Use a restricted personal demo key; a shared production deployment needs a server-side credential proxy. Do not commit keys or generated recordings.

```bash
npm test          # validation, physics, reconciliation, intent parsing, race and geometry tests
npm run build    # TypeScript + Vite production bundle
npm run preview  # serve production build
npm run test:browser # with the Vite dev server running; deterministic mocked Gemini integration
```

The browser test uses installed Google Chrome on macOS, `CHROME_PATH` if provided, or Playwright Chromium (`npx playwright install chromium`). It exercises real mouse input, emulated pen input and synthetic microphone audio. Gemini responses are mocked; screenshots are written to ignored `app/artifacts/browser/`. This verifies the integration pipeline, not live handwriting recognition quality.

## iPad and microphone setup

Use landscape Safari with Apple Pencil. A plain LAN address such as `http://192.168.x.x:5173` does **not** provide a secure context for microphone access. Serve Vite through an HTTPS reverse proxy or HTTPS tunnel, open its HTTPS address on the iPad, and grant microphone permission after tapping Start. A local certificate must be trusted by the iPad. Localhost is treated as secure on the development computer only. Text input remains available when microphone access is denied.

For example, with Cloudflare Tunnel installed, run `cloudflared tunnel --url http://localhost:5173` while Vite is running, then open the returned HTTPS address on the iPad. Enter the demo key on the device instead of embedding it in a bundle served through a public tunnel.

The Explore microphone reuses the existing Web Audio capture worklet and Gemini receives both the cropped drawing and recorded WAV. The normal tutor retains Live and Turn modes; Explore uses a structured multimodal turn for reliable intent routing. Audio is unlocked synchronously from a user gesture.

## Demonstration

1. Open the notebook, connect Gemini, and draw a support, a rod, and a circular mass. **Worlds → Draw a sample pendulum** adds an explicit sample without clearing your notes.
2. Choose the lasso icon **Explore** in the drawing toolbar and circle the diagram. The lasso is temporary; it does not create ink.
3. Hold the anchored microphone and say “Bring this pendulum to life. I want to understand how it moves.” A text alternative is also available.
4. The notebook reframes beside the 3D exhibit. Drag a bob and release, rotate or zoom the view, pause/reset, change gravity, mass, length, or speed, and watch the path and energy measurements.
5. On the notebook, draw a second rod from the original mass and add a second circle. After the stroke settles, Gemini interprets the updated crop and adds a second link without replacing the renderer. Existing angular state is preserved by stable IDs.
6. Ask why the motion changed. Tutor and Explain styles remain available in Settings. Close the world to restore the notebook camera.

For an honest network-independent fallback, **Worlds → Open single pendulum / Open double pendulum** opens a validated reference scene clearly marked **not AI recognition**. It does not pretend to recognise handwriting. **Resume saved experiment** restores the latest validated scene definition locally. Connect Gemini and make an explicit interpretation request to link a reference or saved scene to a drawing.

## Architecture

`App.tsx` owns integration and keeps one tldraw editor mounted. `src/worlds/` separates:

| Layer | Responsibility |
| --- | --- |
| `contracts.ts`, `validation.ts` | Versioned JSON scene graph, SI units, bounded values, directed single/double chain validation |
| `ExploreOverlay.tsx`, `selection.ts` | Pointer-based irregular lasso, page-coordinate geometry, selected-shape image export, anchored microphone |
| `interpretation.ts` | Gemini structured intent and scene output; unsupported or uncertain drawings produce clarification |
| `synchronization.ts`, `useWorlds.ts` | Relevant student changes, stroke debounce, request cancellation/revisions, scene persistence and tutor integration |
| `physics.ts` | Fixed 1/240 s RK4 single/double pendulum dynamics, energy measurements, stable-ID reconciliation |
| `WorldPanel.tsx`, `visual-*` | React Three Fiber/Three.js exhibit, procedural local lighting, camera, drag interaction and ref-driven telemetry |

The drawing is interpreted by AI; numerical equations determine the motion; Three.js presents it. The solver is a deliberately narrow mathematical model, rather than arbitrary AI-generated executable 3D code. React 19 is paired with Fiber 9 and Drei 10. The 3D bundle is loaded on demand. Device pixel ratio is capped at 1.5; there are no remote HDRI or font dependencies.

See [architecture and task dependencies](docs/CHALK_ARCHITECTURE.md) and [physics assumptions](app/src/worlds/PHYSICS.md).

## Supported diagrams and limits

- One fixed anchor, one or two point masses, connected in a directed chain by massless rigid links. Rope is currently treated as taut and inextensible. Other diagrams ask for clarification rather than generating an unrelated world.
- Motion is confined to a vertical plane; camera rotation gives a 3D view of that plane. This is not a general collision or flexible-rope simulator. Dragging releases from rest.
- Handwriting recognition needs Gemini, an authorised key, and network access. Dimensional information may need sensible defaults or a short clarification. Important assumptions appear in the exhibit.
- Cloud responses are validated before application. Live updates track the selected student region and connected additions; very distant additions require a new lasso. AI annotations are ignored.
- Existing objects retain angles and angular velocities across scene edits when their IDs and parent connection remain stable. Topology/parameter changes may change total energy; energy conservation applies between interventions.
- Stable recognition identities cover appending or removing the distal bob in the supported chain. Arbitrary replacement or reparenting of visually similar masses may require a fresh selection.
- Browser viewport testing is not real iPad hardware testing. Actual Pencil palm rejection, Safari microphone permissions, sustained device frame rate, and recognition quality must be checked on the demo device.

## Off the Grid

Once a scene is interpreted, physics, rendering, dragging, controls, and telemetry run entirely on the device. The scene definition is saved locally and can be replayed without AI. Notebook content stays in tldraw IndexedDB. The app shell currently has no service worker cache: an initial page load still needs a reachable server, and new handwriting interpretation still needs Gemini. No claim of fully offline AI recognition is made.
