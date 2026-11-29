import { recordEvent } from '../telemetry/outbox'
import { noteAiPrompt } from '../notebook/history/historyCore'
import { useCallback, useEffect, useRef, useState } from 'react'
import { createAIClient } from '../ai/service'
import { recordStage } from '../ai/diagnostics'
import { TutorConversation } from './conversation'
import type { Editor } from 'tldraw'
import {
  annotateLocalMistake,
  annotateSelection,
  selectionText,
  spawnWidgetBesideSelection,
  spawnDiagramBesideSelection,
} from '../ai/canvasActions'
import { isVisualRequest, matchLocalSimulation, mentionsPendulum } from '../notebook/localSimulations'
import type { AudioEngine } from '../ai/audioEngine'
import type { ChalkSession, TutorStyle } from '../ai/geminiSession'
import {
  inferSpatialPresetFromText,
  type SpatialWidgetPreset,
} from '../pearce/spatialPresets'
import type { DiagramSelection } from './contracts'
import type {
  ScientificScene,
  SceneInput,
  SimulationSnapshot,
} from '../simulation/contracts'
import { identifyScene } from '../simulation/scene-reconciliation'
import { recognizeLocalSimulationScene } from '../simulation/localRecognition'
import { normalizeScene } from '../simulation/validation'
import { isNetworkBlocked, isOffGrid } from '../notebook/offGrid'
import { interpretDiagram } from './interpretation'
import { captureSelection } from './selection'
import { createDiagramSynchronizer, LatestRequestGate } from './synchronization'
import { createPendulumScene } from './examples'
const CACHE_KEY = 'chalk-world-v1'
interface Options {
  editor: Editor | null
  apiKey: string
  /** The server holds a Gemini key (/api/gemini), so a browser key is optional. */
  proxyAvailable?: boolean
  model: string
  tutorStyle: TutorStyle
  audio: () => AudioEngine | null
  session: () => ChalkSession | null
  onMessage: (text: string) => void
  onScene?: (scene: ScientificScene, selection: DiagramSelection | null) => void
  onInspect?: (
    selection: DiagramSelection,
    spatial?: SpatialWidgetPreset | null,
    prompt?: string
  ) => void
  onPreparedLaunch?: (selection: DiagramSelection, prompt: string) => Promise<boolean>
  onInterrupt?: () => void
}
/**
 * No API key or offline: spawn a verified local widget for visual requests, or circle a wrong
 * derivative in typed working. Returns the tutor message, or null to fall through to guidance.
 */
function runOffline(
  editor: Editor,
  prompt: string,
  selection: DiagramSelection,
  tutorStyle: TutorStyle,
  model: string
): string | null {
  if (isVisualRequest(prompt)) {
    const local = matchLocalSimulation(prompt, selectionText(editor, selection.shapeIds))
    if (!local) return null
    spawnWidgetBesideSelection(editor, {
      ai: null,
      model,
      selection,
      title: local.title,
      spec: local.summary,
      local,
    })
    return `Opened a local reference ${local.title.toLowerCase()} beside your notes. ${local.summary} Reference defaults may differ from your handwritten values.`
  }
  if (/3D inspection|Pearce/i.test(prompt)) return null
  return annotateLocalMistake(editor, selection.shapeIds, tutorStyle)
}

/** Explicit Explore turns. Persistent attachment synchronization has a separate per-link owner. */
export function useWorlds(options: Options) {
  const [selection, setSelection] = useState<DiagramSelection | null>(null)
  const [selectionSession, setSelectionSession] = useState(0)
  const [scene, setScene] = useState<ScientificScene | null>(null)
  const [exploring, setExploring] = useState(false)
  const [recording, setRecording] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [syncState, setSyncState] = useState('Synced')
  const [sourceLabel, setSourceLabel] = useState('Live interpretation')
  const [canResume, setCanResume] = useState(
    () => !!localStorage.getItem(CACHE_KEY),
  )
  const opts = useRef(options)
  const conversation = useRef(new TutorConversation())
  opts.current = options
  const selected = useRef<DiagramSelection | null>(null)
  const visible = useRef(false)
  const sceneRef = useRef<ScientificScene | null>(null)
  const gate = useRef(new LatestRequestGate())
  const snapshot = useRef<SimulationSnapshot | null>(null)
  const held = useRef(false),
    capturing = useRef(false),
    finishing = useRef(false),
    recordingToken = useRef(0)
  const inFlight = useRef(false)
  const last = useRef<{
    prompt: string
    audio?: { wavBase64: string; durationMs: number }
  } | null>(null)
  const replay = useRef<typeof last.current>(null)

  const updateScene = useCallback((input: SceneInput) => {
    const value = normalizeScene(input)
    sceneRef.current = value
    setScene(value)
    opts.current.onScene?.(value, selected.current)
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify({ scene: value }))
      setCanResume(true)
    } catch {
      /* Quota does not interrupt local physics. */
    }
  }, [])

  const runPrompt = useCallback(
    async (
      prompt: string,
      audio?: { wavBase64: string; durationMs: number },
      updated?: DiagramSelection,
    ) => {
      const selection = updated || selected.current,
        current = opts.current
      if (!selection || !current.editor) return
      noteAiPrompt(prompt, audio ? 'voice' : 'explore')
      if (!selection.shapeIds.length) {
        gate.current.cancel()
        setBusy(false)
        setSyncState('Clarification needed')
        setMessage(
          'The selected content was removed. Select a complete diagram again.',
        )
        return
      }
      if (!audio && current.onPreparedLaunch) {
        try { if (await current.onPreparedLaunch(selection, prompt)) { setBusy(false); setMessage('Prepared local model ready. Open its attachment.'); return } }
        catch (error) { setBusy(false); setMessage(error instanceof Error ? error.message : 'Prepared model unavailable.'); return }
      }
      if (/3D inspection|Pearce/i.test(prompt) && current.onInspect) {
        gate.current.cancel()
        current.onInterrupt?.()
        current.onInspect(selection, null, prompt)
        setBusy(false)
        setSyncState('Synced')
        setMessage('Placed a 3D model beside your notes. Tap it to orbit, slice, or inspect parts.')
        return
      }
      const isOffline = isNetworkBlocked()
      if (isOffline || (!current.apiKey.trim() && !current.proxyAvailable)) {
        setBusy(false)
        const offlineSpatial = inferSpatialPresetFromText(prompt, '', {
          requireExplicitSpatial: true,
        })
        if (offlineSpatial && current.onInspect) {
          gate.current.cancel()
          current.onInterrupt?.()
          current.onInspect(selection, offlineSpatial, prompt)
          const label =
            offlineSpatial.source === 'catalog'
              ? offlineSpatial.title || '3D CAD assembly'
              : '3D diagram solid'
          const reply = `Placed a local Pearce ${label.toLowerCase()} beside your notes. Tap it to orbit, slice, or inspect parts offline.`
          setSyncState('Synced')
          setMessage(reply)
          current.onMessage(reply)
          return
        }
        // Offline local diagram recognition: build a full validated 3D Physics Workshop scene
        // directly from drawn pendulum, spur gear train, or spring-mass ink with zero cloud calls.
        const wantsSimulation =
          /\b(simulat\w*|physics|oscillat\w*|swing|pendulum|gears?|spring|run|animate|interactive)\b/i.test(
            prompt
          )
        if (wantsSimulation) {
          const recognized = recognizeLocalSimulationScene(
            current.editor,
            selection.shapeIds,
            prompt
          )
          if (recognized) {
            gate.current.cancel()
            current.onInterrupt?.()
            setSourceLabel('Local recognition · offline')
            updateScene(recognized.scene)
            setSyncState('Synced')
            setMessage(recognized.summary)
            current.onMessage(recognized.summary)
            return
          }
        }
        // Offline Ink-to-Interaction: verified local widgets and deterministic mistake marks.
        const offline = runOffline(current.editor, prompt, selection, current.tutorStyle, current.model)
        if (offline) {
          setSyncState('Synced')
          setMessage(offline)
          return
        }
        setMessage(
          isOffGrid()
            ? 'Off-Grid mode is active — cloud calls are blocked. Local diagram recognition (pendulum, gears, spring), 3D models, widgets, and cached audio work offline.'
            : isOffline
              ? 'You are offline, so Gemini can’t read this drawing right now. Local diagram recognition, reference worlds, 3D models and items saved offline in the library still work.'
              : 'Connect demo access in Settings to ask about these notes.'
        )
        return
      }
      current.onInterrupt?.()
      const request = gate.current.next(),
        page = current.editor.getCurrentPageId()
      last.current = { prompt, audio }
      replay.current = null
      inFlight.current = true
      setBusy(true)
      setSyncState('Interpreting')
      setMessage(
        audio
          ? 'Listening to your question and looking at your drawing…'
          : 'Looking at your selected drawing…',
      )
      try {
        const captureStarted = performance.now()
        // Explore already exported this exact crop. Reuse it until the source observer
        // invalidates the image, avoiding a second expensive SVG/font export on every question.
        const captured = selection.imageDataUrl ? selection : await captureSelection(current.editor, selection)
        recordStage({ stage: 'capture', ms: performance.now() - captureStarted, outcome: 'ok', count: captured.shapeIds.length })
        if (!gate.current.isCurrent(request.revision)) return
        const matches = current.editor
          .getCurrentPageShapes()
          .filter((s) => s.type === 'attachment' && s.props.scene)
          .map((shape) => {
            if (shape.type !== 'attachment') return null
            try {
              return {
                shape,
                score: JSON.parse(shape.props.sourceIds).filter((id: string) =>
                  captured.shapeIds.includes(id),
                ).length,
              }
            } catch {
              return null
            }
          })
          .filter((x) => x && x.score > 0)
          .sort((a, b) => b!.score - a!.score)
        const linked = matches[0]?.shape
        let previous: ScientificScene | undefined
        if (linked?.type === 'attachment') {
          try {
            const link = linked.meta.chalkLink as
              Record<string, unknown> | undefined
            previous = normalizeScene(
              link?.sourceScene || JSON.parse(linked.props.scene),
            )
          } catch {
            /* A fresh scene can recover a corrupt cache. */
          }
        }
        if (!updated) {
          const topic = /pendulum/i.test(prompt) && /period/i.test(prompt)
            ? 'pendulum-period' : previous?.family === 'pendulum' ? 'pendulum' : undefined
          recordEvent({ kind: 'question', topic })
        }
        const result = await interpretDiagram({
          apiKey: current.apiKey,
          model: current.model,
          selection: captured,
          prompt:
            prompt +
            (previous
              ? `\nCurrent bounded runtime measurements, not a video: ${JSON.stringify(snapshot.current)}`
              : ''),
          audio,
          previousScene: previous,
          tutorStyle: current.tutorStyle,
          signal: request.signal,
          useProxy: !!current.proxyAvailable,
          conversation: conversation.current.read(),
        })
        if (
          !gate.current.isCurrent(request.revision) ||
          current.editor.getCurrentPageId() !== page
        )
          return
        selected.current = captured
        conversation.current.remember(prompt, result.message)
        if (visible.current) setSelection(captured)
        setMessage(result.message)
        current.onMessage(result.message)
        const browserAi = current.proxyAvailable
          ? createAIClient()
          : null
        if (result.intent === 'annotate' || result.intent === 'advise') {
          setSyncState('Marking your notes')
          if (!browserAi) {
            annotateLocalMistake(current.editor, captured.shapeIds, current.tutorStyle)
          } else {
            try {
              const marked = await annotateSelection({
                editor: current.editor,
                ai: browserAi,
                model: current.model,
                selection: captured,
                prompt,
                message: result.message,
                intent: result.intent,
                tutorStyle: current.tutorStyle,
                signal: request.signal,
              })
              if (marked === 0) {
                annotateLocalMistake(current.editor, captured.shapeIds, current.tutorStyle)
              }
            } catch (error) {
              if (request.signal.aborted || !gate.current.isCurrent(request.revision)) throw error
              // Marks are a bonus on top of the spoken reply; use the deterministic checker instead.
              annotateLocalMistake(current.editor, captured.shapeIds, current.tutorStyle)
            }
          }
          if (!gate.current.isCurrent(request.revision)) return
        }
        const notesText = selectionText(current.editor, captured.shapeIds)
        if (result.intent === 'illustrate') {
          spawnDiagramBesideSelection(current.editor, {
            ai: browserAi, model: current.model, selection: captured,
            title: 'Technical illustration',
            spec: `Student request: ${prompt}. Selected notes: ${notesText}. Interpretation: ${result.message}`,
            signal: request.signal,
          })
          setSyncState('Synced')
          return
        }
        // The student's own words name the widget; Gemini's reply (needed for handwritten ink,
        // which has no text) only picks a fallback when it clearly names the topic.
        const ownLocal = matchLocalSimulation(prompt, notesText)
        const nearestLocal =
          ownLocal ||
          matchLocalSimulation(prompt, `${notesText}\n${result.message}`, { minScore: 2 })
        // An explicit "visualise/simulate" still gets its widget when Gemini chose to explain or
        // correct the working first; pendulums and linked worlds keep the validated 3D path.
        const visualAsk =
          !linked &&
          isVisualRequest(prompt) &&
          !mentionsPendulum(`${prompt}\n${notesText}\n${result.message}`)
        if (
          result.intent === 'visualize' ||
          (visualAsk &&
            (['explain', 'advise', 'annotate'].includes(result.intent) ||
              (result.intent === 'clarify' && nearestLocal)))
        ) {
          const title = ownLocal?.title || 'Interactive explorer'
          spawnWidgetBesideSelection(current.editor, {
            ai: browserAi,
            model: current.model,
            selection: captured,
            title,
            spec:
              `Student request: ${JSON.stringify(prompt)}. Tutor reading of the selected notes: ${JSON.stringify(result.message)}.` +
              (notesText ? ` Text in the selection: ${JSON.stringify(notesText)}.` : '') +
              ' Build an interactive simulation of exactly this concept to sit beside the notes.' +
              (nearestLocal ? ` Closest verified reference: ${nearestLocal.summary}` : ''),
            local: nearestLocal,
            signal: request.signal,
          })
          if (result.intent === 'clarify') {
            setMessage(`Building an interactive ${title.toLowerCase()} beside your notes.`)
          }
          setSyncState('Synced')
          return
        }
        if (result.intent === 'inspect') {
          const spatial =
            result.spatial ?? inferSpatialPresetFromText(prompt, '', { forceDiagram: true })
          current.onInspect?.(captured, spatial, prompt)
          setSyncState('Synced')
          return
        }
        if (result.intent === 'clarify') {
          setSyncState('Clarification needed')
          return
        }
        if (
          result.scene &&
          (result.intent === 'simulate' || result.intent === 'both')
        ) {
          const value = normalizeScene(result.scene)
          updateScene(
            identifyScene(
              value,
              previous?.id || `simulation-${crypto.randomUUID()}`,
            ),
          )
          setSourceLabel('Live interpretation')
        }
        setSyncState('Synced')
      } catch (error) {
        if (!gate.current.isCurrent(request.revision)) return
        if (!request.signal.aborted && current.editor.getCurrentPageId() === page) {
          const recognized = /\b(simulat\w*|physics|oscillat\w*|swing|pendulum|gears?|spring|run|animate|interactive)\b/i.test(
            prompt
          )
            ? recognizeLocalSimulationScene(current.editor, selection.shapeIds, prompt)
            : null
          if (recognized) {
            setSourceLabel('Local recognition · offline')
            updateScene(recognized.scene)
            setSyncState('Synced')
            setMessage(recognized.summary)
            current.onMessage(recognized.summary)
            return
          }
          const offline = runOffline(current.editor, prompt, selection, current.tutorStyle, current.model)
          if (offline) {
            setSyncState('Synced')
            setMessage(offline)
            return
          }
        }
        setSyncState('Clarification needed')
        setMessage(
          error instanceof Error
            ? error.message
            : 'Could not interpret the drawing. Please try again.',
        )
      } finally {
        if (gate.current.isCurrent(request.revision)) {
          inFlight.current = false
          setBusy(false)
        }
      }
    },
    [updateScene],
  )

  // Keep an explicit question current while ink settles. Model updates are owned by useAttachmentSync.
  useEffect(() => {
    if (!options.editor || !selected.current) return
    const sync = createDiagramSynchronizer(
      options.editor,
      selected.current,
      (updated) => {
        selected.current = updated
        if (visible.current) setSelection(updated)
        const pending = replay.current
        replay.current = null
        if (pending && updated.shapeIds.length)
          void runPrompt(pending.prompt, pending.audio, updated)
      },
      {
        debounceMs: 1100,
        onInvalidate: () => {
          if (selected.current) selected.current = { ...selected.current, imageDataUrl: '' }
          if (inFlight.current) replay.current = last.current
          inFlight.current = false
          gate.current.cancel()
          setBusy(false)
          opts.current.onInterrupt?.()
        },
      },
    )
    return () => sync.dispose()
  }, [options.editor, selectionSession, runPrompt])
  useEffect(() => () => gate.current.cancel(), [])

  const recordStart = useCallback(() => {
    if (!selected.current || busy || held.current || finishing.current) return
    const audio = opts.current.audio()
    if (!audio) return
    opts.current.onInterrupt?.()
    audio.unlockSync()
    held.current = true
    const token = ++recordingToken.current
    setRecording(true)
    void audio.initMic().then((ok) => {
      if (!held.current || token !== recordingToken.current) return
      if (!ok) {
        held.current = false
        setRecording(false)
        setMessage(
          'Microphone unavailable. Use the text field; iPad microphone access needs HTTPS.',
        )
        return
      }
      capturing.current = true
      opts.current.session()?.setContextCapture(true)
      audio.startCapture()
    })
  }, [busy])
  const recordCancel = useCallback(() => {
    ++recordingToken.current
    if (finishing.current && !inFlight.current) setBusy(false)
    held.current = false
    setRecording(false)
    if (capturing.current) {
      finishing.current = true
      void opts.current
        .audio()
        ?.stopCapture()
        .finally(() => {
          finishing.current = false
        })
    }
    capturing.current = false
    opts.current.session()?.setContextCapture(false)
    opts.current.audio()?.releaseMic()
  }, [])
  const recordEnd = useCallback(() => {
    held.current = false
    setRecording(false)
    const audio = opts.current.audio()
    if (!audio || !capturing.current) {
      ++recordingToken.current
      audio?.releaseMic()
      return
    }
    capturing.current = false
    finishing.current = true
    setBusy(true)
    const token = recordingToken.current
    void audio
      .stopCapture()
      .then((recording) => {
        audio.releaseMic()
        if (token !== recordingToken.current) return
        opts.current.session()?.setContextCapture(false)
        if (recording.durationMs < 250) {
          setBusy(false)
          setMessage('Tap the microphone and speak, or type your question.')
          return
        }
        void runPrompt(
          'Interpret the student’s spoken request about the selected diagram.',
          recording,
        )
      })
      .finally(() => {
        finishing.current = false
      })
  }, [runPrompt])
  const select = useCallback(
    (value: DiagramSelection) => {
      gate.current.cancel()
      recordCancel()
      opts.current.onInterrupt?.()
      inFlight.current = false
      replay.current = null
      selected.current = value
      conversation.current.select(opts.current.editor?.getCurrentPageId() || '', value.shapeIds)
      visible.current = true
      setSelection(value)
      setSelectionSession((n) => n + 1)
      setMessage('')
      setBusy(false)
      setExploring(false)
    },
    [recordCancel],
  )
  const dismiss = useCallback(
    (_clearSource = false) => {
      if (_clearSource) conversation.current.clear()
      gate.current.cancel()
      recordCancel()
      opts.current.onInterrupt?.()
      inFlight.current = false
      replay.current = null
      selected.current = null
      visible.current = false
      setSelection(null)
      setSelectionSession((n) => n + 1)
      setBusy(false)
    },
    [recordCancel],
  )
  useEffect(() => {
    if (!options.editor) return
    const editor = options.editor
    let page = editor.getCurrentPageId()
    return editor.store.listen(() => {
      if (page !== editor.getCurrentPageId()) {
        page = editor.getCurrentPageId()
        dismiss(true)
      }
    })
  }, [options.editor, dismiss])
  const reference = useCallback(
    (double = false) => {
      dismiss()
      setSourceLabel('Reference experiment · not AI recognition')
      updateScene(
        identifyScene(
          normalizeScene({
            ...createPendulumScene(double),
            title: 'Reference pendulum · not AI recognition',
          }),
          `reference-${crypto.randomUUID()}`,
        ),
      )
    },
    [dismiss, updateScene],
  )
  const resume = useCallback(() => {
    dismiss()
    try {
      const saved = JSON.parse(localStorage.getItem(CACHE_KEY) || '{}')
      setSourceLabel('Saved experiment · local playback')
      updateScene(normalizeScene(saved.scene))
    } catch {
      setMessage('The saved experiment could not be read.')
      setCanResume(false)
    }
  }, [dismiss, updateScene])
  /** Replays a world from the offline vault locally; a fresh interpretation reconnects it. */
  const openSaved = useCallback(
    (saved: SceneInput) => {
      dismiss()
      try {
        const checked = normalizeScene(saved)
        setSourceLabel('Saved offline · local playback')
        updateScene(checked)
        setSyncState('Saved locally')
        setMessage('Playing a scene saved on this device. It runs fully offline.')
      } catch {
        setMessage('That saved scene could not be read. Open a reference experiment instead.')
      }
    },
    [dismiss, updateScene]
  )
  return {
    selection,
    scene,
    exploring,
    setExploring,
    recording,
    busy,
    message,
    syncState,
    sourceLabel,
    canResume,
    updateScene,
    runPrompt,
    recordStart,
    recordCancel,
    recordEnd,
    select,
    dismiss,
    reference,
    resume,
    openSaved,
    onSnapshot: useCallback((value: SimulationSnapshot) => {
      snapshot.current = value
    }, []),
    getSnapshot: () => snapshot.current,
  }
}
