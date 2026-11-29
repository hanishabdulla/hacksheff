# markr prepared guided lessons

Home provides a dedicated **Five guided lessons** notebook with exactly five editable pages: Pendulum notes, Dijkstra’s algorithm, Gear train, Piston assembly and Two-cylinder engine. New and existing libraries receive this notebook once; deleting it is respected. Other notebooks remain unchanged. Existing documents are never replaced. **Notebook tools and demos → Choose prepared pages** lets you select a subset to add to the current notebook. Home’s **Choose prepared pages → Create notebook with selected pages** creates a separate notebook. The toolbar’s **Add page** always adds a blank page. **Notebook tools and demos → Add or restore five demonstration pages** adds missing lesson identities. An edited lesson offers a new original copy; it never overwrites the edited page.

## Demonstrate

1. Open a lesson page. To choose the annotation colour, open the Ask markr star and select a colour.
2. Hold its microphone, wait for **Recording**, say **“Explain this page to me”**, then release. Cloud transcription is required for spoken activation. Alternatively select **Guided Lesson**, including in Off-Grid mode.
3. The prepared English narration progressively writes/highlights notes, points to authored targets, selects Explore, lassos the source and clicks the actual Simulate/3D controls. It opens the attachment and changes actual local model controls.
4. Pendulum: length1→4m; theoretical small-angle period approximately2.01→4.01s. Gears:120RPM driver,20:40→20:60 teeth; driven speed−60→−40RPM. Dijkstra: B–D5→20 changes the shortest cost10→12; A–C–E and A–C–D–E tie at12, and strict relaxation retains A–C–E. Piston: exploded separation exposes its six joining components. Engine: section depth reveals internal CAD surfaces.
5. **Cancel**, Escape or manual interaction returns control immediately. **Restart** replays narration without duplicating existing marks. Closing the workspace returns to the notebook. Use existing controls, the piston Rebuild quiz and engine tour for further exploration.

Every microphone uses hold-to-talk (mouse/touch/pointer capture or focused Space/Enter). Nothing captures while idle. Release during connection setup cancels acquisition: wait for the Recording feedback before speaking. Notebook and Explore transcribe an utterance before submitting a response, so the universal activation cannot race a second Live answer. Other 3D questions retain their Live context with explicit activity boundaries. Normal questions and unsupported/edited diagrams retain the dynamic Gemini path.

## Local architecture

- `app/src/lessons/pages.ts` owns stable lesson identity/revision; pure `targets.ts` defines authored semantic rectangles and the page layer keeps a content/position fingerprint independent of generated shape IDs. AI ink, model cards and widgets are excluded. Source changes cancel playback and disable prepared recognition.
- `definitions.ts` contains versioned English narration, authored cue fractions and supported drawing/UI actions. `GuidedLessonPlayer.tsx` uses existing LayerDrawing/session ownership, source capture, Explore handlers, attachment opening and validated controls. It waits for real model readiness and verifies the resulting state before narrating results. Targets resolve from page coordinates or current DOM bounds, never fixed viewport pixels.
- `cursor.ts` uses the supplied transparent cursor PNG, responsive page/element anchors and a progressive lasso. `narration.ts` validates script text against the bundled manifest, uses actual media currentTime for authored segment cues and respects voice ownership/cancellation. Captions are segment-level, not claimed provider word alignment. The lesson player closes stale live captions and preserves prepared explanations in the chosen colour’s history.
- `models.ts` warms a single relevant reference on page activation. Pendulum and gears use the existing validated ScientificScene and local RK4/gear runtimes; the six-part piston reuses the existing parametric assembly factory. Engine uses the bundled GLB/manifest. `dijkstra.ts` computes actual relaxations/predecessors; `GraphWorkshop.tsx` supplies step/play/reset/solve and non-negative weight editing. No generated executable lesson code or cloud interpretation runs during prepared playback.
- No default model cards are created before launch. Notebook previews remain transparent. One expanded renderer is active; transient preview renderers dispose their geometry/context. Stable screen labels retain tracking leader endpoints without swinging text. CAD’s default Workshop uses the same #101010 background, tiled surfaces and restrained light palette; other render modes remain.
- `ai/language.ts` supplies a shared English policy appended after role overrides. Shared generation retries clearly non-English prose once; Live transcription monitoring interrupts/retries once. Mathematical symbols, code and proper nouns are preserved. Detection is deliberately conservative rather than a general language classifier.

## Prepared audio and offline use

The repository includes **28 genuine Gemini Live/Aoede PCM24kHz WAV clips**, matching every current script and result. They total approximately31.8MiB and11.6minutes. Manifest entries record text hashes, provider/model, output transcripts, durations and full-segment caption cues. Generation occurred ahead of playback; the demonstration never generates narration on demand.

```bash
cd app
npx tsx scripts/generate-lesson-audio.mjs --dry-run
npx tsx scripts/generate-lesson-audio.mjs             # requires server-side GEMINI_API_KEY
npx tsx scripts/generate-lesson-audio.mjs --lesson engine
```

The utility reads ignored local/server environment securely, skips matching validated clips, bounds each request, retries once and updates the manifest incrementally. No provider key enters the client. If a clip is missing, playback explicitly identifies local English device speech or captions with Continue; it never silently calls a cloud narrator.

Production PWA installation caches all narration URLs, the engine model/manifest and required lazy chunks/fonts. Wait for **Offline ready**, then enable Off-Grid. Prepared lessons and local experiments remain usable after a disconnected reload. Static WAV caching is independent of the16MiB ordinary speech-history cache. Live recognition, unscripted questions and new AI interpretations still need connectivity. Development mode has no service worker by default; production offline behaviour is the supported complete-package path.

## Focused verification

From `app/`:

```bash
npm run build
npx tsx --test src/lessons/lessons.test.ts src/ai/service.test.ts src/pearce/gestureEngine.test.ts src/pearce/live3dSession.test.ts src/simulation/visual.test.ts src/notebook/offline-vault.test.ts
BASE_URL=http://localhost:5188 node scripts/guided-lessons-smoke.mjs
BASE_URL=http://localhost:5188 node scripts/push-to-talk-smoke.mjs
BASE_URL=http://localhost:4188 node scripts/guided-offline-smoke.mjs
```

Route smoke uses actual browser UI/models with accelerated real media playback and checks source preservation, selected colours, progressive ink and computed state. PTT smoke mocks token/Live/transcription transport while using native browser microphone/AudioWorklet APIs with a synthetic device; it is not live recognition or physical microphone evidence. Bundled narration was generated with the real provider and validated separately. No physical iPad, Safari, webcam or human listening test is claimed. CAD inspection is not engine dynamics; gear torque/contact are not simulated. Unverified engine part mappings remain identified as hypotheses.

Final recorded evidence: production build and **40/40 focused tests** passed. All five browser routes completed across targeted runs (the consolidated report retains fixture failures rather than claiming an uninterrupted run); Restart preserved attachment identity and avoided duplicate marks. The production disconnected engine route passed with **28 cached WAVs**,16 lazy chunks, actual Section0.42 and subsequent manual wheel navigation. See local ignored evidence `app/artifacts/guided-lessons/route-summary.json`, `VERIFICATION.md`, `offline/result.json` and `app/artifacts/guided/ptt/result.json`. The engine preview PNG is rendered from the existing Khronos CC-BY4.0 bundled engine; catalogue attribution is retained.
