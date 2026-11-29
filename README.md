# markr.

### Knowledge shouldn't need a connection.

<p align="center">
  <img src="markr-engine-explode.gif" alt="Interactive 2-cylinder engine exploded view in markr's Pearce 3D workspace" width="760" />
</p>

**An AI-powered executable notebook that turns handwritten science into interactive simulations, brings complex structures to life, and lets students learn and share knowledge even off the grid.**

[Live demo](https://markr.cydev.cfd) · [Quick start](#quick-start) · [Architecture](#architecture) · [Engineering evidence](#engineering-and-verification)

Built for **HackSheffield11**.

## Why Markr?

A student can write down the equations governing a pendulum without ever having the opportunity to experiment with one. They can memorise the components of an engine without seeing how they fit together. And when connectivity disappears, many AI-powered learning tools disappear with it.

Markr bridges the gap between recording knowledge and experiencing it. Rather than moving between a notebook, an AI chatbot and specialist simulation software, students can explore scientific concepts directly within their own handwritten working. Our goal is to make personalised, practical scientific education accessible through the devices students already own.

## What we built

### Reactive scientific simulations

Markr converts supported diagrams into validated, versioned scene specifications rather than trusting an LLM to invent executable physics. Persistent source–model associations connect the original ink to the simulation. Add a second bob to a pendulum or a third meshing gear to a gear train and the corresponding model can evolve with the drawing.

| Runtime | Scientific behaviour |
| --- | --- |
| Single and double pendulums | Planar dynamics, numerical integration, adjustable gravity, length and mass, angle and energy measurements |
| Spur-gear trains | Deterministic tooth-count ratios and alternating rotation directions |
| Spring–mass system | Hooke's law and viscous damping |
| Dijkstra workshop | Actual graph relaxation, predecessor tracking and editable non-negative edge weights |

Additional reviewed interactive visuals cover polynomial and tangent graphs, sine waves, binomial experiments, polygon transformations, sorting and ideal RC charging.

### A tutor that works on the page

Gemini interprets selected handwriting and diagrams, while Gemini Live provides spoken interaction and transcription captions. Markr can progressively draw highlights, arrows, circles and handwritten explanations alongside student ink, synchronised with spoken cues. Independent colour-coded conversation layers preserve different lines of inquiry without overwriting the student's notes.

Tutor mode prioritises hints and independent reasoning; Explain mode provides direct explanations. Microphone capture is explicitly initiated by the user, with typed alternatives available for targeted Explore interactions.

### Spatial computing without specialist hardware

The integrated Pearce 3D workspace brings browser-native CAD into the notebook. Three.js, MediaPipe and OpenCASCADE WebAssembly enable local model inspection, gesture-based manipulation, exploded assemblies, cross-sections and component isolation. Students can import supported CAD assets, explore bundled engineering assemblies and create simple 3D geometry from outlines.

A state-aware 3D copilot can invoke bounded scene commands, focus on components and guide students through assemblies. CAD inspection is distinct from physical simulation: visually exploring an engine does not imply that its combustion or contact dynamics are being simulated.

### Guided lessons that work offline

Five editable lessons demonstrate pendulum dynamics, Dijkstra's algorithm, gear trains, piston/crankshaft assemblies and a two-cylinder engine. Each prepared lesson progressively annotates the notebook, opens an actual interactive model and operates its controls. Students can interrupt playback and take over the experiment.

The repository bundles **28 Gemini Live narration clips — approximately 11.6 minutes of audio** — with caption cues and versioned lesson scripts. Prepared playback does not require a new AI request.

## Off the Grid: more than an offline cache

Markr is designed to reduce dependence on physical laboratories, specialist interfaces and continuous cloud connectivity. Its Off-Grid mode explicitly blocks cloud calls while retaining local learning capabilities.

| Capability | Disconnected operation |
| --- | --- |
| Notebook editing and persistence | Local IndexedDB storage |
| Scientific experiments | Deterministic local runtimes |
| New supported sketches | Geometry-based local recognition for pendulums, gears and spring–mass systems |
| Guided lessons | Bundled narration, annotations and local models |
| CAD exploration | Locally available models, WASM and gesture assets |
| Saved explanations | Local audio cache |
| Notebook portability | Export/import `.markr.json` bundles |
| Collaboration | Direct local WebRTC connections |
| Sharing without a network | Animated QR Beam transfer |

Production PWA caching makes the application available after a disconnected reload once the necessary resources have been downloaded. Optional large assets must be warmed before disconnection. New unrestricted multimodal interpretation and unscripted Gemini Live conversations still require connectivity; the local recogniser is deliberately bounded to supported sketch geometry.

### QR Beam — knowledge travels through light

Two devices do not even need to share a network to exchange supported notebook content. QR Beam serialises notebook records, compresses them using raw DEFLATE, and splits the payload into a looping sequence of indexed QR frames. A receiving camera collects frames in any order, reconstructs the payload and merges the notebook records non-destructively.

No Wi-Fi, hotspot, Bluetooth pairing or signalling server is required for this optical transfer. Large inline assets are omitted from QR Beam to keep transfer sizes manageable; portable file sharing is available for richer notebooks.

### Direct collaboration

On a shared local network, Markr can establish WebRTC DataChannels using manually exchanged or QR-encoded offers and answers. The direct mode does not require STUN, TURN or a signalling server. Connectivity depends on the devices being able to reach each other locally. Notebook deltas are chunked and subject to backpressure, and remote snapshots preserve local records that are absent from the incoming snapshot.

### Portable notebooks

A `.markr.json` export packages notebook records, scientific scene specifications, saved CAD assets, offline vault entries and cached explanations. Import restores the learning material into Markr on another prepared device. Unlike a static PDF, the supported experiments remain interactive.

## Class Lab: from individual experiments to collective understanding

Markr connects independent scientific exploration with shared experimental analysis through Tiger Data. When anonymous class-data sharing is enabled, pendulum trials produce 30 Hz state and energy samples that enter a durable IndexedDB outbox. Batches synchronise when connectivity returns and are removed after acknowledgement.

Class Lab aggregates trials, fits theoretical period curves against eligible observations and exposes compression statistics. Names, notebook content and question text are excluded from the telemetry payload. Sharing is enabled by default in the demo and can be disabled, which stops new recording and discards unsent data. The seeded dataset contains 30 labelled simulated runs, not measurements from real students.

## Architecture

```mermaid
flowchart TD
    A[Handwritten notebook] --> B{Interpretation}
    B -->|Online| C[Gemini API]
    B -->|Offline| D[Local geometry recogniser]
    C --> E[Validated scene specification]
    D --> E
    E --> F[Deterministic simulation runtimes]
    F --> G[Interactive 3D workshop]
    A --> H[Gemini Live tutor]
    A --> I[Local notebook storage]
    I --> J[QR Beam / WebRTC / File export]
    F --> K[Telemetry outbox]
    K --> L[Tiger Data Class Lab]
```

Validated scene contracts separate AI interpretation from scientific execution. Failed interpretations preserve the last valid model; fixed runtimes prevent arbitrary AI-generated code from controlling the physics.

## Technology stack

| Layer | Technologies |
| --- | --- |
| Frontend | React, TypeScript, Vite, tldraw |
| AI | Gemini API, Gemini Live |
| Scientific computing | RK4 integration, deterministic graph and gear algorithms |
| Spatial computing | Three.js, React Three Fiber, MediaPipe, OpenCASCADE WASM |
| Offline and sharing | Service Workers, IndexedDB, WebRTC, QRCode, jsQR, CompressionStream |
| Security | Auth0, PKCE, JWKS, signed HTTP-only sessions, CSRF protection |
| Analytics | Tiger Data, PostgreSQL |
| Backend and testing | Node.js, Playwright, Node test runner |
| Development | Entire, Git |

**Gemini** powers multimodal interpretation and contextual tutoring. **Auth0** provides secure identity and protected sessions. **Entire** is configured for AI-assisted development checkpoints.

## Quick start

Requires **Node.js 22+** and npm.

```bash
git clone https://github.com/hanishabdulla/hacksheff.git
cd hacksheff/app
npm ci
cp .env.example .env.local
npm run dev
```

Only copy the environment template on a fresh setup; preserve existing local configuration. Open <http://localhost:5173> and choose **My science notebook** for the five editable demonstration lessons. Existing notebooks are preserved.

### Configure connected features

Set `GEMINI_API_KEY` in `app/.env.local` or the server environment. Never expose it through a `VITE_` variable. Local development issues demo sessions only to loopback clients.

Optional integrations:

- **Auth0:** configure `VITE_AUTH0_DOMAIN`, `VITE_AUTH0_CLIENT_ID`, `AUTH0_DOMAIN` and `AUTH0_CLIENT_ID` using the [Auth0 setup guide](docs/AUTH0_SETUP.md). These identifiers are public; no client secret belongs in the SPA.
- **Tiger Data:** configure the server-only `TIGER_DATABASE_URL` with `sslmode=require`, then run `npm run db:check`, `npm run db:migrate` and optionally `npm run db:seed`.

For production and offline testing:

```bash
npm run build
CHALK_DEV=true npm start
```

Open [localhost:4173](http://localhost:4173), wait for **Offline ready**, download any required optional CAD assets and enable Off-Grid mode before disconnecting.

## Engineering and verification

Recorded development milestones include:

- **10/10** consecutive faithful supported live edits on the first attempt.
- **74** verified stabilisation checks and **166/166** passing unit tests at that milestone.
- **222** passing tests at the workspace redesign milestone.
- **9** widget security attack groups tested with no observed unauthorised network egress.
- **40/40** focused guided-lesson tests and recorded disconnected lesson playback.

```bash
npm test
npm run build
npm run test:browser
```

See the [technical audit](FEATURE_AUDIT_POSTFIX.md), [workshop architecture](docs/WORKSHOP_ARCHITECTURE.md) and [guided lesson verification](docs/GUIDED_LESSONS.md) for detailed results. These are recorded milestones, not a fresh certification of every final feature.

## Scope and limitations

Scientific runtimes use simplified, explicit assumptions; local recognition supports bounded sketch families. New unrestricted AI interpretation and live tutoring require connectivity. Offline use requires a prepared installation. Class Lab sharing is enabled by default in the demo and can be disabled; its seeded runs are simulated, not real student measurements. Educational effectiveness and physical-device compatibility require further validation.

---

**The internet made information accessible. Markr aims to make scientific experience accessible — even when the internet is gone.**
