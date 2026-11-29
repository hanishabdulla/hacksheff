# CAD persistence stabilisation

CAD inspection keeps the existing Pearce renderer, pointer/camera controls, local conversion and notebook presentation. Scientific simulation attachments remain a separate destination.

## Integration with main 124caca

The new parametric/vector-lift pipeline shares `PearceSavedAsset` with persisted image IDs. Parametric assemblies hydrate their appended image components before applying `chalkCadState`; the source crop itself is not added as a duplicate solid. Save View increments the asset revision, and background Gemini refinement refuses to replace an assembly with saved manual state. Parametric AI generation uses the authenticated shared service, including CSRF and cancellation, rather than a separate browser provider client.

`PARAMETRIC_BASE=1` runs the existing CAD persistence browser gate with a validated local parametric base and appended contour components. Its output is isolated under `artifacts/stabilisation/cad-persistence-parametric/`. This fixture tests rendering/persistence integration, not live AI recognition. The drag check finds an unobscured raycast hit before dispatching real pointer events, and reopening reads the saved attachment title so renamed parametric assemblies remain testable.

The combined build passed 175 unit tests, TypeScript, the production build, the complete notebook/workshop browser suite and emulated iPad interactions. The production parametric persistence gate passed actual disconnected reload, component transforms/additions/removals, STEP/IGES/GLB offline reopening and OCCT worker recreation, with no page or CSP errors. Fresh provider calls were not used for this merge; earlier live-provider evidence below remains historical.

## Persistent interface

`attachment.meta.chalkCadState` is a version-1 JSON-only `CadAssemblyState` (`persistence.ts`). No required tldraw shape props were added, so existing notebooks need no destructive schema migration. An absent or invalid state leaves saved source assets available and uses the existing view defaults.

The state records stable component IDs, source hierarchy parent IDs, base positions, quaternion rotations, scales, visibility, pull offsets/targets, explosion offsets and removal tombstones. It also records the displayed assembly pose/scale, render style, interaction mode, section plane current/target, explosion current/target, selected part and isolation ID. Source hierarchy relationships are preserved by the imported asset; the editor does not offer arbitrary reparenting or CAD constraints and does not invent them.

Source assets remain in `attachment.props.assets`. New image/CAD assets receive persistent UUIDs; legacy images get a deterministic content/name/index identity. Base components use source ID plus deterministic imported hierarchy paths. The renderer's numeric part IDs remain session-local UI identifiers; persistence never relies on them. Imported CAD files and associated GLTF sidecars are stored as data URLs and restored through the existing local loaders. Bundled catalog records retain their catalog ID.

Hydration loads the base asset and all saved components first. It then applies the validated saved state once by stable ID, restores removals/settings, and refreshes the UI. A later appended source asset absent from the old state keeps its own initial transform. Saving again includes it. Re-rendering `Viewer` after Save View does not rehydrate or overwrite an active session.

Save View writes the transparent current PNG, source records, title and state to the attachment. The notebook card and reopening therefore use the same saved assembly. Local 2D-to-3D additions/replacements persist their actual input raster and conversion settings rather than tracing the rendered thumbnail on reload.

## Upload boundary

`isCadAttachment(shape)` accepts only inspection attachments with no scientific scene. `appendCadAssetRequest(editor, id, request)` checks that predicate before conversion or writes, validates supported image assets, performs local geometry conversion, checks the destination again, then appends identified source records. Its result reports successfully added component count. Both the selector and programmatic boundary reject scientific destinations.

Conversion failures keep the upload dialog open with an error and do not append a success record. Rehydration failures surface a viewer error instead of silently skipping components. New conversion remains local; no semantic AI reconstruction is claimed.

## Verification

- `NODE_ENV=test npx tsx --test src/pearce/persistence.test.ts`: 4 tests passed. Covers actual Three.js component transform/visibility/parent-ID round trips, matching without overwriting a later addition, schema/version/malformed-state rejection, section state, legacy/explicit asset IDs, and direct API scientific-destination refusal without writes.
- `npx tsc -b`: passed after integration.
- `BASE_URL=http://localhost:5173 node scripts/cad-persistence-smoke.mjs`: passed. Three actual locally converted components, RX/RY/RZ and scale, real canvas pull, visibility, blueprint/section/explode, preview replacement, offline reopening and a fourth component preserving earlier edits, IndexedDB reload, filtered/programmatic scientific refusal, invalid blank-image error with no mutation. No uncaught page errors. Development-server reload required connectivity; this run does not claim disconnected reload.
- `BASE_URL=http://localhost:5187 node scripts/cad-persistence-smoke.mjs`: passed on the stable server, including removal tombstone persistence after another close/reopen. The same local/offline/source-destination checks passed without uncaught page errors.
- `BASE_URL=http://localhost:4186 EXPECT_OFFLINE_RELOAD=1 node scripts/cad-persistence-smoke.mjs`: first production pass succeeded with an actual disconnected reload, offline component additions/reopening, removals and no uncaught page errors. Evidence is preserved under `cad-persistence-production-first-pass/`.
- The initial extended production probe discovered blocked external tldraw CDN assets and trusted OCCT Embind glue requiring dynamic execution. Root fixed local asset URLs and scoped `unsafe-eval` to the local OCCT worker response; the application CSP remains strict. Fresh rerun logged zero CSP violations and zero page errors. STEP displayed 4 parts/160 B-Rep faces and IGES displayed 1 part/213 faces, both reopened offline. GLB reached its expected 5 parts and offline reopening before a software-GPU screenshot timed out; that failed capture is preserved under `cad-persistence-csp-fixed-screenshot-timeout/` and is not a hardware performance result.
- A separate browser probe with no WebGL viewport proved new OCCT workers parse both STEP (160 B-Rep faces) and IGES (213 faces) after an actual disconnected page reload. `cad-persistence-worker-final/result.json` records `offlineNavigator:true`, success for both newly created workers, no CSP violations and no page errors. The worker exposes 18 raw STEP mesh records; Pearce groups these into 4 displayed parts.
- Final desktop, tablet portrait/landscape and a drawer-closed user-zoomed portrait were visually inspected. Controls remain readable; existing portrait header horizontal overflow remains. The deliberately pulled/exploded view can require manual zoom on a narrow viewport. No camera/visual redesign was introduced.
- Catalog/import load errors now persist as an accessible alert rather than being overwritten by per-frame status. Further heavy captures were paused while root ran live AI export tests, because concurrent software rendering caused bounded screenshot/action timeouts. Final combined gates are coordinated by root.

Browser artifacts are ignored under `app/artifacts/stabilisation/cad-persistence/`. The browser helper supports `BASE_URL` and `EXPECT_OFFLINE_RELOAD=1`; the latter requires a production service worker and fails rather than silently switching the reload online.

Optional live inspection follow-up: `BASE_URL=http://localhost:5187 node scripts/live-cad-inspection-smoke.mjs` passed first attempt in a fresh profile without a browser API key. Six synthetic handwritten-style flange outline strokes were selected through Explore. Actual server Gemini returned HTTP 200, `intent:inspect`, explicit `spatial.source:diagram` and `convertMode:extrude`, with no catalog ID. The saved inspection attachment retained all six source IDs and the PNG crop; Pearce generated one local solid with 5 holes and 5,916 vertices. TTS returned 200; no uncaught page errors. Evidence: `artifacts/stabilisation/live-cad-inspection/2026-11-29T00-01-16-588Z/`. This proves live AI inspection routing plus local contour conversion on synthetic input, not general semantic 3D reconstruction.

Physical iPad/Safari/Apple Pencil/webcam hand tracking were not tested. Imported hierarchy IDs are stable for unchanged source files, not across an unrelated file replacing its topology. Huge files remain subject to browser-local storage/memory limits.
