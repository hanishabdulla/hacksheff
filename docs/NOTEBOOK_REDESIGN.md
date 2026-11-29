# Notebook redesign implementation

Implemented on `feature/chalk-notebook`, branched from fetched `85aef71`. The original working tree was clean; fetching found no newer feature implementation. No reset, push, main merge, or Pearce repository changes were performed. Work was implemented by the primary agent without delegation.

## Architecture

The original tldraw editor and `chalk-tutor-v1` local store remain the notebook's source of truth. The new shell supplies two compact toolbar rows, optional real page thumbnails, search and paper framing. Samples are editable tldraw text/line/geometry records added only on explicit selection. An empty initial page is reused; pages containing existing notes are never replaced.

Attachments are first-class `attachment` shapes. Their parent record supplies page identity and tldraw supplies position, rotation, dimensions, lock state, undo and persistence. Typed properties contain attachment mode, preview, validated serialized physical scene, source IDs, status and pending asset requests. Programmatic model updates preserve pinning through `ignoreShapeLock`. Attachment records do not count as authored physics when the source synchronizer collects new strokes.

`placeAttachment` tries right, below, left and above, then scans bounded page whitespace. All authored shape bounds and other attachments are obstacles. Failure is explicit. Static simulation previews use one disposable alpha WebGL renderer, faithfully render only scene objects/links and dispose geometry/materials/context afterward. No per-attachment live Canvas exists. Inspection source previews use transparent exports until Pearce can provide actual generated models.

The existing supported-scene validator, RK4 solver and stable-ID reconciliation are retained. The expanded scene removes the invented museum gantry, floor, pillars and plinth. A small fixed ceiling support, rods/ropes and source-coloured bobs are the only model geometry. R3F and the scene renderer are lazy-loaded. Viewer bounds animate from and back to the attachment using transforms; the editor remains mounted. The simulator retains up to 12 runtimes in memory while closed. Parameter changes refresh the static preview; structural source changes remain authoritative.

The contextual lasso still uses tldraw page coordinates, geometry intersection and clipped capture. Thin horizontal swipes provide temporary text-region selection. A small context control replaces the large prompt. Voice starts only after an explicit microphone tap. Selection never requests microphone access or starts recording; the old automatic-listening preference is ignored. Typed input remains available. Silence detection is adjustable, permits natural pauses, stops after 30 seconds or 10 seconds without speech, and does not rearm from speaker output. Tokens invalidate stale microphone acquisition; late streams are stopped. Page changes, dismissal and backgrounding cancel recording and responses. A linked diagram can continue updating after its visible selection is dismissed; saved source IDs reconnect after reselection.

Gemini supplies structured multimodal intent and validated scene data. The compact pipeline supports explanation, advice, correction suggestions, simulation, inspection, modification clarification and unsupported-system clarification. Gemini Live native audio supplies speech throughout the notebook and both 3D workspaces, using server-issued ephemeral tokens.

## Server and voice

The Gemini credential lives only in ignored server configuration. `server/liveToken.mjs` authenticates the demo session and issues a single-use short-lived Live token; Vite, Node production and Vercel share the endpoint. The permanent key never enters the browser. The shared Live session cleans up its socket, microphone, audio and annotation jobs on dismissal or workspace changes.

The shared Gemini Live session streams native PCM audio through AudioEngine. Prepared explanations are read faithfully in microphone-free Live sessions, with streamed transcription captions. Replay/mute/dismiss are explicit; failures preserve written text. Ask Chalk adds independent page/colour conversations with progressive vector annotations. See the current [README](../README.md#ask-chalk--layers).

## Pearce boundary

No Pearce source was cloned or modified. Inspection opens `https://pearce.cydev.cfd` in an iframe with loading/error/timeout UI and an always-available external link. A live request returned HTTP 200 without CSP/X-Frame-Options restrictions; an actual Chrome iframe loaded with title `PEARCE — Spatial 3D CAD` and no console errors. Cross-origin iframe load events cannot prove the remote application's own model readiness, so the UI does not claim successful model delivery.

`ModelAssetRequest` is a versioned pending request containing destination, MIME-typed data URLs and names. Uploading saves it locally and labels generation/merging pending. No undocumented postMessage protocol, upload API or component merger is assumed. The teammate needs to provide model IDs/assets, generation/upload API, trusted postMessage origins and a readiness/error handshake before transfer can be implemented.

## Visual inspection

No Goodnotes screenshot was present in the supplied attachment; fidelity was assessed against the written brief. Inspected comparison points: full-width #465675 navigation and centred notebook title; compact second toolbar; #FFFEFA paper with restrained shadow; editable handwritten notes rather than cards; neutral workspace and unobtrusive page rail; transparent attachments and no split-screen; tablet portrait/landscape spacing. Context controls were changed to avoid all page ink, and attachment controls were made independent of notebook zoom. The earlier pin label failed because tldraw memoizes content using props/meta rather than lock state; a direct reactive subscription fixes it.

## Validation and material limits

The baseline was 37 passing unit tests and a passing production build. **Final validation:** `npm test` passed 47/47; `npm run build` passed (existing large-bundle warnings); `npm run test:browser` passed; `git diff --check` passed. Browser evidence covers 1440×1000 desktop, 820×1180 portrait and 1180×820 landscape, including an assertion that portrait fitting uses the current resized viewport. Emulated touch long-press, all three upload routes and adding an image to a pinned model passed. Source and bundle scans found no supplied credential. New tests cover collision-free placement, filled-page failure, microphone/VAD timing and late permission cancellation, provider caption timing, semantic inspection/modification intents, thin text selection and the server proxy boundary. Browser screenshots and interaction tests use Chrome with synthetic microphone input and mocked cloud responses. Screenshots are under ignored `app/artifacts/browser/`.

Historical provider-specific speech verification was superseded by the Gemini Live migration. It does not validate the current Live path. No physical iPad/Pencil/Safari claim is made.

The latest associated source is synchronized in an active session; this is not a background interpreter for every attachment on every page. Reselect a saved source to reconnect after reload. Model velocities are retained only in memory while the app is open. Gemini still uses the existing browser-key architecture. Legacy widget/tool modules are preserved, but the new compact pipeline displays correction suggestions as text instead of executing the broader legacy generation/tool flow. There is no service worker. Actual image-to-3D generation and component merging await Pearce.

## Paper bounds, vertical scrolling and explicit microphone

The notebook now uses native vertical scrolling with a sticky, persistent tldraw editor and a horizontally locked camera. Adjacent pages display shared static exports from their actual saved shapes, then become editable as they enter the active viewport. Sidebar thumbnails reuse the same preview cache. Existing tldraw page IDs, shapes and IndexedDB data are retained. Scroll position drives page selection and camera projection; no lateral camera pan is applied. Focus/scrollIntoView cannot silently navigate the sticky editor, and viewer focus restoration preserves native scroll position.

A capture guard ignores writing that starts in the workspace gutter, completes a stroke at a clamped paper-edge point if the pointer leaves the sheet, and blocks continuation until the next press. The live shape layer is additionally clipped to the paper rectangle. Touch input scrolls the notebook; explicit attachment controls and Explore keep their own gestures. The settings toggle and permission-triggered automatic recording path were removed.

`notebook-scroll-smoke.mjs` verifies gutter rejection, edge-crossing ink, wheel scrolling to adjacent real pages in both directions, fixed horizontal alignment, explicit microphone consent even with a legacy enabled preference and granted permission, emulated finger scrolling over notes, and palm contact during an active Pencil stroke. A new stroke also works immediately after an edge-clipped stroke. The original browser suite now taps the microphone explicitly and continues to exercise the existing simulation, attachment and upload paths. Physical iPad testing remains outstanding.
