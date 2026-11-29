# Chalk pendulum worlds

The current notebook-first shell, attachment persistence, modal viewers and Gemini Live voice are described in [Notebook redesign](NOTEBOOK_REDESIGN.md). The split-screen integration and motion timeline below describe the previous implementation and have been superseded by inline attachments.

The student selects a sketch and asks Chalk to explain it, simulate it, or do both. The selection adapter captures the drawing once. The interpreter returns a message and, when simulation is warranted, initial conditions for a single or double pendulum. Physics and rendering can both work from a hand-authored scene while the interpreter is under development.

## Shared data

[`contracts.ts`](../app/src/worlds/contracts.ts) exports the JSON types used at each handoff. Runtime validation belongs in the consuming specialists.

| Handoff | What the receiver can rely on after validation |
| --- | --- |
| Selection → interpreter, `SelectedDiagram` | Shape IDs, an axis-aligned bounding box in tldraw page coordinates, and the exported image as a complete data URL. Keep the IDs and bounds locally for placement and request tracking. |
| Interpreter → UI, `SceneInterpretationResult` | An intent, confidence in [0, 1], a student-facing message, and a nullable scene. For `explain`, display the explanation. For `clarify`, ask the question. For `simulate` or `both`, require a validated scene before starting physics. For `both`, also present the explanation. |
| Interpreter → physics and renderer, `WorldScene` | Version 1 describes initial conditions. Object IDs identify anchors and bobs. Each connection runs from a support to a bob by ID. Array order has no physical meaning. Record inferred quantities such as an unlabeled length in `assumptions`. |

Positions, radii and link lengths are in metres, masses in kilograms, and time in seconds. Gravity is a magnitude in m/s² acting toward negative y. For the first solver, use the xy plane at z = 0 with +x right and +y up. A page y coordinate increases downward. Convert diagram proportions to a physical scale once during interpretation, using labeled dimensions where available. The renderer applies its own camera scale.

For example, an anchor at `[0, 0, 0]` and a bob at `[0.6, -0.8, 0]` connected by a 1 m rod describe a pendulum released at an angle. A second 1 m link from that bob to another at `[0.6, -1.8, 0]` describes a double pendulum. The graph can represent additional connections, while this version of the solver and renderer accepts only those two chain topologies.

## Existing integration points

| Code at `5c7cc43` | Suggested integration |
| --- | --- |
| [App.tsx](../app/src/App.tsx) mounts the React 19 board, owns the editor and session refs, and registers shape utilities on a persisted tldraw board. | Capture the selection on the initiating action. Let the principal own pending requests, captions, world placement and dismissal. Discard a late completion after the request has been superseded or its board context has gone away. |
| [canvasActions.ts](../app/src/ai/canvasActions.ts) exports all current page IDs clipped to viewport bounds. Its fallback returns a white JPEG on export failure. | In the selection adapter, copy `getSelectedShapeIds()` and `getSelectionPageBounds()` before awaiting `editor.toImage(ids, options)`. Export those IDs with the captured bounds and zero padding so bounds describe the actual crop. Treat an empty selection or failed export as a prompt to select or retry. |
| [geminiSession.ts](../app/src/ai/geminiSession.ts) captures the viewport on orb press and text submission. Live voice streams a JPEG. Turn-based audio and text use `generateContent`. [tools.ts](../app/src/ai/tools.ts) explicitly sends pendulum simulations to `spawn_widget`. | Give a selected-world action one owner before generic tool dispatch. Reuse the session’s Gemini client and detected Flash model for image interpretation. Split the data URL into MIME type and base64 payload for `inlineData`. Configure this call for structured JSON. If voice invokes the action, coordinate Live and turn dispatch so one request starts one world. |
| [WidgetShapeUtil.tsx](../app/src/shapes/WidgetShapeUtil.tsx) displays generated HTML in an iframe or a static diagram image. The current widget retry regenerates HTML. | Render the validated scene with a dedicated app component. Keep the initial scene for reset and the live solver state outside the tldraw undo history. If the principal persists worlds on the board, register a distinct shape utility and validate restored scene versions before playback. |

## Delivery order

```mermaid
flowchart LR
  Baseline[Inspect latest source and baseline build] --> Contracts[Shared scene contracts]
  Contracts --> Physics[Physics and validation]
  Contracts --> Render[3D exhibit]
  Contracts --> Select[Lasso and microphone]
  Contracts --> Interpret[Interpretation and sync]
  Physics --> Integrate[Principal integration]
  Render --> Integrate
  Select --> Integrate
  Interpret --> Integrate
  Integrate --> Review[Independent review]
  Review --> Proof[Fixes, browser verification and build]
```

1. **Architecture** publishes the shared types, units, coordinate convention and sample geometry above.
2. **Four specialists work in parallel** against the same scene and selection contracts.

   | Specialist | Deliverable and checks |
   | --- | --- |
   | Physics | Resolve links by object ID. Require one fixed anchor and one or two reachable bobs in a chain. Reject duplicate IDs, dangling endpoints, cycles and branches. Check finite positions and gravity, positive masses, radii and lengths, and agreement between link lengths and initial separations within a documented tolerance. Define the initial velocity and rope model explicitly, for example release from rest with taut, inextensible links. |
   | Rendering | Draw the two supported chain layouts from scene IDs and sampled physics positions. Exercise both examples with a stationary fixture. Pause or dispose the animation loop when the world closes and verify reset reproduces the initial pose. |
   | Selection | Produce a `SelectedDiagram` from the editor. Check that a nearby unselected stroke stays out of the export and that panning and zooming preserve the selected page bounds. |
   | AI interpretation | Parse the model response as unknown. Check version, required fields, discriminants, finite values and confidence range. Use a clarification result with a focused question when topology or labels are ambiguous. Keep model or transport errors distinguishable from uncertainty about the drawing. |

3. **Principal integration** connects capture, interpretation, physics initialization and the world view. Surface validation failures before playback. Exercise the existing tutor path alongside the selected-world action and verify that a second action supersedes the first cleanly.
4. **Independent QA** runs the production build and exercises both pendulum examples, reordered arrays, malformed model JSON, unsupported graphs, empty selections and off-screen selections. Check that explanation and clarification produce the intended message, simulation starts once, reset restores the original geometry, and dismissal returns control to the board.

## Integrated ownership and request lifecycle

Specialists delivered isolated commits. The principal alone integrated `App.tsx`, `useWorlds.ts`, audio/session changes, dependencies, and the split-screen layout. The original tldraw instance stays mounted. Scene changes reconcile within the same Canvas and solver. Closing reverses the layout and restores the saved notebook camera; the renderer is disposed after its exit completes.

An explicit lasso starts one association session. Its synchronizer persists across interpreted edits, preserving the original admission envelope. Synchronous tldraw shape/binding side effects invalidate old requests inside the mutation transaction; a document-store listener debounces recapture until the pointer is up. Canceled strokes still settle pending work. Each capture, interpretation, annotation request, grounding call, and canvas write respects the current revision. Captures and network calls have bounded deadlines. Selecting unrelated ink starts a fresh physical scene rather than inheriting the previous experiment's motion.

Explore uses the existing AudioEngine but suppresses Gemini Live PCM streaming while its structured turn is being recorded. Completed recordings detach their chunk buffer before yielding; recording tokens prevent a late completion from releasing the next recording's suppression.

## Motion timeline

| Element | Role | Start | Duration | Motion and relationship |
| --- | --- | --- | --- | --- |
| Selected diagram | Lead | Lasso completion | 200 ms | Temporary outline settles; no permanent ink |
| Contextual microphone | Support | Capture completes | 200 ms | Anchored opacity/scale entrance from the drawing |
| Notebook viewport | Lead | World opens | 540 ms | One deliberate layout contraction; editor remains interactive |
| World panel | Support | World opens | 540 ms | Translates from the right, overlapping the contraction |
| Notebook camera | Support | 400 ms | 480 ms | Reframes selected ink while the panel settles; resize observer corrects final framing |
| Added bob/link | Lead | Validated reconciliation | 450 ms | Materializes and extends visually; solver constraints apply atomically |
| 3D camera | Support | Reach grows | ~650 ms | Smoothly widens along the existing orbit direction |
| World close | Lead | Close action | 540 ms | Reverses the panel/viewport relationship; camera restores |

Tool icons, measurements, and routine pen actions do not enter in a stagger. Measurements update directly through DOM refs. Reduced-motion preferences collapse notebook and panel movement; the physical simulation remains explicitly controllable with Pause. Real-device feel and sustained frame rate remain to be checked on the demo iPad.
