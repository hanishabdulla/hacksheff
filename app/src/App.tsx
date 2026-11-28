import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  DefaultColorStyle,
  Tldraw,
  type Editor,
  type TLDefaultColorStyle,
} from 'tldraw'
import {
  Eraser,
  Highlighter,
  Keyboard,
  Mic,
  MousePointer2,
  Pen,
  Send,
  Settings,
  Sparkles,
  Trash2,
  Undo2,
  Volume2,
  X,
  CheckCircle2,
  AlertCircle,
  LassoSelect,
  Orbit,
} from 'lucide-react'
import { WidgetShapeUtil } from './shapes/WidgetShapeUtil'
import { AudioEngine } from './ai/audioEngine'
import {
  ChalkSession,
  detectBestModels,
  type ConnStatus,
  type DetectedModels,
  type OrbState,
  type TutorStyle,
  type VoiceMode,
} from './ai/geminiSession'
import { loadDemoSketch, retryWidgetIfNeeded } from './ai/canvasActions'
import { useWorlds } from './worlds/useWorlds'
import { ExploreOverlay } from './worlds/ExploreOverlay'
import { loadPendulumSketch } from './worlds/demoSketch'
import './worlds/workspace.css'

const WorldPanel = lazy(() => import('./worlds/WorldPanel').then(module => ({ default: module.WorldPanel })))

const STORAGE_KEY = 'chalk_gemini_api_key'
const SHAPE_UTILS = [WidgetShapeUtil]

const INK_COLORS: Array<{ id: TLDefaultColorStyle; hex: string; label: string }> = [
  { id: 'black', hex: '#18181b', label: 'Black' },
  { id: 'blue', hex: '#2563eb', label: 'Blue' },
  { id: 'red', hex: '#dc2626', label: 'Red' },
  { id: 'green', hex: '#16a34a', label: 'Green' },
]

export default function App() {
  const editorRef = useRef<Editor | null>(null)
  const [editor, setEditor] = useState<Editor | null>(null)
  const audioRef = useRef<AudioEngine | null>(null)
  const sessionRef = useRef<ChalkSession | null>(null)

  const [started, setStarted] = useState(false)
  const [apiKey, setApiKey] = useState<string>(
    () => import.meta.env.VITE_GEMINI_API_KEY || localStorage.getItem(STORAGE_KEY) || ''
  )
  const [starting, setStarting] = useState(false)
  const [startError, setStartError] = useState<string | null>(null)

  const [models, setModels] = useState<DetectedModels | null>(null)
  const [voiceMode, setVoiceMode] = useState<VoiceMode>('turn')
  const [tutorStyle, setTutorStyle] = useState<TutorStyle>('explain')

  const [orbState, setOrbState] = useState<OrbState>('idle')
  const [connStatus, setConnStatus] = useState<ConnStatus>('disconnected')
  const [connDetail, setConnDetail] = useState<string>('Not connected')
  const [caption, setCaption] = useState<{ text: string; speaker: 'ai' | 'user' } | null>(null)
  const [audioLevel, setAudioLevel] = useState(0)

  const [activeTool, setActiveTool] = useState<'draw' | 'highlight' | 'eraser' | 'select' | 'explore'>('draw')
  const [activeColor, setActiveColor] = useState<TLDefaultColorStyle>('black')
  const [penModeActive, setPenModeActive] = useState(false)

  const [showTextBar, setShowTextBar] = useState(false)
  const [textDraft, setTextDraft] = useState('')
  const [showSettings, setShowSettings] = useState(false)
  const [showSimMenu, setShowSimMenu] = useState(false)
  const [showWorldMenu, setShowWorldMenu] = useState(false)
  const [logs, setLogs] = useState<string[]>([])
  const [selfTestResult, setSelfTestResult] = useState<string | null>(null)

  const orbPressedRef = useRef(false)

  const addLog = useCallback((msg: string) => {
    const ts = new Date().toLocaleTimeString([], { hour12: false })
    setLogs((prev) => [`[${ts}] ${msg}`, ...prev].slice(0, 30))
  }, [])

  const worlds = useWorlds({ editor, apiKey, model: models?.flashModel || 'gemini-flash-latest',
    tutorStyle, audio: () => {
      if (!audioRef.current) audioRef.current = new AudioEngine()
      return audioRef.current
    }, session: () => sessionRef.current,
    onMessage: text => setCaption({ text, speaker: 'ai' }),
  })
  const [worldMounted, setWorldMounted] = useState(false)
  useEffect(() => {
    if (worlds.open) { setWorldMounted(true); return }
    const timer = window.setTimeout(() => setWorldMounted(false), 560)
    return () => window.clearTimeout(timer)
  }, [worlds.open])

  // Prevent iPad pinch-to-zoom on browser chrome
  useEffect(() => {
    const prevent = (e: Event) => e.preventDefault()
    document.addEventListener('gesturestart', prevent, { passive: false })
    return () => document.removeEventListener('gesturestart', prevent)
  }, [])

  // Listen for widget iframe runtime errors and auto-retry once
  useEffect(() => {
    const onMsg = (ev: MessageEvent) => {
      if (ev.data?.type === 'chalk-widget-error') {
        const { shapeId, error } = ev.data as { shapeId: string; error: string }
        addLog(`Widget error (${shapeId}): ${error} — retrying once`)
        const editor = editorRef.current
        const session = sessionRef.current
        if (editor && session) {
          retryWidgetIfNeeded(editor, session.ai, session.flashModel, shapeId, error)
        }
      }
    }
    window.addEventListener('message', onMsg)
    return () => window.removeEventListener('message', onMsg)
  }, [addLog])

  // Drive Orb scale smoothly from mic RMS (when listening) or output AnalyserNode (when speaking)
  useEffect(() => {
    let raf = 0
    const tick = () => {
      const audio = audioRef.current
      if (audio && orbState === 'speaking') {
        setAudioLevel(audio.getPlaybackLevel())
      } else if (orbState !== 'listening') {
        setAudioLevel(0)
      }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [orbState])

  // Create or rebuild ChalkSession when settings change after start
  const initSession = useCallback(
    async (
      key: string,
      detected: DetectedModels,
      mode: VoiceMode,
      style: TutorStyle
    ) => {
      const editor = editorRef.current
      const audio = audioRef.current
      if (!editor || !audio) return

      sessionRef.current?.disconnect()

      const session = new ChalkSession({
        apiKey: key,
        flashModel: detected.flashModel,
        imageModel: detected.imageModel,
        liveModel: detected.liveModel,
        voiceMode: mode,
        tutorStyle: style,
        editor,
        audio,
        callbacks: {
          onOrbState: setOrbState,
          onConnStatus: (st, detail) => {
            setConnStatus(st)
            if (detail) setConnDetail(detail)
          },
          onCaption: (text, speaker) => setCaption({ text, speaker }),
          onLog: addLog,
        },
      })
      sessionRef.current = session

      if (mode === 'live') {
        await session.connectLiveIfNeeded()
      } else {
        setConnStatus('fallback')
        setConnDetail(`Turn mode · ${detected.flashModel}`)
      }
    },
    [addLog]
  )

  const handleStart = async () => {
    const trimmed = apiKey.trim()
    if (!trimmed) {
      setStartError('Please enter your Gemini API key.')
      return
    }
    setStartError(null)
    setStarting(true)

    // 1. Synchronously unlock AudioContext & SpeechSynthesis inside the tap gesture!
    if (!audioRef.current) {
      audioRef.current = new AudioEngine()
    }
    audioRef.current.unlockSync()
    audioRef.current.onMicRms = (rms) => {
      if (orbPressedRef.current) {
        setAudioLevel(Math.min(1, rms * 8))
      }
    }

    localStorage.setItem(STORAGE_KEY, trimmed)

    // Request screen wake lock on iPad if supported
    try {
      const nav = navigator as unknown as {
        wakeLock?: { request: (type: 'screen') => Promise<unknown> }
      }
      nav.wakeLock?.request('screen').catch(() => {})
    } catch {
      // ignore
    }

    // 2. Initialize mic & detect available Gemini models in parallel
    const [micOk, detected] = await Promise.all([
      audioRef.current.initMic(),
      detectBestModels(trimmed),
    ])

    setModels(detected)
    addLog(`Models detected — Live: ${detected.liveModel || 'none'}, Flash: ${detected.flashModel}`)
    if (!micOk) {
      addLog(`Mic unavailable (${audioRef.current.micError}) — text prompt bar enabled`)
      setShowTextBar(true)
    }

    const initialMode: VoiceMode = voiceMode === 'live' && detected.liveModel ? 'live' : 'turn'
    setVoiceMode(initialMode)
    await initSession(trimmed, detected, initialMode, tutorStyle)

    setStarting(false)
    setStarted(true)
  }

  const handleMount = useCallback((editor: Editor) => {
    editorRef.current = editor
    setEditor(editor)
    editor.setCurrentTool('draw')
    editor.setStyleForNextShapes(DefaultColorStyle, 'black')

    // Auto-enable Apple Pencil pen mode (palm rejection + finger pan/zoom) on first stylus touch
    const container = editor.getContainer()
    const onPointerDown = (e: PointerEvent) => {
      if (e.pointerType === 'pen' && !editor.getInstanceState().isPenMode) {
        editor.updateInstanceState({ isPenMode: true })
        setPenModeActive(true)
      }
    }
    container.addEventListener('pointerdown', onPointerDown, { passive: true })
    return () => container.removeEventListener('pointerdown', onPointerDown)
  }, [])

  const selectTool = (tool: 'draw' | 'highlight' | 'eraser' | 'select' | 'explore') => {
    setActiveTool(tool)
    worlds.setExploring(tool === 'explore')
    editorRef.current?.setCurrentTool(tool === 'explore' ? 'select' : tool)
  }

  const selectColor = (color: TLDefaultColorStyle) => {
    setActiveColor(color)
    const editor = editorRef.current
    if (!editor) return
    editor.setStyleForNextShapes(DefaultColorStyle, color)
    if (activeTool === 'eraser' || activeTool === 'select' || activeTool === 'explore') {
      selectTool('draw')
    }
  }

  const handleOrbPointerDown = (e: React.PointerEvent) => {
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    if (orbPressedRef.current) return
    orbPressedRef.current = true
    if (worlds.selection) { worlds.recordStart(); return }
    sessionRef.current?.onOrbPress()
  }

  const handleOrbPointerUp = (e: React.PointerEvent) => {
    e.preventDefault()
    if (!orbPressedRef.current) return
    orbPressedRef.current = false
    if (worlds.selection) {
      if (e.type === 'pointercancel') worlds.recordCancel()
      else worlds.recordEnd()
      return
    }
    sessionRef.current?.onOrbRelease()
  }

  const handleTextSend = async (e: React.FormEvent) => {
    e.preventDefault()
    const q = textDraft.trim()
    if (!q) return
    setTextDraft('')
    if (worlds.selection) {
      await worlds.runPrompt(q)
    } else if (sessionRef.current) {
      await sessionRef.current.sendTextPrompt(q)
    } else {
      setCaption({ text: 'Add your Gemini key in Settings to connect the tutor.', speaker: 'ai' })
    }
  }

  const handleSwitchMode = async (nextMode: VoiceMode) => {
    setVoiceMode(nextMode)
    if (models && apiKey.trim()) {
      await initSession(apiKey.trim(), models, nextMode, tutorStyle)
    }
  }

  const handleSwitchStyle = async (nextStyle: TutorStyle) => {
    setTutorStyle(nextStyle)
    if (models && apiKey.trim()) {
      await initSession(apiKey.trim(), models, voiceMode, nextStyle)
    }
  }

  const runSelfTest = async () => {
    setSelfTestResult('Running self-test…')
    const parts: string[] = []
    const audio = audioRef.current
    parts.push(audio?.micReady ? 'Mic: OK' : `Mic: ${audio?.micError || 'Off'}`)

    try {
      const detected = await detectBestModels(apiKey.trim())
      parts.push(`Flash: ${detected.flashModel}`)
      parts.push(`Live: ${detected.liveModel || 'None (Turn mode)'}`)
      const res = await sessionRef.current?.ai.models.generateContent({
        model: detected.flashModel,
        contents: 'Reply with OK',
      })
      parts.push(res?.text ? 'API ping: OK' : 'API ping: Empty')
    } catch (err) {
      parts.push(`API error: ${err instanceof Error ? err.message : String(err)}`)
    }
    setSelfTestResult(parts.join(' · '))
  }

  const statusDotColor = useMemo(() => {
    if (connStatus === 'connected') return '#22c55e'
    if (connStatus === 'fallback') return '#3b82f6'
    if (connStatus === 'connecting') return '#f59e0b'
    return '#ef4444'
  }, [connStatus])

  const orbScale =
    orbState === 'listening' || orbState === 'speaking'
      ? 1 + Math.min(0.22, audioLevel * 0.25)
      : 1

  return (
    <div className={`chalk-workspace ${worlds.open ? 'world-is-open' : ''}`} style={{ position: 'relative', width: '100vw', height: '100dvh', overflow: 'hidden' }}>
      {/* Full-bleed local-first tldraw canvas */}
      <div className="chalk-notebook">
      <Tldraw
        hideUi
        persistenceKey="chalk-tutor-v1"
        shapeUtils={SHAPE_UTILS}
        onMount={handleMount}
      />
      {started && editor && <ExploreOverlay
        editor={editor} active={worlds.exploring} selection={worlds.selection}
        onSelection={value => { worlds.select(value); selectTool('draw') }}
        onActiveChange={active => selectTool(active ? 'explore' : 'draw')}
        onPrompt={prompt => void worlds.runPrompt(prompt)}
        onRecordStart={worlds.recordStart} onRecordEnd={worlds.recordEnd}
        onRecordCancel={worlds.recordCancel}
        recording={worlds.recording} busy={worlds.busy} message={worlds.message}
        compact={worlds.open}
      />}
      </div>
      <div className="chalk-world-pane" aria-hidden={!worlds.open} inert={!worlds.open}>
        {worlds.scene && (worlds.open || worldMounted) && <Suspense fallback={<div className="world-materializing"><Orbit size={32}/><span>Building your experiment…</span></div>}>
          <WorldPanel scene={worlds.scene} onClose={worlds.close} onSceneChange={worlds.updateScene}
            onSnapshot={worlds.onSnapshot} sourceLabel={worlds.sourceLabel}
            syncState={worlds.syncState} message={worlds.message}/>
        </Suspense>}
      </div>

      {/* Top-Left Minimal Status Pill */}
      {started && (
        <div
          className="chalk-chrome chalk-topbar"
          style={{
            position: 'fixed',
            top: 'calc(14px + var(--sat))',
            left: 'calc(14px + var(--sal))',
            zIndex: 500,
            display: 'flex',
            alignItems: 'center',
            gap: 8,
          }}
        >
          <button
            onClick={() => setShowSettings(true)}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              padding: '8px 14px',
              borderRadius: 999,
              border: '1px solid rgba(15, 23, 42, 0.08)',
              background: 'rgba(255, 255, 255, 0.88)',
              backdropFilter: 'blur(14px)',
              WebkitBackdropFilter: 'blur(14px)',
              boxShadow: '0 4px 16px rgba(15, 23, 42, 0.08)',
              cursor: 'pointer',
              fontSize: 13,
              fontWeight: 600,
              color: '#0f172a',
            }}
          >
            <span
              style={{
                width: 8,
                height: 8,
                borderRadius: '50%',
                background: statusDotColor,
                boxShadow: `0 0 8px ${statusDotColor}`,
              }}
            />
            <span>Chalk</span>
            <span style={{ fontSize: 11, fontWeight: 500, color: '#64748b' }}>
              {models ? (voiceMode === 'live' ? 'Live' : 'Turn') : 'Local'} · {tutorStyle === 'tutor' ? 'Tutor' : 'Explain'}
            </span>
            {penModeActive && (
              <span
                style={{
                  fontSize: 10,
                  padding: '2px 6px',
                  borderRadius: 999,
                  background: '#ede9fe',
                  color: '#6d28d9',
                }}
              >
                Pencil
              </span>
            )}
            <Settings size={14} color="#64748b" />
          </button>

          <button
            onClick={() => editorRef.current && loadDemoSketch(editorRef.current)}
            title="Load sample calculus mistake sketch"
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              padding: '8px 12px',
              borderRadius: 999,
              border: '1px solid rgba(124, 58, 237, 0.16)',
              background: 'rgba(245, 243, 255, 0.9)',
              backdropFilter: 'blur(14px)',
              cursor: 'pointer',
              fontSize: 12,
              fontWeight: 600,
              color: '#6d28d9',
              boxShadow: '0 4px 14px rgba(124, 58, 237, 0.08)',
            }}
          >
            <Sparkles size={13} />
            Demo Sketch
          </button>

          <div className="chalk-world-menu">
            <button className="world-menu-trigger" onClick={() => setShowWorldMenu(v => !v)} aria-expanded={showWorldMenu}><Orbit size={15}/> Worlds</button>
            {showWorldMenu && <div className="world-menu-content">
              <strong>Sketch → explore → experiment</strong>
              <button onClick={() => { if (editor) loadPendulumSketch(editor); setShowWorldMenu(false) }}>Draw a sample pendulum</button>
              <span>Local reference experiments</span>
              <button onClick={() => { worlds.reference(false); setShowWorldMenu(false) }}>Open single pendulum</button>
              <button onClick={() => { worlds.reference(true); setShowWorldMenu(false) }}>Open double pendulum</button>
              {worlds.canResume && <button onClick={() => { worlds.resume(); setShowWorldMenu(false) }}>Resume saved experiment</button>}
              <small>Reference scenes are not AI recognition.</small>
            </div>}
          </div>

          <div className="legacy-sim-menu" style={{ position: 'relative' }}>
            <button
              onClick={() => setShowSimMenu((v) => !v)}
              title="Spawn an interactive AI simulation"
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                padding: '8px 12px',
                borderRadius: 999,
                border: '1px solid rgba(14, 165, 233, 0.25)',
                background: 'rgba(15, 23, 42, 0.88)',
                backdropFilter: 'blur(14px)',
                cursor: 'pointer',
                fontSize: 12,
                fontWeight: 600,
                color: '#38bdf8',
                boxShadow: '0 4px 14px rgba(15, 23, 42, 0.16)',
              }}
            >
              ⚡ Live Sims
            </button>
            {showSimMenu && (
              <div
                style={{
                  position: 'absolute',
                  top: 40,
                  left: 0,
                  width: 240,
                  background: 'rgba(15, 23, 42, 0.95)',
                  backdropFilter: 'blur(16px)',
                  borderRadius: 14,
                  padding: 6,
                  border: '1px solid rgba(139, 92, 246, 0.3)',
                  boxShadow: '0 16px 40px rgba(15, 23, 42, 0.35)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 4,
                  zIndex: 700,
                }}
              >
                {[
                  {
                    label: 'F-35 Stealth & VTOL Sim',
                    prompt:
                      'Build an interactive F-35 stealth radar deflection and VTOL thrust-vectoring simulation where I can rotate incoming radar beams, toggle VTOL hover nozzle angle, and see live radar cross-section and lift telemetry.',
                  },
                  {
                    label: 'Double Pendulum Chaos',
                    prompt:
                      'Build an interactive double pendulum physics simulation with glowing trails where I can drag the bobs with my finger and adjust gravity and damping sliders.',
                  },
                  {
                    label: 'Gravity Orbit Sandbox',
                    prompt:
                      'Build an interactive 2D planetary gravity orbit sandbox where I can tap/drag to sling new planets into orbit around a star with trails, velocity vectors, and a gravity slider.',
                  },
                  {
                    label: 'Derivative Tangent Explorer',
                    prompt:
                      'Build an interactive calculus graph of f(x) = x^3 - 3x^2 + 2x where I can drag a point along the curve to see the live tangent line, slope value, and derivative curve plotted simultaneously.',
                  },
                ].map((sim) => (
                  <button
                    key={sim.label}
                    onClick={() => {
                      setShowSimMenu(false)
                      sessionRef.current?.sendTextPrompt(sim.prompt)
                    }}
                    style={{
                      textAlign: 'left',
                      padding: '9px 11px',
                      borderRadius: 10,
                      border: 'none',
                      background: 'transparent',
                      color: '#f1f5f9',
                      fontSize: 12.5,
                      fontWeight: 500,
                      cursor: 'pointer',
                    }}
                    onMouseEnter={(e) => {
                      e.currentTarget.style.background = 'rgba(139, 92, 246, 0.22)'
                    }}
                    onMouseLeave={(e) => {
                      e.currentTarget.style.background = 'transparent'
                    }}
                  >
                    {sim.label}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Bottom-Center Minimal Apple-Grade Drawing Pill */}
      {started && (
        <div
          className="chalk-chrome chalk-toolbar"
          style={{
            position: 'fixed',
            bottom: 'calc(20px + var(--sab))',
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 500,
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            padding: '7px 10px',
            borderRadius: 999,
            background: 'rgba(255, 255, 255, 0.92)',
            backdropFilter: 'blur(16px)',
            WebkitBackdropFilter: 'blur(16px)',
            border: '1px solid rgba(15, 23, 42, 0.08)',
            boxShadow: '0 10px 30px rgba(15, 23, 42, 0.12)',
          }}
        >
          {(
            [
              { id: 'draw', icon: Pen, label: 'Pen' },
              { id: 'highlight', icon: Highlighter, label: 'Highlighter' },
              { id: 'eraser', icon: Eraser, label: 'Eraser' },
              { id: 'select', icon: MousePointer2, label: 'Select / Drag' },
              { id: 'explore', icon: LassoSelect, label: 'Explore — circle a diagram' },
            ] as const
          ).map(({ id, icon: Icon, label }) => {
            const active = activeTool === id
            return (
              <button
                key={id}
                onClick={() => selectTool(id)}
                title={label}
                style={{
                  width: 40,
                  height: 40,
                  borderRadius: '50%',
                  border: 'none',
                  background: active ? '#18181b' : 'transparent',
                  color: active ? '#ffffff' : '#334155',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  cursor: 'pointer',
                  transition: 'all 0.15s ease',
                }}
              >
                <Icon size={18} />
              </button>
            )
          })}

          <div style={{ width: 1, height: 22, background: 'rgba(15,23,42,0.1)', margin: '0 2px' }} />

          {INK_COLORS.map((c) => (
            <button
              key={c.id}
              onClick={() => selectColor(c.id)}
              title={c.label}
              style={{
                width: 24,
                height: 24,
                borderRadius: '50%',
                border: activeColor === c.id ? '2.5px solid #7c3aed' : '2px solid #ffffff',
                background: c.hex,
                boxShadow: '0 1px 4px rgba(0,0,0,0.2)',
                cursor: 'pointer',
                transform: activeColor === c.id ? 'scale(1.15)' : 'scale(1)',
                transition: 'transform 0.15s ease',
              }}
            />
          ))}

          <div style={{ width: 1, height: 22, background: 'rgba(15,23,42,0.1)', margin: '0 2px' }} />

          <button
            onClick={() => editorRef.current?.undo()}
            title="Undo"
            style={{
              width: 38,
              height: 38,
              borderRadius: '50%',
              border: 'none',
              background: 'transparent',
              color: '#334155',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: 'pointer',
            }}
          >
            <Undo2 size={18} />
          </button>

          <button
            onClick={() => {
              const ed = editorRef.current
              if (!ed) return
              const ids = [...ed.getCurrentPageShapeIds()]
              if (ids.length) ed.deleteShapes(ids)
            }}
            title="Clear Board"
            style={{
              width: 38,
              height: 38,
              borderRadius: '50%',
              border: 'none',
              background: 'transparent',
              color: '#ef4444',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: 'pointer',
            }}
          >
            <Trash2 size={17} />
          </button>
        </div>
      )}

      {/* Bottom-Right Voice Orb + Live Caption + Optional Text Bar */}
      {started && (
        <div
          className="chalk-chrome chalk-voice-controls"
          style={{
            position: 'fixed',
            bottom: 'calc(44px + var(--sab))',
            right: 'calc(20px + var(--sar))',
            zIndex: 550,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'flex-end',
            gap: 10,
          }}
        >
          {/* Live one-line caption */}
          {caption && (
            <div
              key={caption.text.slice(0, 24)}
              className="caption-pill"
              style={{
                maxWidth: 340,
                padding: '10px 14px',
                borderRadius: 16,
                background:
                  caption.speaker === 'ai'
                    ? 'rgba(15, 23, 42, 0.88)'
                    : 'rgba(255, 255, 255, 0.92)',
                color: caption.speaker === 'ai' ? '#f8fafc' : '#0f172a',
                fontSize: 13.5,
                lineHeight: 1.4,
                fontWeight: 500,
                backdropFilter: 'blur(14px)',
                boxShadow: '0 8px 24px rgba(15, 23, 42, 0.16)',
                border: '1px solid rgba(255,255,255,0.12)',
              }}
            >
              {caption.text}
            </div>
          )}

          {/* Optional quick text input — floating top-center so iPad keyboard never covers it */}
          {showTextBar && (
            <form
              onSubmit={handleTextSend}
              style={{
                position: 'fixed',
                top: 'calc(64px + var(--sat))',
                left: '50%',
                transform: 'translateX(-50%)',
                zIndex: 600,
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                padding: '8px 10px 8px 16px',
                borderRadius: 999,
                background: 'rgba(255, 255, 255, 0.96)',
                backdropFilter: 'blur(16px)',
                WebkitBackdropFilter: 'blur(16px)',
                border: '1.5px solid rgba(124, 58, 237, 0.28)',
                boxShadow: '0 12px 32px rgba(15, 23, 42, 0.16)',
                width: 'min(440px, calc(100vw - 32px))',
              }}
            >
              <input
                value={textDraft}
                onChange={(e) => setTextDraft(e.target.value)}
                placeholder="Ask anything or request a visual (e.g. 'Show me an interactive F-35')…"
                autoFocus
                style={{
                  flex: 1,
                  border: 'none',
                  outline: 'none',
                  background: 'transparent',
                  fontSize: 16,
                  color: '#0f172a',
                }}
              />
              <button
                type="submit"
                style={{
                  width: 36,
                  height: 36,
                  borderRadius: '50%',
                  border: 'none',
                  background: '#7c3aed',
                  color: '#ffffff',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  cursor: 'pointer',
                  flexShrink: 0,
                }}
              >
                <Send size={16} />
              </button>
            </form>
          )}

          {/* Orb + Keyboard Toggle Row */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <button
              onClick={() => setShowTextBar((v) => !v)}
              title="Toggle text input"
              style={{
                width: 40,
                height: 40,
                borderRadius: '50%',
                border: '1px solid rgba(15, 23, 42, 0.08)',
                background: showTextBar ? '#18181b' : 'rgba(255, 255, 255, 0.9)',
                color: showTextBar ? '#ffffff' : '#475569',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
                boxShadow: '0 4px 14px rgba(15, 23, 42, 0.1)',
              }}
            >
              <Keyboard size={17} />
            </button>

            <div style={{ position: 'relative', display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
              <button
                onPointerDown={handleOrbPointerDown}
                onPointerUp={handleOrbPointerUp}
                onPointerCancel={handleOrbPointerUp}
                className={orbState === 'idle' && !worlds.recording ? 'orb-idle' : undefined}
                aria-label="Hold to talk to AI tutor"
                style={{
                  width: 72,
                  height: 72,
                  borderRadius: '50%',
                  border: 'none',
                  cursor: 'pointer',
                  position: 'relative',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  color: '#ffffff',
                  transform: `scale(${orbScale})`,
                  transition: 'transform 0.08s ease-out, background 0.2s ease',
                  background:
                    orbState === 'listening' || worlds.recording
                      ? 'radial-gradient(circle at 30% 30%, #f43f5e, #e11d48 70%)'
                      : orbState === 'speaking'
                        ? 'radial-gradient(circle at 30% 30%, #38bdf8, #6366f1 70%)'
                        : orbState === 'thinking'
                          ? 'radial-gradient(circle at 30% 30%, #a855f7, #4f46e5 70%)'
                          : 'radial-gradient(circle at 30% 30%, #8b5cf6, #4f46e5 75%)',
                  boxShadow:
                    orbState === 'listening'
                      ? '0 0 0 10px rgba(244, 63, 94, 0.22), 0 12px 32px rgba(225, 29, 72, 0.45)'
                      : '0 12px 32px rgba(79, 70, 229, 0.42)',
                }}
              >
                {orbState === 'thinking' && (
                  <span
                    className="orb-thinking-ring"
                    style={{
                      position: 'absolute',
                      inset: -5,
                      borderRadius: '50%',
                      border: '3px solid transparent',
                      borderTopColor: '#7c3aed',
                      borderRightColor: '#38bdf8',
                    }}
                  />
                )}
                {orbState === 'speaking' ? (
                  <Volume2 size={28} />
                ) : (
                  <Mic size={28} />
                )}
              </button>
              <span
                style={{
                  marginTop: 5,
                  fontSize: 10.5,
                  fontWeight: 600,
                  color: '#475569',
                  background: 'rgba(255,255,255,0.85)',
                  padding: '2px 8px',
                  borderRadius: 999,
                  boxShadow: '0 2px 6px rgba(0,0,0,0.06)',
                }}
              >
                {orbState === 'listening' || worlds.recording
                  ? 'Listening…'
                  : orbState === 'thinking'
                    ? 'Looking…'
                    : orbState === 'speaking'
                      ? 'Speaking…'
                      : 'Hold to talk'}
              </span>
            </div>
          </div>
        </div>
      )}

      {/* Full-Screen Tap-to-Start Splash (Unlocks iPad AudioContext + Mic + TTS) */}
      {!started && (
        <div
          className="chalk-chrome"
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 900,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 24,
            background:
              'radial-gradient(circle at 20% 20%, rgba(124,58,237,0.14), transparent 50%), radial-gradient(circle at 80% 80%, rgba(59,130,246,0.14), transparent 50%), rgba(249,250,251,0.92)',
            backdropFilter: 'blur(20px)',
            WebkitBackdropFilter: 'blur(20px)',
          }}
        >
          <div
            style={{
              width: '100%',
              maxWidth: 440,
              background: '#ffffff',
              borderRadius: 28,
              padding: 32,
              boxShadow: '0 24px 60px rgba(15, 23, 42, 0.14)',
              border: '1px solid rgba(15, 23, 42, 0.06)',
              textAlign: 'center',
            }}
          >
            <div
              style={{
                width: 64,
                height: 64,
                borderRadius: 20,
                margin: '0 auto 18px',
                background: 'linear-gradient(135deg, #7c3aed, #2563eb)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: '#ffffff',
                boxShadow: '0 12px 28px rgba(124, 58, 237, 0.35)',
              }}
            >
              <Sparkles size={30} />
            </div>

            <h1 style={{ margin: '0 0 8px', fontSize: 28, fontWeight: 700, color: '#0f172a', letterSpacing: '-0.02em' }}>
              Chalk
            </h1>
            <p style={{ margin: '0 0 22px', fontSize: 15, color: '#475569', lineHeight: 1.5 }}>
              Sketch anything with Apple Pencil. Hold the orb and talk — your AI tutor sees the board, draws back, and spawns live simulations.
            </p>

            <div style={{ textAlign: 'left', marginBottom: 16 }}>
              <label
                style={{
                  display: 'block',
                  fontSize: 12,
                  fontWeight: 600,
                  color: '#475569',
                  marginBottom: 6,
                }}
              >
                Gemini API Key
              </label>
              <input
                type="password"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder="AIza..."
                style={{
                  width: '100%',
                  boxSizing: 'border-box',
                  padding: '12px 14px',
                  borderRadius: 12,
                  border: '1.5px solid #e2e8f0',
                  fontSize: 16,
                  outline: 'none',
                  color: '#0f172a',
                }}
              />
            </div>

            {startError && (
              <div
                style={{
                  marginBottom: 14,
                  padding: '10px 12px',
                  borderRadius: 10,
                  background: '#fef2f2',
                  color: '#b91c1c',
                  fontSize: 13,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                }}
              >
                <AlertCircle size={15} />
                {startError}
              </div>
            )}

            <button
              onClick={handleStart}
              disabled={starting}
              style={{
                width: '100%',
                padding: '14px 20px',
                borderRadius: 14,
                border: 'none',
                background: 'linear-gradient(135deg, #7c3aed, #4f46e5)',
                color: '#ffffff',
                fontSize: 16,
                fontWeight: 600,
                cursor: starting ? 'wait' : 'pointer',
                boxShadow: '0 10px 24px rgba(124, 58, 237, 0.35)',
              }}
            >
              {starting ? 'Unlocking audio & detecting models…' : 'Tap to Start'}
            </button>

            <p style={{ margin: '14px 0 0', fontSize: 11.5, color: '#94a3b8' }}>
              Local-first board · Stored in IndexedDB · iPad + Apple Pencil ready
            </p>
            <button className="open-local-notebook" onClick={() => { setStarted(true); setConnDetail('Local notebook · AI disconnected'); setShowTextBar(false) }}>Open local notebook without a key <span>↗</span></button>
          </div>
        </div>
      )}

      {/* Settings & Pre-Judge Self-Test Drawer */}
      {showSettings && (
        <div
          className="chalk-chrome"
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 800,
            background: 'rgba(15, 23, 42, 0.3)',
            backdropFilter: 'blur(4px)',
            display: 'flex',
            justifyContent: 'flex-start',
          }}
          onClick={() => setShowSettings(false)}
        >
          <div
            style={{
              width: 340,
              maxWidth: '90vw',
              height: '100%',
              background: '#ffffff',
              padding: '24px 20px',
              boxSizing: 'border-box',
              overflowY: 'auto',
              boxShadow: '16px 0 40px rgba(15, 23, 42, 0.16)',
              display: 'flex',
              flexDirection: 'column',
              gap: 18,
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <h2 style={{ margin: 0, fontSize: 18, fontWeight: 700, color: '#0f172a' }}>
                Chalk Controls
              </h2>
              <button
                onClick={() => setShowSettings(false)}
                style={{
                  border: 'none',
                  background: '#f1f5f9',
                  borderRadius: '50%',
                  width: 32,
                  height: 32,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  cursor: 'pointer',
                }}
              >
                <X size={16} />
              </button>
            </div>

            <div style={{ fontSize: 12, color: '#475569', background: '#f8fafc', padding: 12, borderRadius: 12 }}>
              <div style={{ fontWeight: 600, color: '#0f172a', marginBottom: 4 }}>Connection</div>
              <div>{connDetail}</div>
              {models && (
                <div style={{ marginTop: 4, fontSize: 11, color: '#64748b' }}>
                  Flash: {models.flashModel}
                  <br />
                  Diagram: {models.imageModel}
                  <br />
                  Live: {models.liveModel || 'Unavailable on key'}
                </div>
              )}
            </div>

            {/* Voice Engine Toggle */}
            <div>
              <div style={{ fontSize: 12, fontWeight: 600, color: '#475569', marginBottom: 6 }}>
                Voice Engine
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                {(['live', 'turn'] as const).map((m) => (
                  <button
                    key={m}
                    onClick={() => handleSwitchMode(m)}
                    style={{
                      padding: '10px 12px',
                      borderRadius: 10,
                      border: voiceMode === m ? '2px solid #7c3aed' : '1px solid #e2e8f0',
                      background: voiceMode === m ? '#f5f3ff' : '#ffffff',
                      color: voiceMode === m ? '#5b21b6' : '#334155',
                      fontWeight: 600,
                      fontSize: 13,
                      cursor: 'pointer',
                    }}
                  >
                    {m === 'live' ? 'Gemini Live' : 'Turn-Based'}
                  </button>
                ))}
              </div>
            </div>

            {/* Pedagogy Toggle */}
            <div>
              <div style={{ fontSize: 12, fontWeight: 600, color: '#475569', marginBottom: 6 }}>
                Tutoring Style
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                {(['tutor', 'explain'] as const).map((st) => (
                  <button
                    key={st}
                    onClick={() => handleSwitchStyle(st)}
                    style={{
                      padding: '10px 12px',
                      borderRadius: 10,
                      border: tutorStyle === st ? '2px solid #7c3aed' : '1px solid #e2e8f0',
                      background: tutorStyle === st ? '#f5f3ff' : '#ffffff',
                      color: tutorStyle === st ? '#5b21b6' : '#334155',
                      fontWeight: 600,
                      fontSize: 13,
                      cursor: 'pointer',
                    }}
                  >
                    {st === 'tutor' ? 'Socratic Tutor' : 'Direct Explain'}
                  </button>
                ))}
              </div>
            </div>

            {/* Pre-Judge Self-Test */}
            <div>
              <button
                onClick={runSelfTest}
                style={{
                  width: '100%',
                  padding: '10px 14px',
                  borderRadius: 10,
                  border: '1px solid #cbd5e1',
                  background: '#ffffff',
                  fontWeight: 600,
                  fontSize: 13,
                  color: '#0f172a',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 8,
                }}
              >
                <CheckCircle2 size={15} color="#16a34a" />
                Run 5-Second Self-Test
              </button>
              {selfTestResult && (
                <div style={{ marginTop: 8, fontSize: 11.5, color: '#334155', lineHeight: 1.4 }}>
                  {selfTestResult}
                </div>
              )}
            </div>

            {/* API Key update */}
            <div>
              <div style={{ fontSize: 12, fontWeight: 600, color: '#475569', marginBottom: 6 }}>
                Change API Key
              </div>
              <input
                type="password"
                value={apiKey}
                onChange={(e) => {
                  setApiKey(e.target.value)
                  localStorage.setItem(STORAGE_KEY, e.target.value)
                }}
                style={{
                  width: '100%',
                  boxSizing: 'border-box',
                  padding: '8px 10px',
                  borderRadius: 8,
                  border: '1px solid #e2e8f0',
                  fontSize: 16,
                }}
              />
              <button className="world-menu-trigger" style={{ marginTop: 10 }} onClick={() => void handleStart()} disabled={starting || !apiKey.trim()}>
                {starting ? 'Connecting…' : 'Connect tutor with this key'}
              </button>
              {startError && <p role="alert">{startError}</p>}
            </div>

            {/* Activity Log */}
            <div style={{ flex: 1, minHeight: 120 }}>
              <div style={{ fontSize: 12, fontWeight: 600, color: '#475569', marginBottom: 6 }}>
                Recent Activity
              </div>
              <div
                style={{
                  background: '#0f172a',
                  color: '#cbd5e1',
                  borderRadius: 10,
                  padding: 10,
                  fontSize: 11,
                  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                  maxHeight: 200,
                  overflowY: 'auto',
                  lineHeight: 1.5,
                }}
              >
                {logs.length === 0 ? 'No events yet.' : logs.map((l, i) => <div key={i}>{l}</div>)}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
