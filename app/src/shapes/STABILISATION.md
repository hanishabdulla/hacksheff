# Declarative notebook visuals

The audit demonstrated that an `allow-scripts` iframe can navigate itself despite resource CSP. The widget path therefore **does not execute model-authored HTML or JavaScript**. CSP and API shims cannot provide that guarantee for arbitrary code.

`widgetSubset.ts` validates a versioned data descriptor. Supported visuals are polynomial graphs/exact derivatives, sine waves, exact binomial distributions, polygon rotation/scaling, bubble-sort steps, ideal RC charging, a conceptual two-gear ratio explorer, and technical illustrations made from bounded line/arrow/circle/rectangle/text primitives. Expressions, URLs, HTML, SVG markup, callbacks and unknown fields are rejected. These are educational visualisations; they do not add a general circuit/contact/rigid-body solver.

`canvasActions.generateWidgetHtml` retains its public name for compatibility but returns serialized descriptor JSON. It uses the shared server-configured `AIClient`, includes the selected crop, validates every response, and permits one corrective attempt with concise validation feedback. `spawn_widget` and `spawn_diagram` use this path; the contextual `spawnDiagramBesideSelection` forces illustration primitives. There is no direct HTML fast path.

`WidgetShapeUtil` passes validated data to the fixed runtime and error/scroll bridge authored in `public/widgets/{runtime-v1.js,bridge-v1.js}`. `scripts/build-widget-programs.mjs` normalizes their exact source bytes, rejects closing script tags and generates client source constants plus SHA256 hashes. Both parent and child CSP authorize only these exact inline programs; neither policy needs `script-src unsafe-inline`. The child has no script resource origins and performs no external runtime fetch, avoiding dependence on opaque-frame service-worker interception or HTTP cache after an offline reload. The sandbox has only `allow-scripts`: no same-origin, forms, popups or downloads.

Model strings enter inert escaped JSON and text/Canvas drawing APIs; they never become HTML, script source, resource URLs or navigation targets. The runtime contains no fetch/XHR/socket/EventSource, workers, dynamic imports, form submission, popup/download or navigation behavior. The normal application bundle carries the reviewed program strings and is cached with the offline app shell. Neither program accesses provider credentials or notebook storage. Generated source, server hash module, public manifest and the generic Vercel CSP must be regenerated together; the generator preserves scoped worker policies.

Existing arbitrary saved HTML is replaced by a clear **Saved visual needs an upgrade** view, without interpolating any payload bytes. Clicking Upgrade may use the bounded descriptor repair path if its saved specification is available; otherwise the card reports an error. The three exact bundled local documents are recognized by byte equality and translated into safe descriptors. Their old script content is not executed. Altered copies do not qualify. Saved external image URLs and SVG data URLs are not rendered; only bounded PNG/JPEG/WebP data images are accepted.

The host verifies iframe `contentWindow` and shape identity before handling error/scroll messages, and bounds error payloads to 400 characters. Runtime repair is attempted once, with the attempted flag persisted on the shape; repeat errors fall back to an explicitly local supported visual or an error card. Repair output passes the same descriptor validator. Control-state messages are accepted only from that shape's iframe and revalidated before storing `meta.widgetState`; saving controls does not reload the running iframe. State restores with its original descriptor source after notebook reload.

Tutor annotations receive `tutorStyle`. Hint mode uses a fixed guiding question, clears answer-bearing arrow labels and uses focus marks; model-generated corrected expressions cannot leak through notes. Explain mode retains direct notes. After tool planning, all distinct targets are located in one multimodal request. Every ID/box validates before any marks are added; the original dispatcher reads a private per-turn snapshot map instead of making sequential grounding calls. Absent/malformed/non-finite/inverted boxes fail clearly, without guessing the page centre. Planning, batch grounding and placement share a 45 second deadline and caller cancellation. `clearAiMarks(editor)` is a deterministic current-page action that preserves student-authored records.

## Checks

From `app/`:

```bash
NODE_ENV=test npx tsx --test src/notebook/widget-subset.test.ts src/notebook/ink-to-interaction.test.ts src/notebook/annotation-grounding.test.ts
# Start a development server separately. Uses mocked providers and real browser/network instrumentation.
CHALK_URL=http://localhost:5186 node scripts/widget-security-smoke.mjs
# Build/start a production server separately; checks CSP and a disconnected saved-widget reload too.
CHALK_URL=http://localhost:4186 PRODUCTION=1 node scripts/widget-security-smoke.mjs
```

The browser script starts a controlled HTTP endpoint and tests saved payloads containing self-navigation, refresh, fetch/XHR/beacon, sockets/EventSource, script/style/font/image/media/frame/object loads, forms, top/parent navigation, popup/download, worker/import and message/storage attacks. It also checks descriptor injection, control persistence/reload, source-bound messages, each supported runtime's controls and one successful/then-exhausted runtime repair. Original tool dispatch is exercised in development; production checks use saved descriptors without development-module imports. Production also verifies disconnected reload and continued control changes through the real service worker. Evidence goes to ignored `app/artifacts/stabilisation-widget-security/` and its `-production` counterpart. Provider fixtures do not establish live recognition quality or physical iPad/Safari behavior.

Changing the fixed runtime/bridge requires rerunning the program/hash generator before tests, development or production builds. Package hooks regenerate these files; direct tooling must run the generator explicitly. The changed application bundle receives its normal build/cache version. Arbitrary generated-code execution is intentionally unsupported; adding a new concept requires a reviewed local runtime capability and descriptor validation, not a sandbox exception.
