import { useCallback, useEffect, useRef, useState } from 'react'
import { GoogleGenAI } from '@google/genai'
import { type Editor } from 'tldraw'
import {
  annotateLocalMistake,
  annotateSelection,
  selectionText,
  spawnWidgetBesideSelection,
} from '../ai/canvasActions'
import { isVisualRequest, matchLocalSimulation, mentionsPendulum } from '../notebook/localSimulations'
import type { AudioEngine } from '../ai/audioEngine'
import type { ChalkSession, TutorStyle } from '../ai/geminiSession'
import type { DiagramSelection, WorldScene } from './contracts'
import { interpretDiagram } from './interpretation'
import { captureSelection } from './selection'
import { createDiagramSynchronizer, LatestRequestGate } from './synchronization'
import { validateScene } from './validation'
import { createPendulumScene } from './examples'
import type { PendulumRuntime } from './physics'

const CACHE_KEY = 'chalk-world-v1'
type Snapshot = ReturnType<PendulumRuntime['snapshot']>
interface Options {
  editor: Editor | null
  apiKey: string
  model: string
  tutorStyle: TutorStyle
  audio: () => AudioEngine | null
  session: () => ChalkSession | null
  onMessage: (text: string) => void
  onScene?: (scene: WorldScene, selection: DiagramSelection | null) => void
  onInspect?: (selection: DiagramSelection) => void
  onInterrupt?: () => void
}

/**
 * No API key: spawn a verified local widget for visual requests, or circle a wrong derivative in
 * typed working. Returns the tutor message, or null to fall through to the "add a key" guidance.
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
    return `Opened a verified offline ${local.title.toLowerCase()} beside your notes. ${local.summary}`
  }
  if (/3D inspection|Pearce/i.test(prompt)) return null
  return annotateLocalMistake(editor, selection.shapeIds, tutorStyle)
}

/** Coordinates cloud interpretation; the renderer and solver never depend on network access. */
export function useWorlds(options: Options) {
  const [selection, setSelection] = useState<DiagramSelection | null>(null)
  const [selectionSession, setSelectionSession] = useState(0)
  const [scene, setScene] = useState<WorldScene | null>(null)
  const [exploring, setExploring] = useState(false)
  const [recording, setRecording] = useState(false)
  const [busy, setBusy] = useState(false)
  const [syncState, setSyncState] = useState('Synced')
  const [message, setMessage] = useState('')
  const [sourceLabel, setSourceLabel] = useState('Live interpretation')
  const [canResume, setCanResume] = useState(() => !!localStorage.getItem(CACHE_KEY))
  const opts = useRef(options)
  opts.current = options
  const sceneRef = useRef(scene)
  const selectionVisible = useRef(false)
  const selectionRef = useRef(selection)
  const sourceRef = useRef(sourceLabel)
  const gate = useRef(new LatestRequestGate())
  const snapshot = useRef<Snapshot | null>(null)
  const held = useRef(false)
  const capturing = useRef(false)
  const recordingToken = useRef(0)
  const finishingRecording = useRef(false)
  const associatedIds = useRef(new Set<string>())
  const inFlight = useRef(false)
  const lastRequest = useRef<{
    prompt: string
    audio?: { wavBase64: string; durationMs: number }
  } | null>(null)
  const replay = useRef<typeof lastRequest.current>(null)

  const updateScene = useCallback((value: WorldScene) => {
    const checked = validateScene(value)
    setScene(checked)
    sceneRef.current = checked
    opts.current.onScene?.(checked, selectionRef.current)
    try {
      localStorage.setItem(
        CACHE_KEY,
        JSON.stringify({ scene: checked, sourceLabel: sourceRef.current })
      )
      setCanResume(true)
    } catch {
      /* A full storage quota must not stop a running experiment. */
    }
  }, [])

  const runPrompt = useCallback(
    async (
      prompt: string,
      audio?: { wavBase64: string; durationMs: number },
      updated?: DiagramSelection
    ) => {
      const selected = updated || selectionRef.current
      const current = opts.current
      if (!selected || !current.editor) return
      if (!selected.shapeIds.length) {
        gate.current.cancel()
        setBusy(false)
        setSyncState('Clarification needed')
        setMessage('The selected diagram was removed. Draw a pendulum and circle it again.')
        return
      }
      if (!current.apiKey.trim()) {
        setBusy(false)
        // Offline Ink-to-Interaction: verified local widgets and deterministic mistake marks.
        const offline = runOffline(current.editor, prompt, selected, current.tutorStyle, current.model)
        if (offline) {
          setSyncState('Synced')
          setMessage(offline)
          return
        }
        setMessage(
          'Add your Gemini key in Settings to ask about these notes. The library also has a labelled local reference pendulum.'
        )
        return
      }
      current.onInterrupt?.()
      const request = gate.current.next()
      lastRequest.current = { prompt, audio }
      replay.current = null
      inFlight.current = true
      const originatingPage = current.editor.getCurrentPageId()
      const linked =
        selected.shapeIds.some((id) => associatedIds.current.has(id)) &&
        sourceRef.current === 'Live interpretation'
      setBusy(true)
      setSyncState('Interpreting changes')
      setMessage(
        audio
          ? 'Listening to your question and looking at your drawing…'
          : 'Looking at your selected drawing…'
      )
      try {
        const captured = await captureSelection(current.editor, selected)
        if (!gate.current.isCurrent(request.revision)) return
        const result = await interpretDiagram({
          apiKey: current.apiKey,
          model: current.model,
          selection: captured,
          prompt:
            prompt +
            (linked
              ? `\nCurrent measured state in SI units (bounded snapshot, not a video): ${JSON.stringify(snapshot.current)}`
              : ''),
          audio,
          previousScene: linked ? sceneRef.current || undefined : undefined,
          tutorStyle: current.tutorStyle,
          signal: request.signal,
        })
        if (!gate.current.isCurrent(request.revision)) return
        if (current.editor.getCurrentPageId() !== originatingPage) {
          gate.current.cancel()
          setBusy(false)
          return
        }
        if (selectionVisible.current) setSelection(captured)
        selectionRef.current = captured
        setMessage(result.message)
        current.onMessage(result.message)
        if (result.intent === 'annotate' && current.session()) {
          await current
            .session()!
            .sendSelectedPrompt(
              prompt,
              captured,
              linked ? sceneRef.current : null,
              snapshot.current,
              request.signal
            )
        } else if (result.intent === 'annotate' || result.intent === 'advise') {
          setSyncState('Marking your notes')
          try {
            const marked = await annotateSelection({
              editor: current.editor,
              ai: new GoogleGenAI({ apiKey: current.apiKey, httpOptions: { apiVersion: 'v1beta' } }),
              model: current.model,
              selection: captured,
              prompt,
              message: result.message,
              intent: result.intent,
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
          if (!gate.current.isCurrent(request.revision)) return
        }
        const notesText = selectionText(current.editor, captured.shapeIds)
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
            ai: new GoogleGenAI({ apiKey: current.apiKey, httpOptions: { apiVersion: 'v1beta' } }),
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
          current.onInspect?.(captured)
          setSyncState('Synced')
          return
        }
        if (result.intent === 'clarify') {
          setSyncState('Clarification needed')

          return
        }
        if (result.scene && (result.intent === 'simulate' || result.intent === 'both')) {
          setSyncState('Updating world')
          sourceRef.current = 'Live interpretation'
          setSourceLabel('Live interpretation')
          const nextScene = linked
            ? result.scene
            : { ...result.scene, id: `pendulum-${crypto.randomUUID()}` }
          associatedIds.current = new Set(captured.shapeIds)
          updateScene(nextScene)
        }
        setSyncState('Synced')
      } catch (error) {
        if (!gate.current.isCurrent(request.revision)) return
        if (!request.signal.aborted && current.editor.getCurrentPageId() === originatingPage) {
          const offline = runOffline(current.editor, prompt, selected, current.tutorStyle, current.model)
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
            : 'Could not interpret the drawing. Please try again.'
        )
      } finally {
        if (gate.current.isCurrent(request.revision)) {
          inFlight.current = false
          setBusy(false)
        }
      }
    },
    [updateScene]
  )

  // A new stroke invalidates any in-flight result immediately; capture is delayed until ink settles.
  useEffect(() => {
    const initial = selectionRef.current
    if (!options.editor || !initial) return
    const sync = createDiagramSynchronizer(
      options.editor,
      initial,
      (updated) => {
        gate.current.cancel()
        setBusy(false)
        selectionRef.current = updated
        if (selectionVisible.current) setSelection(updated)
        const pendingReplay = replay.current
        replay.current = null
        if (pendingReplay && updated.shapeIds.length) {
          void runPrompt(pendingReplay.prompt, pendingReplay.audio, updated)
          return
        }
        if (!sceneRef.current) {
          setSyncState('Synced')
          setMessage(
            updated.shapeIds.length
              ? 'Drawing updated. What would you like to explore?'
              : 'The selected diagram was removed. Draw and circle a new one.'
          )
          return
        }
        if (sourceRef.current !== 'Live interpretation') {
          setSyncState('Reference experiment')
          setMessage(
            'This is a reference world. Add a Gemini key and ask to interpret your drawing to enable live sync.'
          )
          return
        }
        void runPrompt(
          'Update the existing simulation to match the edited selected drawing. Preserve unchanged object identities and parameters. Return simulate, or clarify if the drawing is no longer a supported pendulum.',
          undefined,
          updated
        )
      },
      {
        debounceMs: 1100,
        onInvalidate: () => {
          if (inFlight.current) replay.current = lastRequest.current
          inFlight.current = false
          gate.current.cancel()
          opts.current.audio()?.stopPlayback()
          opts.current.onInterrupt?.()
          setBusy(false)
          setSyncState('Interpreting changes')
        },
      }
    )
    return () => sync.dispose()
    // Preserve the original lasso envelope across accepted edits and interpreted scenes.
  }, [options.editor, selectionSession, runPrompt])

  useEffect(() => () => gate.current.cancel(), [])

  const recordStart = useCallback(() => {
    if (busy || held.current || finishingRecording.current) return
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
          'Microphone unavailable. Use the text field; iPad microphone access needs HTTPS.'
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
    if (finishingRecording.current && !inFlight.current) setBusy(false)
    held.current = false
    setRecording(false)
    if (capturing.current) {
      finishingRecording.current = true
      void opts.current
        .audio()
        ?.stopCapture()
        .finally(() => {
          finishingRecording.current = false
        })
    }
    opts.current.session()?.setContextCapture(false)
    capturing.current = false
    opts.current.audio()?.releaseMic()
  }, [])

  const recordEnd = useCallback(() => {
    held.current = false
    setRecording(false)
    const audio = opts.current.audio()
    if (!audio || !capturing.current) return
    capturing.current = false
    const token = recordingToken.current
    finishingRecording.current = true
    setBusy(true)
    void audio
      .stopCapture()
      .then((recording) => {
        audio.releaseMic()
        if (token !== recordingToken.current) return
        opts.current.session()?.setContextCapture(false)
        if (recording.durationMs < 250) {
          setBusy(false)
          setMessage('Hold the microphone while you speak, or type your question.')
          return
        }
        void runPrompt(
          'Interpret the student’s spoken request about the selected diagram.',
          recording
        )
      })
      .finally(() => {
        finishingRecording.current = false
      })
  }, [runPrompt])

  const select = useCallback(
    (value: DiagramSelection) => {
      gate.current.cancel()
      inFlight.current = false
      replay.current = null
      recordCancel()
      opts.current.audio()?.stopPlayback()
      opts.current.onInterrupt?.()
      setBusy(false)
      // Reconnect a saved attachment to its source; an unrelated selection must not update the previous model.
      const match = opts.current.editor?.getCurrentPageShapes().find((shape) => {
        if (shape.type !== 'attachment' || !shape.props.scene) return false
        try {
          return JSON.parse(shape.props.sourceIds).some((id: string) => value.shapeIds.includes(id))
        } catch {
          return false
        }
      })
      associatedIds.current.clear()
      sceneRef.current = null
      if (match?.type === 'attachment') {
        try {
          sceneRef.current = validateScene(JSON.parse(match.props.scene))
          associatedIds.current = new Set(JSON.parse(match.props.sourceIds))
          sourceRef.current = 'Live interpretation'
          setScene(sceneRef.current)
        } catch {
          /* Fresh interpretation remains available. */
        }
      }
      selectionVisible.current = true
      setSelection(value)
      selectionRef.current = value
      setSelectionSession((value) => value + 1)
      setMessage('')
      setExploring(false)
    },
    [recordCancel]
  )

  const reference = useCallback(
    (double = false) => {
      gate.current.cancel()
      inFlight.current = false
      replay.current = null
      associatedIds.current.clear()
      snapshot.current = null
      setBusy(false)
      sourceRef.current = 'Reference experiment · not AI recognition'
      setSourceLabel(sourceRef.current)
      setMessage(
        'A validated reference experiment. Circle your own drawing and connect Gemini for live interpretation.'
      )
      updateScene({
        ...createPendulumScene(double),
        id: `reference-${crypto.randomUUID()}`,
        title: 'Reference pendulum · not AI recognition',
      })
      setSyncState('Reference experiment')
    },
    [updateScene]
  )

  const resume = useCallback(() => {
    gate.current.cancel()
    inFlight.current = false
    replay.current = null
    associatedIds.current.clear()
    snapshot.current = null
    try {
      const saved = JSON.parse(localStorage.getItem(CACHE_KEY) || '{}')
      sourceRef.current = 'Saved experiment · local playback'
      setSourceLabel(sourceRef.current)
      updateScene(validateScene(saved.scene))
      setSyncState('Saved locally')
      setMessage(
        'Playing a saved scene locally. Request a fresh interpretation to reconnect it to your drawing.'
      )
    } catch {
      setMessage('The saved scene could not be read. Open a reference experiment.')
      setCanResume(false)
    }
  }, [updateScene])

  const dismiss = useCallback(
    (clearSource = false) => {
      gate.current.cancel()
      recordCancel()
      inFlight.current = false
      replay.current = null
      opts.current.onInterrupt?.()
      setBusy(false)
      setSelection(null)
      selectionVisible.current = false
      if (clearSource || !associatedIds.current.size) {
        selectionRef.current = null
        associatedIds.current.clear()
        sceneRef.current = null
        setSelectionSession((v) => v + 1)
      }
    },
    [recordCancel]
  )
  useEffect(() => {
    const editor = options.editor
    if (!editor) return
    let page = editor.getCurrentPageId()
    return editor.store.listen(() => {
      if (page !== editor.getCurrentPageId()) {
        page = editor.getCurrentPageId()
        dismiss(true)
      }
    })
  }, [options.editor, dismiss])

  return {
    dismiss,
    selection,
    scene,
    exploring,
    setExploring,
    recording,
    busy,
    syncState,
    message,
    sourceLabel,
    canResume,
    select,
    runPrompt,
    recordStart,
    recordEnd,
    recordCancel,
    reference,
    resume,
    updateScene,
    onSnapshot: useCallback((value: Snapshot) => {
      snapshot.current = value
    }, []),
    getSnapshot: () => snapshot.current,
  }
}
