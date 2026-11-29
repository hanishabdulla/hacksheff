# CHALK scientific workshop

The notebook remains the editing surface. Explore captures a selected diagram; the attachment is a transparent static preview; expanding it mounts the black tiled workshop. Neither selection nor expansion starts the microphone. The workshop is a visual reference and introduces no collision surfaces.

## Interpretation and validation

`app/src/worlds/interpretation.ts` sends Gemini the cropped source, relevant labels, student request/audio and previous source scene. `simulation/interpretation-schema.ts` supplies a structured v2 response schema and the supported runtime capabilities. Gemini chooses the family, authored geometry, connections, controls and educational content; it does not choose arbitrary code or a keyword-matched demonstration.

`ScientificScene` in `simulation/contracts.ts` contains stable scene/object IDs, family, gravity, objects, connections, parameters, measurements, annotations and assumptions. Positions and dimensions are SI metres with +Y up. Gear radius is pitch radius. Meaningful source colours are preserved; support structures, decorative apparatus and inferred connectivity must not be invented. Missing depth/dimensions belong in assumptions. Unclear or unsupported topology should produce clarification.

`validation.ts` rejects malformed scenes, invalid references, non-finite values, unsupported fields and physically incompatible topology. `parameters.ts` binds each descriptor to an allowlisted target/property/control/unit/range. Descriptors must agree with their actual source values. Read-only measurements cannot become arbitrary editable controls, and expressions are never evaluated. Every interpretation is validated before it replaces a saved scene.

Existing v1 pendulum records are accepted by `normalizeScene`. It copies and validates the record, projects saved poses onto their declared link lengths where necessary, and adds conservative descriptors/annotations. Opening an old notebook does not destructively rewrite all saved scenes.

## Runtime boundary and supported physics

`runtime.ts` exposes `createSimulationRuntime`, a family registry and the common operations `step`, `snapshot`, `setPaused`, `setSpeed`, `reset`, `reconcile`, `setParameter`, `dragObject` and `releaseObject`. Snapshots contain object positions, angular displacements and runtime-calculated measurement values. Three.js renders these values; React does not integrate physics each frame.

| Family | Implemented model | Supported controls | Limits |
| --- | --- | --- | --- |
| Pendulum | Existing fixed-step RK4 single/double solver, retained through an adapter | Gravity, bob mass, link length, initial angle | One fixed support; one/two point masses; massless rigid/taut links; planar, frictionless motion |
| Gears | Deterministic ideal no-slip external spur-gear kinematics | Driver RPM, direction, drive enabled, supported tooth counts | Up to eight coplanar gears; acyclic meshes; one prescribed-speed driver per connected component; matching module and touching pitch circles |
| Spring | RK4 vertical Hooke-law spring with gravity and linear viscous damping | Gravity, mass, stiffness, damping, rest length, initial displacement | One anchor, spring and mass; displacement/energy measured relative to static equilibrium |

Gear tooth edits preserve module, change pitch radius and reposition connected centres along their authored edge directions; the complete result must validate before applying. Driven RPM and signed ratios come from tooth counts. This is not torque, inertia, elastic-tooth or contact-force simulation. Gear snapshots contain integrated angular offsets; shared geometry supplies the initial tooth phase exactly once.

No family implements collisions. There is no molecular dynamics runtime, circuit solver or general rigid-body engine. Native Pearce CAD inspection, local contour extrusion/revolution and STEP/GLB assemblies are separate from scientific simulation; they do not imply molecular dynamics or an additional physical solver. Explicit local reference scenes in `examples.ts` are labelled references, not handwriting recognition.

## Source links, edits and persistence

`associations.ts` stores `meta.chalkLink` on each tldraw attachment: version, page ID, current/original source bounds, original source IDs, last source scene/fingerprint and manual parameter overrides. The attachment also stores the validated scene and current source IDs. IndexedDB persists this with the notebook. Previously saved AI attachments can restore links from their source IDs; deliberately local reference scenes do not become live AI sources.

`useAttachmentSync.ts` restores independent observers without requiring an active Explore selection. By default it observes up to eight links on the active page, queues at most two interpretations concurrently, and waits approximately 1.1 seconds after drawing settles. Source tracking detects connected additions, erasures and changed labels within a bounded source region; attachment shapes and AI annotations are excluded. Unrelated strokes should not expand the model's source indefinitely.

Each link has a request revision/abort gate. New edits, page changes and attachment deletion invalidate obsolete work; out-of-order responses cannot overwrite the latest model. Invalid scenes, ambiguous interpretations and network failures preserve the previous valid attachment and expose a discreet status/error. A missing credential pauses cloud updates while retaining local use.

`scene-reconciliation.ts` restores stable IDs before applying a changed scene. The runtime retains unaffected state where topology permits. The renderer updates meshes by identity rather than rebuilding its renderer. Attachment position and pinning remain independent of source geometry.

The previous **source** scene is kept separately from UI-adjusted values. `mergeUserParameters` reapplies an override only when the corresponding incoming source property is unchanged; an explicitly changed source property wins. Removed bindings and newly invalid values are discarded. Saved overrides survive reload, but running velocities and camera poses are memory-only, not persistent physics checkpoints.

## Shared rendering and interaction

`model-geometry.ts` builds only authored objects/connections with shared PBR geometry/materials. `notebook/preview.ts` uses the same model graph for a one-shot alpha image, without the workshop floor/background; notebook attachments do not each keep a live WebGL canvas. The expanded workshop adds restrained lighting and black tiled surfaces in 3D space. Graph reconciliation animates additions/removals and disposes unused GPU resources.

The workshop uses an orthographic camera for stable scientific scale. Empty-space drag orbits; wheel/trackpad zoom is bounded relative to model size; right-button drag pans. Touch uses one-finger orbit and two-finger pinch/pan. Object drags capture the pointer, disable orbit and release on completion, cancellation or lost capture. Modal gestures are isolated from notebook/browser scrolling. Parameter panels are outside the viewport gesture surface.

Bounds determine the initial target, clipping and zoom limits. Parameter updates preserve orientation. Only meaningful newly added bounds that fall outside the current view request a smooth fit, and user interaction cancels it. Front, Side, Isometric and Reset View are explicit actions. Camera state and up to twelve runtime instances are retained while navigating/closing within the session; there is currently no perspective toggle.

Annotations project actual object/connection/world anchors into screen space. Their arrows retain exact targets while label bodies drift subtly; layout avoids model bounds, overlaps and off-screen labels where possible. Priority limits clutter. Values come from runtime measurement IDs, not repeated AI calls. The single visibility toggle hides all labels; tapping one uses the shared Gemini Live/subtitle tutor. Reduced motion suppresses floating movement. `app/public/fonts/Caveat.ttf` is bundled locally with its [SIL OFL 1.1 notice](../app/public/fonts/Caveat-OFL.txt).

## Cloud and integration boundaries

Once loaded/generated, local physics, rendering and supported parameter edits require no continuing Gemini connection. Fresh recognition and live source reinterpretation require Gemini; new speech requires the Gemini Live connection with server-issued ephemeral tokens; the native Pearce workspace uses locally bundled CAD assets and conversion after the app is loaded. The production service worker caches the shell, hashed chunks, local font and trusted widget scripts. Optional CAD/WASM/hand-tracking assets cache when used. It does not cache API traffic or perform offline AI inference. Gemini generation and Live token issuance use signed-demo-session/CSRF protected server endpoints; browser provider credentials are not part of the production flow.

Pearce inspection, PNG/JPEG/WebP upload and typed asset requests remain separate from the scientific runtime. The native Pearce panel receives stored source crops, catalog references and uploaded assets, and writes preview/asset updates to the same attachment by ID. It loads lazily alongside the workshop; CAD component positioning does not alter validated scientific runtime topology.

## Demo and verification

1. Start the app and open the sample notebook; connect demo access in Settings if prompted. Use Explore to circle the complete pendulum, then tap the microphone or type a simulation request.
2. Expand the transparent attachment. Drag the bob, use camera presets, pause/reset, open parameters/measurements and tap an annotation.
3. Close it and draw a second connected rod/bob. Wait for sync, then reopen the revised model.
4. On the engineering page, circle the gear pair and choose **Simulate**. Adjust driver RPM; add a third visibly meshing gear and observe the live update. Reload to check automatic association restoration.
5. Use **3D** separately to open the native Pearce CAD inspection workspace. For a credential-free local physics demo, use **chalk → Reference pendulum · local**.

From `app/`:

```bash
npm test
npm run build
# In a separate terminal: npm run dev (port 5173)
npm run test:browser
node scripts/workshop-smoke.mjs
```

Unit tests cover validation, parameter bindings, RK4 behavior, gear topology/ratios/reconciliation, springs, source associations and request ordering. Browser scripts use mocked Gemini/TTS responses; synthetic microphone capture and browser pointer/viewport checks do not establish real recognition or physical iPad/Safari testing. The workshop script saves desktop and emulated tablet screenshots under ignored `app/artifacts/browser/`. Run real Gemini checks separately with `GEMINI_KEY_FILE=/path/to/private/key npx tsx scripts/live-workshop-check.ts`; the optional `LIVE_FAMILIES=pendulum,gears` filter controls the two labelled PNG probes. It stores only diagram/result artifacts in the ignored artifacts folder. Real Gemini v1beta recognition produced validated v2 scenes for both families in this pass; this is not broad handwriting benchmarking. Historical buffered-speech evidence predates the Gemini Live migration and does not verify current voice playback.

The transport schema deliberately omits nested array count limits because Flash rejected their combined grammar as too many serving states. Local validation still enforces all bounded arrays, tuple sizes, field bindings and physical constraints. Structured interpretation has a bounded 45-second deadline and preserves the last valid model on failure. Initial-angle descriptor differences up to 0.1° caused by rounded coordinates are canonicalized to the actual geometry; meaningful angle contradictions and other quantity mismatches are rejected. The existing notebook report is [NOTEBOOK_REDESIGN.md](NOTEBOOK_REDESIGN.md).

## Post-audit stabilisation

The original audit is preserved at [FEATURE_AUDIT.md](../FEATURE_AUDIT.md); see [postfix evidence](../FEATURE_AUDIT_POSTFIX.md). Source capture now excludes generated attachments/widgets even when legacy metadata lacks an AI flag. Transport annotations require a physical anchor; strict local validation remains authoritative. Interpretation sends one corrective attempt with field-level validation feedback and the original crop, preserving last-good output on failure. Diagnostics retain only bounded stage timings/counts.

The association manager supports server credentials and defers dirty jobs offline; reconnect/demo-session availability resumes them without reselection. Contextual question history is ephemeral, scoped to page and overlapping source IDs, capped at eight turns, cleared on page/session change and never included in background source updates. Tutor policy applies to speech and board marks; deterministic Clear AI marks only touches AI-authored shapes on the current page.

Numeric explanation tokens reference validated `{parameter:ID}` or `{measurement:ID}` bindings; rendered text and speech read actual current values. Legacy numerical prose is conservatively replaced by current authored facts rather than speculative text substitution. No formulas are evaluated from model text.

CAD is a separate domain with [versioned component state](../app/src/pearce/STABILISATION.md); scientific destinations reject CAD asset writes. Conceptual widgets use a [restricted declarative runtime](../app/src/shapes/STABILISATION.md), with no model-authored executable HTML/JS. The [shared AI service](../app/server/STABILISATION.md) defines deployment protection, current allowlisted model fallback and quota limits.
