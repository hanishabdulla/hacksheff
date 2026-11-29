import { AccountControl } from './auth/AccountControl'
import { ACCOUNT_RETURN_EVENT } from './auth/config'
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import {
  Box,
  createShapeId,
  DefaultColorStyle,
  PageRecordType,
  useValue,
  renderPlaintextFromRichText,
  type Editor,
  type TLPageId,
} from 'tldraw'
import {
  BookOpen,
  Sigma,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  FilePlus2,
  LayoutGrid,
  Search,
  Settings,
  Volume2,
  VolumeX,
  RotateCcw,
  X,
  Expand,
  Check,
  FlaskConical,
  WifiOff,
  Boxes,
  Sparkles,
  Share2,
  Download,
  Upload as UploadIcon,
  Plane,
} from 'lucide-react'
import { AI_MODELS, createAIClient, ensureDemoSession, getDemoSession, type DemoSession, subscribeDemoSession } from './ai/service'
import { getPageShapes } from './notebook/layers/sessions'
import { AskChalk } from './notebook/layers/AskChalk'
import { claimVoice } from './ai/voiceFocus'
import { AudioEngine } from './ai/audioEngine'
import { withAbort } from './ai/cancellation'
import { insertDerivativeDemo, occupiedRects, retryWidgetIfNeeded, clearAiMarks } from './ai/canvasActions'
import { readWidgetMessage, WIDGET_ERROR_MESSAGE } from './shapes/widgetSecurity'
import { PAPER, placeAttachment } from './notebook/placement'
import { useWorlds } from './worlds/useWorlds'
import { ExploreOverlay } from './worlds/ExploreOverlay'
import { type AttachmentOpenDetail } from './notebook/AttachmentShape'
import {
  addAttachment,
  addCadCatalogAttachment,
  addSketch3DAttachment,
  updateAttachmentScene,
} from './notebook/attachments'
import {
  buildPartQuestionPrompt,
  explainPartLocally,
  type PartQuestionContext,
  type SpatialWidgetPreset,
} from './pearce/spatialPresets'
import { useAttachmentSync } from './simulation/useAttachmentSync'
import { interpretDiagram } from './worlds/interpretation'
import { NotebookViewport } from './notebook/NotebookViewport'
import { usePagePreviews } from './notebook/usePagePreviews'
import { Toolbar, type NotebookTool } from './notebook/Toolbar'
import { Pages } from './notebook/Pages'
import {
  addCadPistonDemoPage,
  addDijkstraNotePage,
  createSampleNotebook,
  fitPage,
} from './notebook/sample'
import { TutorVoice, SilenceDetector } from './notebook/voice'
import { Viewer } from './notebook/Viewer'
import { Upload, readImage, type UploadedImage } from './notebook/Upload'
import type { DiagramSelection } from './worlds/contracts'
import type { ScientificScene } from './simulation/contracts'
import {
  listVaultEntries,
  removeVaultEntry,
  saveVaultEntry,
  VAULT_CHANGE_EVENT,
  type VaultEntry,
} from './notebook/offlineVault'
import { useOfflineStatus } from './notebook/serviceWorker'
import { OFFLINE_STATUS_LABEL, type OfflineStatus } from './notebook/offlinePolicy'
import { isNetworkBlocked, useOffGrid } from './notebook/offGrid'
import {
  AUDIO_CACHE_CHANGE_EVENT,
  listCachedAudioExplanations,
  type CachedAudioEntry,
} from './notebook/audioCache'
import {
  downloadPortableNotebook,
  exportPortableNotebook,
  importPortableNotebook,
  parsePortableNotebook,
} from './notebook/portableNotebook'
import './notebook/notebook.css'
import { ClassLab, LabStatus } from './telemetry/ClassLab'
import { labSharingEnabled, recordEvent, setLabSharing, startLabSync, subscribeLab } from './telemetry/outbox'

const MODEL = AI_MODELS.flash
type VoiceState = 'idle' | 'processing' | 'speaking' | 'text' | 'error'
export default function App() {
  const [editor, setEditor] = useState<Editor | null>(null)
  const editorRef = useRef(editor)
  editorRef.current = editor
  const previews = usePagePreviews(editor)
  const [tool, setTool] = useState<NotebookTool>('draw')
  const [askOpen, setAskOpen] = useState(false)
  const [sidebar, setSidebar] = useState(false)
  const [settings, setSettings] = useState(false)
  const [accountReturnRevision, setAccountReturnRevision] = useState(0)
  useEffect(() => {
    const sync = () => setAccountReturnRevision(v => v + 1)
    window.addEventListener(ACCOUNT_RETURN_EVENT, sync)
    return () => window.removeEventListener(ACCOUNT_RETURN_EVENT, sync)
  }, [])
  const [classLab, setClassLab] = useState(false)
  const sharing = useSyncExternalStore(subscribeLab, labSharingEnabled)
  useEffect(startLabSync, [])
  const [library, setLibrary] = useState(false)
  const [search, setSearch] = useState(false)
  const [query, setQuery] = useState('')
  const apiKey = '' // Provider credentials are server-only.
  const [demoSession, setDemoSession] = useState<DemoSession | null>(null)
  const [accessCode, setAccessCode] = useState('')
  const [accessError, setAccessError] = useState('')
  const [silenceMs, setSilenceMs] = useState(
    () => Number(localStorage.getItem('chalk-silence-ms')) || 1800
  )
  const [threshold, setThreshold] = useState(
    () => Number(localStorage.getItem('chalk-voice-threshold')) || 0.015
  )
  const [tutorStyle, setTutorStyle] = useState<'explain' | 'tutor'>('explain')
  const [notice, setNotice] = useState('')
  const [welcome, setWelcome] = useState(false)
  const [expanded, setExpanded] = useState<AttachmentOpenDetail | null>(null)
  const [image, setImage] = useState<UploadedImage | null>(null)
  const [caption, setCaption] = useState<{
    text: string
    state: VoiceState
    error?: string
  }>({
    text: '',
    state: 'idle',
  })
  const [muted, setMuted] = useState(false)
  const [proxyAvailable, setProxyAvailable] = useState(false)
  const [vault, setVault] = useState<VaultEntry[]>(() => listVaultEntries())
  const [cachedAudio, setCachedAudio] = useState<CachedAudioEntry[]>([])
  const [offGrid, setOffGrid] = useOffGrid()
  const offline = useOfflineStatus()
  const file = useRef<HTMLInputElement>(null)
  const notebookImportFile = useRef<HTMLInputElement>(null)
  const voice = useRef<TutorVoice | null>(null)
  voice.current ??= new TutorVoice((text, state, error) => setCaption({ text, state, error }))
  const audio = useRef<AudioEngine | null>(null)
  const getAudio = useCallback(() => {
    audio.current ??= new AudioEngine()
    return audio.current
  }, [])
  const generation = useRef(0)
  const queue = useRef(Promise.resolve())
  const previewRevision = useRef(0)
  const vaultTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const partQuestionAbort = useRef<AbortController | null>(null)
  const expandedRef = useRef(expanded)
  expandedRef.current = expanded
  const apiKeyRef = useRef(apiKey)
  apiKeyRef.current = apiKey
  const proxyAvailableRef = useRef(proxyAvailable)
  proxyAvailableRef.current = proxyAvailable
  const offlineRef = useRef(offline)
  offlineRef.current = offline
  const attach = useCallback(
    (
      scene: ScientificScene | null,
      selection: DiagramSelection | null,
      spatial?: SpatialWidgetPreset | null,
      prompt?: string
    ) => {
      const version = generation.current,
        revision = ++previewRevision.current
      if (!editor) return
      queue.current = queue.current
        .catch(() => {})
        .then(async () => {
          if (version !== generation.current || revision !== previewRevision.current) return
          const isCurrent = () =>
            version === generation.current && revision === previewRevision.current
          try {
            if (!scene) {
              await addSketch3DAttachment(editor, selection, {
                preset: spatial,
                prompt,
                isCurrent,
                ai: {
                  apiKey: apiKeyRef.current,
                  useProxy: proxyAvailableRef.current,
                  model: MODEL,
                  online:
                    offlineRef.current !== 'offline' &&
                    offlineRef.current !== 'off-grid' &&
                    !isNetworkBlocked(),
                },
                isViewerOpen: (id) => expandedRef.current?.id === id,
              })
            } else {
              await addAttachment(editor, selection, scene, undefined, isCurrent)
            }
          } catch (e) {
            setNotice(e instanceof Error ? e.message : 'Could not place the attachment.')
          }
        })
    },
    [editor]
  )
  const askChalkAboutPart = useCallback(
    async (ctx: PartQuestionContext, callerSignal?: AbortSignal): Promise<string> => {
      partQuestionAbort.current?.abort()
      const controller = new AbortController()
      partQuestionAbort.current = controller
      const onCallerAbort = () => {
        controller.abort()
        voice.current?.dismiss()
      }
      if (callerSignal?.aborted) {
        onCallerAbort()
        return ''
      }
      callerSignal?.addEventListener('abort', onCallerAbort, { once: true })
      let reply = ''
      try {
        if (proxyAvailable && !isNetworkBlocked()) {
          const timer = setTimeout(() => controller.abort(), 12_000)
          try {
            const ai = createAIClient()
            const res = await withAbort(
              ai.models.generateContent({
                model: MODEL,
                contents: buildPartQuestionPrompt(ctx, tutorStyle),
                config: {
                  abortSignal: controller.signal,
                  temperature: 0.35,
                  thinkingConfig: { thinkingBudget: 0 },
                },
              }),
              controller.signal
            )
            const text = (res.text || '').trim().slice(0, 600)
            if (text) reply = text
          } catch {
            /* Offline or network failure falls back cleanly to the deterministic local explanation. */
          } finally {
            clearTimeout(timer)
          }
        }
        if (callerSignal?.aborted || partQuestionAbort.current !== controller) return ''
        if (!reply) {
          reply = explainPartLocally(ctx, tutorStyle)
        }
        voice.current?.unlock()
        void voice.current?.speak(reply)
        return reply
      } finally {
        callerSignal?.removeEventListener('abort', onCallerAbort)
      }
    },
    [proxyAvailable, tutorStyle]
  )
  const worlds = useWorlds({
    editor,
    apiKey,
    proxyAvailable,
    model: MODEL,
    tutorStyle,
    audio: getAudio,
    session: () => null,
    onMessage: (text) => void voice.current?.speak(text),
    onScene: (scene, selection) => {
      attach(scene, selection)
      // Every local or interpreted world is kept on this device for offline replay
      // (debounced: slider drags in the 3D panel update the scene many times a second).
      clearTimeout(vaultTimer.current)
      vaultTimer.current = setTimeout(() => saveVaultEntry({ kind: 'world', scene }), 400)
    },
    onInspect: (selection, spatial, prompt) => attach(null, selection, spatial, prompt),
    onInterrupt: () => {
      generation.current++
      voice.current?.dismiss()
    },
  })
  useAttachmentSync({
    editor,
    apiKey,
    model: MODEL,
    proxyAvailable,
    tutorStyle,
    interpret: (request) => interpretDiagram(request),
    applyScene: (request) =>
      updateAttachmentScene(editor!, request.attachmentId, request.scene, {
        selection: request.selection,
        sourceScene: request.sourceScene,
        expectedPageId: request.pageId,
        isCurrent: request.isCurrent,
      }),
  })
  const worldsRef = useRef(worlds)
  worldsRef.current = worlds
  const mount = useCallback((ed: Editor) => {
    const interruptedMarks = ed.getPages().flatMap(page => getPageShapes(ed, page.id)).filter(s => s.type === 'chalk-mark' && s.meta.ai === true && (s.props as { progress: number }).progress < 1).map(s => s.id)
    if (interruptedMarks.length) ed.run(() => ed.deleteShapes(interruptedMarks), { ignoreShapeLock: true, history: 'ignore' })
    setEditor(ed)
    ed.setCurrentTool('draw')
    ed.setStyleForNextShapes(DefaultColorStyle, 'black')
    // A separate sample is opt-in. Existing chalk-tutor-v1 contents remain untouched.
    if (ed.getPages().length === 1 && ed.getCurrentPageShapes().length === 0) setWelcome(true)
    requestAnimationFrame(() => fitPage(ed))
    const pencil = (e: PointerEvent) => {
      if (e.pointerType === 'pen' && !ed.getInstanceState().isPenMode)
        ed.updateInstanceState({ isPenMode: true })
    }
    ed.getContainer().addEventListener('pointerdown', pencil, { passive: true })
    return () => ed.getContainer().removeEventListener('pointerdown', pencil)
  }, [])
  const chooseTool = (next: NotebookTool) => {
    setTool(next)
    worlds.setExploring(next === 'explore')
    editor?.setCurrentTool(next === 'explore' ? 'select' : next)
    if (next === 'explore') {
      setAskOpen(false)
      voice.current?.unlock()
      worlds.dismiss()
    }
  }
  const select = (selection: DiagramSelection) => {
    voice.current?.unlock()
    worlds.select(selection)
  }
  useEffect(() => {
    if (!worlds.recording) return
    const engine = getAudio()
    let finished = false
    const detector = new SilenceDetector(
      () => {
        if (!finished) {
          finished = true
          worldsRef.current.recordEnd()
        }
      },
      threshold,
      silenceMs
    )
    engine.onMicRms = (level) => detector.sample(level)
    const timer = setInterval(() => detector.sample(0), 150)
    return () => {
      clearInterval(timer)
      engine.onMicRms = null
    }
  }, [worlds.recording, getAudio, silenceMs, threshold])
  useEffect(() => {
    const open = (event: Event) => {
      worldsRef.current.recordCancel()
      voice.current?.dismiss()
      const detail = (event as CustomEvent<AttachmentOpenDetail>).detail
      const shape = editorRef.current?.getShape(detail.id)
      if (shape?.type === 'attachment') {
        recordEvent({ kind: shape.props.mode === 'simulation' ? 'sim_open' : 'model_open' })
      }
      setAskOpen(false)
      setExpanded(detail)
    }
    const cancel = () => {
      worldsRef.current.recordCancel()
      voice.current?.dismiss()
    }
    const visibility = () => {
      if (document.hidden) {
        worldsRef.current.dismiss()
        cancel()
      }
    }
    window.addEventListener('chalk-open-attachment', open)
    window.addEventListener('blur', cancel)
    document.addEventListener('visibilitychange', visibility)
    return () => {
      window.removeEventListener('chalk-open-attachment', open)
      window.removeEventListener('blur', cancel)
      document.removeEventListener('visibilitychange', visibility)
      clearTimeout(vaultTimer.current)
      partQuestionAbort.current?.abort()
      audio.current?.dispose()
      voice.current?.dispose()
    }
  }, [])
  // Widget iframes report runtime errors; Gemini repairs once, then a verified local widget takes over.
  useEffect(() => {
    if (!editor) return
    const onWidgetMessage = (event: MessageEvent) => {
      const message = readWidgetMessage(event, WIDGET_ERROR_MESSAGE)
      if (!message) return
      const ai = proxyAvailableRef.current && !isNetworkBlocked() ? createAIClient() : null
      void retryWidgetIfNeeded(
        editor,
        ai,
        MODEL,
        message.shapeId,
        String(message.data.error ?? 'Unknown widget error').slice(0, 400)
      ).catch(() => {
        /* retryWidgetIfNeeded already records failures on the card. */
      })
    }
    window.addEventListener('message', onWidgetMessage)
    return () => window.removeEventListener('message', onWidgetMessage)
  }, [editor])
  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => setNotice(''), 9000)
    return () => clearTimeout(timer)
  }, [notice])
  useEffect(() => {
    // Purge the old browser credential; the production UI never reads or writes provider keys.
    localStorage.removeItem('chalk_gemini_api_key')
    let alive = true
    const refresh = async () => {
      if (isNetworkBlocked()) return
      try {
        let status = await getDemoSession()
        if (!status.authenticated && !status.requiresCode && status.configured) status = await ensureDemoSession()
        if (alive) {
          setDemoSession(status)
          setProxyAvailable(status.authenticated && status.gemini)
        }
      } catch { if (alive) setProxyAvailable(false) }
    }
    const unsubscribe = subscribeDemoSession(status => {
      if (!alive) return
      setDemoSession(status)
      setProxyAvailable(Boolean(status?.authenticated && status.gemini))
      if (status && !status.authenticated && status.configured && !status.requiresCode) void ensureDemoSession().catch(() => {})
    })
    void refresh()
    window.addEventListener('online', refresh)
    return () => { alive = false; unsubscribe(); window.removeEventListener('online', refresh) }
  }, [])
  useEffect(() => {
    const refresh = () => setVault(listVaultEntries())
    const storage = (event: StorageEvent) => {
      if (event.key === null || event.key === 'chalk-offline-vault-v1') refresh()
    }
    window.addEventListener(VAULT_CHANGE_EVENT, refresh)
    window.addEventListener('storage', storage)
    return () => {
      window.removeEventListener(VAULT_CHANGE_EVENT, refresh)
      window.removeEventListener('storage', storage)
    }
  }, [])
  useEffect(() => {
    let alive = true
    const refreshAudio = () => {
      void listCachedAudioExplanations().then((list) => {
        if (alive) setCachedAudio(list)
      })
    }
    refreshAudio()
    window.addEventListener(AUDIO_CACHE_CHANGE_EVENT, refreshAudio)
    return () => {
      alive = false
      window.removeEventListener(AUDIO_CACHE_CHANGE_EVENT, refreshAudio)
    }
  }, [])
  useEffect(() => {
    if (!editor) return
    // Keep finished interactive widgets for offline reopening.
    const keep = (shape: { type: string; props: unknown }) => {
      if (shape.type !== 'widget') return
      const props = shape.props as { status: string; html: string; title: string }
      if (props.status === 'ready' && props.html) {
        saveVaultEntry({ kind: 'widget', title: props.title, html: props.html })
      }
    }
    const offCreate = editor.sideEffects.registerAfterCreateHandler('shape', (shape) => keep(shape))
    const offChange = editor.sideEffects.registerAfterChangeHandler('shape', (prev, next) => {
      if (next.type !== 'widget' || prev.type !== 'widget') return
      if (prev.props.html !== next.props.html || prev.props.status !== next.props.status) keep(next)
    })
    return () => {
      offCreate()
      offChange()
    }
  }, [editor])
  const addCad = (catalogId: string, title: string) => {
    if (!editor) return
    void addCadCatalogAttachment(editor, catalogId, title)
      .then((id) => {
        if (id) saveVaultEntry({ kind: 'cad', catalogId, title })
      })
      .catch((e) => setNotice(e instanceof Error ? e.message : 'Could not add the 3D model.'))
  }
  const pearceQueryOpened = useRef(false)
  const launch2CylinderCopilot = useCallback(() => {
    if (!editor) return
    setLibrary(false)
    setWelcome(false)
    void addCadCatalogAttachment(editor, '2cylinder-engine', '2-Cylinder Engine')
      .then((id) => {
        if (id) {
          saveVaultEntry({ kind: 'cad', catalogId: '2cylinder-engine', title: '2-Cylinder Engine' })
          const b = editor.getShapePageBounds(id)
          setExpanded({
            id: id as AttachmentOpenDetail['id'],
            bounds: b
              ? { x: b.x, y: b.y, width: b.w, height: b.h }
              : { x: 120, y: 120, width: 320, height: 240 },
          })
        }
      })
      .catch((e) => setNotice(e instanceof Error ? e.message : 'Could not open 2-Cylinder Engine.'))
  }, [editor])
  useEffect(() => {
    if (!editor || pearceQueryOpened.current) return
    const params = new URLSearchParams(window.location.search)
    if (params.get('pearce') === '1') {
      pearceQueryOpened.current = true
      launch2CylinderCopilot()
    }
  }, [editor, launch2CylinderCopilot, accountReturnRevision])
  const insertSaved = (entry: VaultEntry) => {
    setLibrary(false)
    if (!editor) return
    if (entry.kind === 'world') {
      worlds.openSaved(entry.scene)
    } else if (entry.kind === 'cad') {
      addCad(entry.catalogId, entry.title)
    } else {
      const viewport = editor.getViewportPageBounds()
      const w = Math.min(560, Math.max(320, viewport.w - 80)),
        h = Math.round(w * 0.75)
      const x = Math.max(PAPER.x + 40, Math.min(PAPER.x + PAPER.w - 40 - w, viewport.center.x - w / 2))
      const y = Math.max(PAPER.y + 40, Math.min(PAPER.y + PAPER.h - 40 - h, viewport.center.y - h / 2))
      editor.createShape({
        id: createShapeId(),
        type: 'widget',
        x,
        y,
        props: { w, h, title: entry.title, html: entry.html, imageUrl: '', status: 'ready', errorText: '' },
      })
    }
  }
  const addPage = () => {
    if (!editor) return
    worlds.dismiss()
    generation.current++
    const id = PageRecordType.createId()
    editor.createPage({ id, name: `Notes ${editor.getPages().length + 1}` })
    editor.setCurrentPage(id)
    fitPage(editor)
  }
  const switchPage = (id: TLPageId) => {
    worlds.dismiss()
    generation.current++
    setExpanded(null)
    editor?.setCurrentPage(id)
    if (editor) fitPage(editor)
  }
  const derivativeDemo = () => {
    setLibrary(false)
    if (!editor) return
    worlds.dismiss()
    generation.current++
    const size = { w: 520, h: 200 }
    let spot = placeAttachment({ x: 48, y: 140, w: 0, h: 0 }, occupiedRects(editor), size)
    if (!spot) {
      // A full sheet gets a fresh page rather than writing over the student's notes.
      const id = PageRecordType.createId()
      editor.createPage({ id, name: 'Calculus demo' })
      editor.setCurrentPage(id)
      spot = { x: 80, y: 140, ...size }
    }
    insertDerivativeDemo(editor, spot)
    fitPage(editor)
    setWelcome(false)
    setNotice('Derivative working added. Choose Explore, circle it, then tap Explain, or ask to visualise it.')
  }
  const cadPistonDemo = () => {
    setLibrary(false)
    if (!editor) return
    worlds.dismiss()
    generation.current++
    setExpanded(null)
    addCadPistonDemoPage(editor)
    setWelcome(false)
    setSidebar(true)
    setNotice('CAD Piston Assembly added. Choose Explore, circle the 2D drawing, and tap 3D!')
  }
  const dijkstraNote = () => {
    setLibrary(false)
    if (!editor) return
    worlds.dismiss()
    generation.current++
    setExpanded(null)
    addDijkstraNotePage(editor)
    setWelcome(false)
    setSidebar(true)
  }
  const sample = () => {
    if (!editor) return
    worlds.dismiss()
    createSampleNotebook(editor)
    setWelcome(false)
    setSidebar(true)
    setLibrary(false)
  }
  const handleExportNotebook = async () => {
    if (!editor) return
    setLibrary(false)
    try {
      const bundle = await exportPortableNotebook(editor, { title: 'My science notebook' })
      const filename = downloadPortableNotebook(bundle)
      const parts = [
        `${editor.getPages().length} page${editor.getPages().length === 1 ? '' : 's'}`,
        ...(bundle.simulations.length ? [`${bundle.simulations.length} simulation${bundle.simulations.length === 1 ? '' : 's'}`] : []),
        ...(bundle.modelAssets.length ? [`${bundle.modelAssets.length} 3D model${bundle.modelAssets.length === 1 ? '' : 's'}`] : []),
        ...(bundle.audioCache.length ? [`${bundle.audioCache.length} audio clip${bundle.audioCache.length === 1 ? '' : 's'}`] : []),
      ]
      setNotice(`Exported ${filename} (${parts.join(', ')}). Transfer and import offline on any device.`)
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Could not export notebook.')
    }
  }
  const handleImportNotebookFile = async (selectedFile: File) => {
    if (!editor) return
    try {
      const raw = await selectedFile.text()
      const bundle = parsePortableNotebook(raw)
      worlds.dismiss()
      generation.current++
      setExpanded(null)
      const summary = await importPortableNotebook(editor, bundle)
      setVault(listVaultEntries())
      setCachedAudio(await listCachedAudioExplanations())
      setWelcome(false)
      setSidebar(true)
      setLibrary(false)
      const parts = [
        `${summary.pages} page${summary.pages === 1 ? '' : 's'}`,
        ...(summary.simulations ? [`${summary.simulations} simulation${summary.simulations === 1 ? '' : 's'}`] : []),
        ...(summary.modelAssets ? [`${summary.modelAssets} 3D model${summary.modelAssets === 1 ? '' : 's'}`] : []),
        ...(summary.audioClips ? [`${summary.audioClips} cached audio clip${summary.audioClips === 1 ? '' : 's'}`] : []),
      ]
      setNotice(`Imported "${summary.title}" (${parts.join(', ')}) — ready offline.`)
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Could not import notebook file.')
    }
  }
  const toggleOffGridMode = (next: boolean) => {
    setOffGrid(next)
    setNotice(
      next
        ? 'Off-Grid mode enabled — cloud calls are blocked. Local recognition, 3D models, simulations, export/import, and cached audio remain active.'
        : 'Off-Grid mode disabled — cloud tutoring can reconnect when online.'
    )
  }
  return (
    <main className={`notebook-app${expanded ? ' has-expanded-viewer' : ''}`}>
      <nav className="notebook-nav" aria-label="Notebook navigation">
        <div className="nav-start">
          <button
            aria-label="Notebook library"
            title="Notebook library"
            onClick={() => setLibrary((v) => !v)}
          >
            <ChevronLeft size={21} />
            <span className="brand">
              markr<span>.</span>
            </span>
          </button>
          <span className="nav-separator" />
          <button
            aria-label="Show pages"
            title="Show pages"
            aria-pressed={sidebar}
            onClick={() => setSidebar((v) => !v)}
          >
            <LayoutGrid size={19} />
          </button>
          <button
            aria-label="Search notebook"
            title="Search notebook"
            onClick={() => setSearch((v) => !v)}
          >
            <Search size={19} />
          </button>
        </div>
        <div className="notebook-title">
          <BookOpen size={16} />
          <span>My science notebook</span>
          <ChevronDown size={13} />
        </div>
        <div className="nav-end">
          <AccountControl />
          <button aria-label="Add page" title="Add page" onClick={addPage}>
            <FilePlus2 size={20} />
          </button>
          <button
            aria-label="Fit page"
            title="Fit page"
            onClick={() => editor && fitPage(editor)}
          >
            <Expand size={18} />
          </button>
          <button aria-label="Settings" title="Settings" onClick={() => setSettings(true)}>
            <Settings size={20} />
          </button>
        </div>
      </nav>
      <Toolbar
        editor={editor}
        tool={tool}
        onTool={chooseTool}
        onImage={() => file.current?.click()}
        askOpen={askOpen}
        onAsk={() => { worlds.dismiss(); voice.current?.dismiss(); setAskOpen(v => !v) }}
      />
      {askOpen && editor && !expanded && <AskChalk editor={editor} tutorStyle={tutorStyle} onClose={() => setAskOpen(false)} beforeStart={() => { worldsRef.current.recordCancel(); voice.current?.dismiss() }} />}
      <div className="notebook-body">
        {sidebar && editor && (
          <Pages
            editor={editor}
            images={previews}
            onClose={() => setSidebar(false)}
            onAdd={addPage}
            onSwitch={switchPage}
          />
        )}
        <div className="notebook-canvas">
          <NotebookViewport editor={editor} onMount={mount} previews={previews}>
            {editor && (
              <ExploreOverlay
                editor={editor}
                active={worlds.exploring}
                selection={worlds.selection}
                onSelection={select}
                onActiveChange={(active) => {
                  setTool(active ? 'explore' : 'draw')
                  worlds.setExploring(active)
                  editor.setCurrentTool(active ? 'select' : 'draw')
                }}
                onPrompt={(prompt) => {
                  voice.current?.unlock()
                  worlds.recordCancel()
                  void worlds.runPrompt(prompt)
                }}
                onRecordStart={() => {
                  voice.current?.unlock()
                  claimVoice(getAudio(), () => worldsRef.current.recordCancel())
                  worlds.recordStart()
                }}
                onRecordEnd={worlds.recordEnd}
                onRecordCancel={worlds.recordCancel}
                onDismiss={worlds.dismiss}
                recording={worlds.recording}
                busy={worlds.busy}
                message={worlds.message}
                speaking={caption.state === 'speaking'}
              />
            )}
          </NotebookViewport>
          {editor && (
            <PageFooter
              editor={editor}
              onSwitch={switchPage}
              status={offline}
              offGrid={offGrid}
              onToggleOffGrid={() => toggleOffGridMode(!offGrid)}
            />
          )}
        </div>
      </div>
      {library && (
        <div className="library-popover">
          <strong>Notebooks</strong>
          <p>
            My science notebook <Check size={15} />
          </p>
          <button onClick={launch2CylinderCopilot}>
            <Boxes size={17} /> 2-Cylinder Engine · Pearce Copilot
          </button>
          <button onClick={sample}>
            <FlaskConical size={17} /> Add science sample pages
          </button>
          <small>Adds three editable pages. Your notes stay here.</small>
          <button onClick={cadPistonDemo}>
            <Boxes size={17} /> CAD Piston Assembly Demo · 3D
          </button>
          <button onClick={dijkstraNote}>
            <Share2 size={17} /> Dijkstra’s algorithm note · CS
          </button>
          <button onClick={derivativeDemo}>
            <Sigma size={17} /> Calculus derivative demo · local
          </button>
          <button onClick={() => { setLibrary(false); setClassLab(true) }}>
            <FlaskConical size={17} /> Class Lab
          </button>
          <button
            onClick={() => {
              worlds.reference(false)
              setLibrary(false)
            }}
          >
            <FlaskConical size={17} /> Reference pendulum · local
          </button>
          <button
            onClick={() => {
              addCad('mechanical-assembly-step', 'Mechanical assembly · STEP')
              setLibrary(false)
            }}
          >
            <FlaskConical size={17} /> 3D CAD assembly (STEP) · local
          </button>
          <button
            onClick={() => {
              addCad('gearbox-assy', 'Gearbox assembly · 3D')
              setLibrary(false)
            }}
          >
            <FlaskConical size={17} /> 3D Gearbox assembly · local
          </button>
          {worlds.canResume && (
            <button
              onClick={() => {
                worlds.resume()
                setLibrary(false)
              }}
            >
              Add saved experiment
            </button>
          )}
          <section className="portable-transfer" aria-label="Portable notebook">
            <h3>Portable notebook (.markr.json)</h3>
            <div className="portable-transfer-actions">
              <button onClick={() => void handleExportNotebook()}>
                <Download size={15} /> Export notebook
              </button>
              <button
                onClick={() => {
                  notebookImportFile.current?.click()
                }}
              >
                <UploadIcon size={15} /> Import notebook
              </button>
              <input
                type="file"
                ref={notebookImportFile}
                hidden
                accept=".json,.markr.json,.chalk.json,application/json"
                aria-label="Import markr notebook file"
                onChange={async (e) => {
                  const selectedFile = e.target.files?.[0]
                  e.target.value = ''
                  if (!selectedFile) return
                  await handleImportNotebookFile(selectedFile)
                }}
              />
            </div>
            <small>
              Includes pages, ink, simulation specs, 3D model assets, vault &amp; cached audio.
            </small>
          </section>
          <section className="offline-vault" aria-label="Saved offline">
            <h3>
              Saved offline
              {(offline === 'offline' || offline === 'off-grid') && (
                <span>
                  {offline === 'off-grid' ? <Plane size={11} /> : <WifiOff size={11} />}{' '}
                  {offline === 'off-grid' ? 'Off-Grid' : 'No connection'}
                </span>
              )}
            </h3>
            {vault.length ? (
              <ul>
                {vault.map((entry) => (
                  <li key={entry.id}>
                    <button
                      className="vault-insert"
                      aria-label={`Insert saved ${entry.title}`}
                      title="Insert on this page"
                      onClick={() => insertSaved(entry)}
                    >
                      {entry.kind === 'world' ? (
                        <FlaskConical size={15} />
                      ) : entry.kind === 'cad' ? (
                        <Boxes size={15} />
                      ) : (
                        <Sparkles size={15} />
                      )}
                      <span>
                        {entry.title}
                        <small>{VAULT_KIND_LABEL[entry.kind]}</small>
                      </span>
                    </button>
                    <button
                      className="vault-remove"
                      aria-label={`Remove saved ${entry.title}`}
                      title="Remove from this device"
                      onClick={() => {
                        removeVaultEntry(entry.id)
                        setVault(listVaultEntries())
                      }}
                    >
                      <X size={13} />
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <small>
                Pendulums, 3D models and visuals you open are kept here, ready without a connection.
              </small>
            )}
            {cachedAudio.length > 0 && (
              <div className="cached-audio-section">
                <h4>Cached voice explanations ({cachedAudio.length})</h4>
                <ul>
                  {cachedAudio.slice(0, 5).map((clip) => (
                    <li key={clip.key}>
                      <button
                        className="vault-insert"
                        aria-label={`Replay cached explanation: ${clip.text.slice(0, 48)}`}
                        onClick={() => {
                          setLibrary(false)
                          voice.current?.unlock()
                          void voice.current?.speak(clip.text)
                        }}
                      >
                        <Volume2 size={15} />
                        <span>
                          {clip.text.slice(0, 56)}
                          {clip.text.length > 56 ? '…' : ''}
                          <small>Cached audio · offline replay</small>
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </section>
        </div>
      )}
      {search && editor && (
        <SearchPanel
          editor={editor}
          query={query}
          setQuery={setQuery}
          close={() => setSearch(false)}
          onSwitch={switchPage}
        />
      )}
      {welcome && (
        <div className="welcome-note">
          <BookOpen size={26} />
          <h1>A little room to think.</h1>
          <p>
            Start writing, or open three pages of science notes
            <br />
            to explore what's possible.
          </p>
          <button onClick={sample}>Open sample notebook</button>
          <button className="text-button" onClick={() => setWelcome(false)}>
            Start with a blank page
          </button>
        </div>
      )}
      {notice && (
        <div className="notebook-notice" role="status">
          {notice}
          <button aria-label="Dismiss notice" onClick={() => setNotice('')}>
            <X size={15} />
          </button>
        </div>
      )}
      {(caption.text || caption.error) && (
        <div className={`tutor-subtitles ${caption.state}`} aria-live="polite">
          <div className="subtitle-copy">
            {caption.text && <span>{caption.text}</span>}
            {caption.error && <small>{caption.error}</small>}
          </div>
          <div className="subtitle-actions">
            <button
              aria-label={muted ? 'Unmute tutor' : 'Mute tutor'}
              onClick={() => {
                voice.current?.toggleMute()
                setMuted(!muted)
              }}
            >
              {muted ? <VolumeX size={16} /> : <Volume2 size={16} />}
            </button>
            <button aria-label="Replay answer" onClick={() => voice.current?.replay()}>
              <RotateCcw size={15} />
            </button>
            <button aria-label="Dismiss subtitles" onClick={() => voice.current?.dismiss()}>
              <X size={16} />
            </button>
          </div>
        </div>
      )}
      {settings && (
        <div className="dialog-backdrop">
          <section
            className="notebook-dialog settings-dialog"
            role="dialog"
            aria-modal="true"
            aria-label="Notebook settings"
          >
            <header>
              <h2>Notebook settings</h2>
              <button aria-label="Close settings" onClick={() => setSettings(false)}>
                <X size={20} />
              </button>
            </header>
            <AccountControl full />
            <div className="settings-offgrid-card">
              <label className="settings-toggle">
                <span>
                  <strong>Off-Grid mode</strong>
                  <small>
                    Block all cloud API calls and use local recognition, 3D models, simulations,
                    and cached audio only.
                  </small>
                </span>
                <input
                  type="checkbox"
                  checked={offGrid}
                  onChange={(e) => toggleOffGridMode(e.target.checked)}
                />
              </label>
            </div>
            <label className="lab-sharing">
              <input
                type="checkbox"
                checked={sharing}
                onChange={(e) => setLabSharing(e.target.checked)}
              />
              Share anonymous lab data with my class
            </label>
            <p className="field-note">
              Shares pendulum measurements and activity categories under a random device ID.
              Notebook content and question text stay out of Class Lab.
            </p>
            <p className="field-note proxy-note">
              {offGrid ? (
                <>
                  <Plane size={13} /> Off-Grid mode is active. All cloud requests are blocked.
                </>
              ) : proxyAvailable ? (
                <>
                  <Check size={13} /> Server tutor connected. Provider keys stay on the server.
                </>
              ) : demoSession?.requiresCode ? (
                'Enter the demo access code to connect the tutor.'
              ) : (
                'Cloud tutoring needs server configuration. Local notes, saved models and CAD remain available.'
              )}
            </p>
            {demoSession?.requiresCode && !demoSession.authenticated && (
              <form onSubmit={async event => {
                event.preventDefault()
                setAccessError('')
                try {
                  const status = await ensureDemoSession(accessCode)
                  setDemoSession(status)
                  setProxyAvailable(status.authenticated && status.gemini)
                  setAccessCode('')
                } catch { setAccessError('Could not connect. Check the demo code and try again.') }
              }}>
                <label>Demo access code<input type="password" autoComplete="off" value={accessCode} onChange={event => setAccessCode(event.target.value)} /></label>
                <button className="primary-button" type="submit">Connect tutor</button>
                {accessError && <p role="alert">{accessError}</p>}
              </form>
            )}
            {editor && <button onClick={() => setNotice(`Cleared ${clearAiMarks(editor)} AI marks from this page.`)}>Clear AI marks on this page</button>}
            <p className="field-note">
              Tap the microphone beside your selection when you want to speak. Selecting notes
              never starts recording.
            </p>
            <label>
              Pause before sending
              <select
                value={silenceMs}
                onChange={(e) => {
                  setSilenceMs(Number(e.target.value))
                  localStorage.setItem('chalk-silence-ms', e.target.value)
                }}
              >
                <option value={1400}>1.4 seconds</option>
                <option value={1800}>1.8 seconds</option>
                <option value={2500}>2.5 seconds</option>
              </select>
            </label>
            <label>
              Microphone sensitivity
              <select
                value={threshold}
                onChange={(e) => {
                  setThreshold(Number(e.target.value))
                  localStorage.setItem('chalk-voice-threshold', e.target.value)
                }}
              >
                <option value={0.008}>Quiet voice</option>
                <option value={0.015}>Normal</option>
                <option value={0.03}>Noisy room</option>
              </select>
            </label>
            <label>
              Tutor style
              <select
                value={tutorStyle}
                onChange={(e) => setTutorStyle(e.target.value as typeof tutorStyle)}
              >
                <option value="explain">Explain clearly</option>
                <option value="tutor">Guide me with hints</option>
              </select>
            </label>
            <p className="field-note">
              Voice by Gemini Live, shared across the notebook and 3D workspaces. Explore recordings end after 30
              seconds, or 10 seconds without speech. iPad microphone access requires HTTPS.
            </p>
            <button
              className="primary-button"
              onClick={() => {
                voice.current?.unlock()
                setSettings(false)
              }}
            >
              Done
            </button>
          </section>
        </div>
      )}
      <input
        type="file"
        ref={file}
        hidden
        accept="image/png,image/jpeg,image/webp"
        onChange={async (e) => {
          const f = e.target.files?.[0]
          e.target.value = ''
          if (!f) return
          try {
            setImage(await readImage(f))
          } catch (err) {
            setNotice(err instanceof Error ? err.message : 'Could not read image.')
          }
        }}
      />
      {image && editor && (
        <Upload
          editor={editor}
          image={image}
          onClose={() => setImage(null)}
          onMessage={setNotice}
        />
      )}
      {classLab && <ClassLab onClose={() => setClassLab(false)} />}
      {expanded && editor && (
        <Viewer
          editor={editor}
          detail={expanded}
          onClose={() => {
            partQuestionAbort.current?.abort()
            partQuestionAbort.current = null
            voice.current?.dismiss()
            setExpanded(null)
          }}
          onAnnotationSpeak={(text) => {
            voice.current?.unlock()
            void voice.current?.speak(text)
          }}
          onSnapshot={worlds.onSnapshot}
          onAskChalkPart={askChalkAboutPart}
          apiKey={apiKey}
          tutorStyle={tutorStyle}
        />
      )}
    </main>
  )
}
const VAULT_KIND_LABEL: Record<VaultEntry['kind'], string> = {
  world: 'Simulation · local',
  cad: '3D model · local',
  widget: 'Visual · local',
}
function PageFooter({
  editor,
  onSwitch,
  status,
  offGrid,
  onToggleOffGrid,
}: {
  editor: Editor
  onSwitch: (id: TLPageId) => void
  status: OfflineStatus
  offGrid: boolean
  onToggleOffGrid: () => void
}) {
  const state = useValue(
    'page footer',
    () => ({
      pages: editor.getPages(),
      current: editor.getCurrentPageId(),
      zoom: editor.getZoomLevel(),
    }),
    [editor]
  )
  const i = state.pages.findIndex((p) => p.id === state.current)
  return (
    <footer className="page-footer">
      <div className="page-footer-status">
        <span className={`page-save ${status}`} aria-live="polite">
          {status === 'off-grid' ? (
            <Plane size={12} />
          ) : status === 'offline' ? (
            <WifiOff size={12} />
          ) : (
            <Check size={12} />
          )}{' '}
          {OFFLINE_STATUS_LABEL[status]}
        </span>
        <button
          type="button"
          className={`offgrid-pill${offGrid ? ' active' : ''}`}
          aria-pressed={offGrid}
          aria-label={offGrid ? 'Disable Off-Grid mode' : 'Enable Off-Grid mode'}
          title={
            offGrid
              ? 'Off-Grid mode active — click to allow cloud features when online'
              : 'Enable Off-Grid mode to force 100% local offline operation'
          }
          onClick={onToggleOffGrid}
        >
          <Plane size={11} />
          <span>{offGrid ? 'Off-Grid ON' : 'Off-Grid'}</span>
        </button>
        <LabStatus />
      </div>
      <div>
        <button
          aria-label="Previous page"
          disabled={i <= 0}
          onClick={() => onSwitch(state.pages[i - 1].id)}
        >
          <ChevronLeft size={16} />
        </button>
        <span>
          {i + 1} <span className="page-count-divider">/</span> {state.pages.length}
        </span>
        <button
          aria-label="Next page"
          disabled={i >= state.pages.length - 1}
          onClick={() => onSwitch(state.pages[i + 1].id)}
        >
          <ChevronRight size={16} />
        </button>
      </div>
      <button
        className="zoom-button"
        onClick={() => fitPage(editor)}
        aria-label="Reset page zoom"
      >
        {Math.round(state.zoom * 100)}%
      </button>
    </footer>
  )
}
function SearchPanel({
  editor,
  query,
  setQuery,
  close,
  onSwitch,
}: {
  editor: Editor
  query: string
  setQuery: (q: string) => void
  close: () => void
  onSwitch: (id: TLPageId) => void
}) {
  const matches = useValue(
    'search notes',
    () =>
      query.trim()
        ? editor.getPages().flatMap((page) =>
            [...editor.getPageShapeIds(page.id)]
              .map((id) => editor.getShape(id))
              .filter(
                (s) =>
                  s &&
                  s.type === 'text' &&
                  renderPlaintextFromRichText(editor, s.props.richText)
                    .toLowerCase()
                    .includes(query.toLowerCase())
              )
              .map((s) => ({ page, shape: s! }))
          )
        : [],
    [editor, query]
  )
  return (
    <section className="search-popover" aria-label="Search notes">
      <div>
        <Search size={17} />
        <input
          autoFocus
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search your notes"
          aria-label="Search your notes"
        />
        <button aria-label="Close search" onClick={close}>
          <X size={17} />
        </button>
      </div>
      {matches.slice(0, 20).map((m) => (
        <button
          key={m.shape.id}
          onClick={() => {
            onSwitch(m.page.id)
            editor.select(m.shape.id)
            if (!editor.getContainer().dataset.notebookScroll) {
              const bounds = editor.getShapePageBounds(m.shape)
              if (bounds) editor.zoomToBounds(bounds, { inset: 150 })
            }
            close()
          }}
        >
          {m.page.name}
        </button>
      ))}
      {query && !matches.length && <p>No matching notes.</p>}
    </section>
  )
}
