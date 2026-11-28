import { useCallback, useEffect, useRef, useState } from 'react'
import { Box, type Editor } from 'tldraw'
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
}

/** Coordinates cloud interpretation; the renderer and solver never depend on network access. */
export function useWorlds(options: Options) {
  const [selection, setSelection] = useState<DiagramSelection | null>(null)
  const [selectionSession, setSelectionSession] = useState(0)
  const [scene, setScene] = useState<WorldScene | null>(null)
  const [open, setOpen] = useState(false)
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
  sceneRef.current = scene
  const openRef = useRef(open)
  openRef.current = open
  const selectionRef = useRef(selection)
  selectionRef.current = selection
  const sourceRef = useRef(sourceLabel)
  sourceRef.current = sourceLabel
  const gate = useRef(new LatestRequestGate())
  const snapshot = useRef<Snapshot | null>(null)
  const held = useRef(false)
  const capturing = useRef(false)
  const recordingToken = useRef(0)
  const finishingRecording = useRef(false)
  const associatedIds = useRef(new Set<string>())
  const inFlight = useRef(false)
  const lastRequest = useRef<{ prompt: string; audio?: { wavBase64: string; durationMs: number } } | null>(null)
  const replay = useRef<typeof lastRequest.current>(null)
  const previousCamera = useRef<{ x: number; y: number; z: number } | null>(null)

  const updateScene = useCallback((value: WorldScene) => {
    const checked = validateScene(value)
    setScene(checked)
    sceneRef.current = checked
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify({ scene: checked, sourceLabel: sourceRef.current }))
      setCanResume(true)
    } catch { /* A full storage quota must not stop a running experiment. */ }
  }, [])

  const showWorld = useCallback(() => {
    if (!previousCamera.current && opts.current.editor) {
      const { x, y, z } = opts.current.editor.getCamera()
      previousCamera.current = { x, y, z }
    }
    setOpen(true)
  }, [])

  const close = useCallback(() => {
    gate.current.cancel()
    inFlight.current = false
    replay.current = null
    setBusy(false)
    setOpen(false)
    setSyncState('Synced')
  }, [])

  useEffect(() => {
    const editor = options.editor
    if (!editor) return
    const timer = window.setTimeout(() => {
      editor.updateViewportScreenBounds(editor.getContainer())
      if (open && selectionRef.current) {
        const { x, y, w, h } = selectionRef.current.bounds
        editor.zoomToBounds(new Box(x, y, w, h), {
          inset: Math.min(150, editor.getViewportScreenBounds().w * .22), animation: { duration: 480 },
        })
      } else if (open) {
        const bounds = editor.getCurrentPageBounds()
        if (bounds) editor.zoomToBounds(bounds, { inset: 88, animation: { duration: 480 } })
      } else if (!open && previousCamera.current) {
        editor.setCamera(previousCamera.current, { animation: { duration: 420 } })
        previousCamera.current = null
      }
    }, 400)
    return () => window.clearTimeout(timer)
  }, [open, options.editor])

  useEffect(() => {
    if (!open || !options.editor) return
    const editor = options.editor
    let timer = 0
    const observer = new ResizeObserver(() => {
      window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        const bounds = selectionRef.current?.bounds
        if (!bounds || editor.inputs.isPointing) return
        editor.updateViewportScreenBounds(editor.getContainer())
        editor.zoomToBounds(bounds, {
          inset: Math.min(150, editor.getViewportScreenBounds().w * .22), animation: { duration: 360 },
        })
      }, 140)
    })
    observer.observe(editor.getContainer())
    return () => { observer.disconnect(); window.clearTimeout(timer) }
  }, [open, options.editor])

  const runPrompt = useCallback(async (prompt: string, audio?: { wavBase64: string; durationMs: number }, updated?: DiagramSelection) => {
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
      setMessage('Add a Gemini key in Settings for handwriting recognition, or open a labelled reference experiment.')
      return
    }
    const request = gate.current.next()
    lastRequest.current = { prompt, audio }
    replay.current = null
    inFlight.current = true
    const originatingPage = current.editor.getCurrentPageId()
    const linked = selected.shapeIds.some(id => associatedIds.current.has(id)) && sourceRef.current === 'Live interpretation'
    setBusy(true)
    setSyncState('Interpreting changes')
    setMessage(audio ? 'Listening to your question and looking at your drawing…' : 'Looking at your selected drawing…')
    try {
      const captured = await captureSelection(current.editor, selected)
      if (!gate.current.isCurrent(request.revision)) return
      const result = await interpretDiagram({
        apiKey: current.apiKey, model: current.model, selection: captured,
        prompt: prompt + (linked ? `\nCurrent measured state in SI units (bounded snapshot, not a video): ${JSON.stringify(snapshot.current)}` : ''),
        audio, previousScene: linked ? sceneRef.current || undefined : undefined,
        tutorStyle: current.tutorStyle, signal: request.signal,
      })
      if (!gate.current.isCurrent(request.revision)) return
      if (current.editor.getCurrentPageId() !== originatingPage) { gate.current.cancel(); setBusy(false); return }
      setSelection(captured)
      selectionRef.current = captured
      setMessage(result.message)
      current.onMessage(result.message)
      if (result.intent === 'clarify') {
        setSyncState('Clarification needed')
        void current.audio()?.speakTextFallback(result.message)
        return
      }
      if (result.scene && (result.intent === 'simulate' || result.intent === 'both')) {
        setSyncState('Updating world')
        sourceRef.current = 'Live interpretation'
        setSourceLabel('Live interpretation')
        const nextScene = linked ? result.scene : { ...result.scene, id: `pendulum-${crypto.randomUUID()}` }
        associatedIds.current = new Set(captured.shapeIds)
        updateScene(nextScene)
        showWorld()
      }
      setSyncState('Synced')
      if (result.intent === 'explain') {
        const tutor = current.session()
        if (tutor) {
          await tutor.sendSelectedPrompt(`Student request: ${prompt || 'Explain the selected diagram.'}\nDiagram interpretation: ${result.message}\nStay in the notebook. Use concise highlights, arrows and notes to explain this selection. Do not spawn widgets.`, captured, linked ? sceneRef.current : null, linked ? snapshot.current : null, request.signal)
        } else {
          void current.audio()?.speakTextFallback(result.message)
        }
      } else if (!updated) {
        void current.audio()?.speakTextFallback(result.message)
      }
    } catch (error) {
      if (!gate.current.isCurrent(request.revision)) return
      setSyncState('Clarification needed')
      setMessage(error instanceof Error ? error.message : 'Could not interpret the drawing. Please try again.')
    } finally {
      if (gate.current.isCurrent(request.revision)) { inFlight.current = false; setBusy(false) }
    }
  }, [showWorld, updateScene])

  // A new stroke invalidates any in-flight result immediately; capture is delayed until ink settles.
  useEffect(() => {
    const initial = selectionRef.current
    if (!options.editor || !initial) return
    const sync = createDiagramSynchronizer(options.editor, initial, (updated) => {
      gate.current.cancel()
      setBusy(false)
      selectionRef.current = updated
      setSelection(updated)
      const pendingReplay = replay.current
      replay.current = null
      if (pendingReplay && updated.shapeIds.length) {
        void runPrompt(pendingReplay.prompt, pendingReplay.audio, updated)
        return
      }
      if (!sceneRef.current || !openRef.current) {
        setSyncState('Synced')
        setMessage(updated.shapeIds.length ? 'Drawing updated. What would you like to explore?' : 'The selected diagram was removed. Draw and circle a new one.')
        return
      }
      if (sourceRef.current !== 'Live interpretation') {
        setSyncState('Reference experiment')
        setMessage('This is a reference world. Add a Gemini key and ask to interpret your drawing to enable live sync.')
        return
      }
      void runPrompt('Update the existing simulation to match the edited selected drawing. Preserve unchanged object identities and parameters. Return simulate, or clarify if the drawing is no longer a supported pendulum.', undefined, updated)
    }, { debounceMs: 1100, onInvalidate: () => {
      if (inFlight.current) replay.current = lastRequest.current
      inFlight.current = false
      gate.current.cancel()
      opts.current.audio()?.stopPlayback()
      setBusy(false)
      setSyncState('Interpreting changes')
    } })
    return () => sync.dispose()
    // Preserve the original lasso envelope across accepted edits and interpreted scenes.
  }, [options.editor, selectionSession, runPrompt])

  useEffect(() => () => gate.current.cancel(), [])

  const recordStart = useCallback(() => {
    if (busy || held.current || finishingRecording.current) return
    const audio = opts.current.audio()
    if (!audio) return
    audio.unlockSync()
    held.current = true
    const token = ++recordingToken.current
    setRecording(true)
    void audio.initMic().then(ok => {
      if (!held.current || token !== recordingToken.current) return
      if (!ok) {
        held.current = false
        setRecording(false)
        setMessage('Microphone unavailable. Use the text field; iPad microphone access needs HTTPS.')
        return
      }
      capturing.current = true
      opts.current.session()?.setContextCapture(true)
      audio.startCapture()
    })
  }, [busy])

  const recordCancel = useCallback(() => {
    ++recordingToken.current
    held.current = false
    setRecording(false)
    if (capturing.current) {
      finishingRecording.current = true
      void opts.current.audio()?.stopCapture().finally(() => { finishingRecording.current = false })
    }
    opts.current.session()?.setContextCapture(false)
    capturing.current = false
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
    void audio.stopCapture().then(recording => {
      if (token !== recordingToken.current) return
      opts.current.session()?.setContextCapture(false)
      if (recording.durationMs < 250) { setBusy(false); setMessage('Hold the microphone while you speak, or type your question.'); return }
      void runPrompt('Interpret the student’s spoken request about the selected diagram.', recording)
    }).finally(() => { finishingRecording.current = false })
  }, [runPrompt])

  const select = useCallback((value: DiagramSelection) => {
    gate.current.cancel()
    inFlight.current = false
    replay.current = null
    recordCancel()
    opts.current.audio()?.stopPlayback()
    setBusy(false)
    setSelection(value)
    selectionRef.current = value
    setSelectionSession(value => value + 1)
    setMessage('')
    setExploring(false)
  }, [recordCancel])

  const reference = useCallback((double = false) => {
    gate.current.cancel()
    inFlight.current = false
    replay.current = null
    associatedIds.current.clear()
    snapshot.current = null
    setBusy(false)
    sourceRef.current = 'Reference experiment · not AI recognition'
    setSourceLabel(sourceRef.current)
    setMessage('A validated reference experiment. Circle your own drawing and connect Gemini for live interpretation.')
    updateScene(createPendulumScene(double))
    setSyncState('Reference experiment')
    showWorld()
  }, [showWorld, updateScene])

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
      setMessage('Playing a saved scene locally. Request a fresh interpretation to reconnect it to your drawing.')
      showWorld()
    } catch { setMessage('The saved scene could not be read. Open a reference experiment.'); setCanResume(false) }
  }, [showWorld, updateScene])

  return { selection, scene, open, exploring, setExploring, recording, busy, syncState, message,
    sourceLabel, canResume, close, select, runPrompt, recordStart, recordEnd, recordCancel, reference,
    resume, updateScene, onSnapshot: useCallback((value: Snapshot) => { snapshot.current = value }, []),
    getSnapshot: () => snapshot.current }
}
