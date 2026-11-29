import { HoldToTalk } from '../ai/HoldToTalk'
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  AlertTriangle,
  Camera,
  ExternalLink,
  Eye,
  EyeOff,
  Hand,
  Layers,
  LoaderCircle,
  MessageSquare,
  Mic,
  RotateCcw,
  Scissors,
  SlidersHorizontal,
  Sparkles,
  Upload,
  Volume2,
  VolumeX,
  X,
  Crosshair,
  Orbit,
  Maximize2,
} from 'lucide-react'
import { PearceStageViewer } from './viewer'
import { cadAssetId, readCadState, type CadAssemblyState } from './persistence'
import { HandTracker } from './handTracker'
import { GestureEngine, actionLabel } from './gestureEngine'
import { RadialMenu, type RadialMenuHandle } from './RadialMenu'
import { PearceHudRenderer } from './hud'
import { MicroSfx } from './sfx'
import { PearcePerfMonitor } from './perfMonitor'
import { PerfHud } from './PerfHud'
import {
  MODEL_CATALOG,
  loadModelFromUrl,
  loadModelsFromFiles,
  mergeLogicalParts,
  synthesizeDiagramFromDataUrl,
  type LoadedModelResult,
} from './load'
import { PartManifestDevView } from './PartManifestDevView'
import {
  loadPartManifest,
  buildManifestPromptSummary,
} from '../copilot/manifest'
import {
  CopilotCommandExecutor,
  COPILOT_LIVE_TOOLS,
  executeCopilotToolCall,
} from '../copilot/commands'
import { CopilotEventBus } from '../copilot/events'
import { JudgeOnboarding, type OnboardingSteps } from '../copilot/JudgeOnboarding'
import { CommandCaption } from '../copilot/CommandCaption'
import { loadTourScript, TourPlayer, type TourPlayerState } from '../copilot/tour'
import { OfflineVoiceFallback, runOfflineChipAction } from '../copilot/offlineFallback'
import { OfflineControlsBar } from '../copilot/OfflineControlsBar'
import { useOffGrid, isNetworkBlocked } from '../notebook/offGrid'
import type { CopilotSceneAdapter, PartManifest } from '../copilot/types'
import '../copilot/copilot-ui.css'
import {
  DEFAULT_DIAGRAM_PARAMS,
  analyzeDiagram,
  build3DFromDiagram,
  createSampleDiagram,
  decodeImageDataUrl,
  decodeImageFile,
  renderDiagramPreview,
  type ConvertMode,
  type Diagram2DParams,
  type DiagramAnalysis,
  type DiagramSource,
  type InputStyle,
  type OrientationPreset,
} from './diagram2d'
import type {
  ActiveAction,
  InteractionMode,
  ModelFormat,
  PartSummary,
  PearceSavedAsset,
  RenderMode,
  TrackingSnapshot,
} from './types'
import { buildParametricAssembly, validateParametricSpec } from './parametric3d'
import {
  explainPartLocally,
  normalizeSpatialPreset,
  type PartQuestionContext,
  type SpatialWidgetPreset,
} from './spatialPresets'
import { PEARCE_LIVE_TOOLS, type Live3DToolResult } from '../ai/live3dSession'
import { useLive3DVoice } from '../ai/useLive3DVoice'
import { Live3DVoiceBar } from '../ai/Live3DVoiceBar'
import './pearce-panel.css'

const PEARCE_URL = 'https://pearce.cydev.cfd'

export type { PearceSavedAsset }

export interface PearcePanelProps {
  title: string
  initialPreview?: string
  initialAssetsJson?: string
  initialCadState?: unknown
  apiKey?: string
  tutorStyle?: 'tutor' | 'explain'
  onClose: () => void
  onAskChalkPart?: (context: PartQuestionContext, signal?: AbortSignal) => Promise<string> | string
  onUpdateAttachment?: (update: {
    preview?: string
    title?: string
    assets?: PearceSavedAsset[]
    status?: 'ready'
    cadState?: CadAssemblyState | null
  }) => void
}

function parseSavedAssets(json?: string): PearceSavedAsset[] {
  if (!json) return []
  try {
    const parsed = JSON.parse(json)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function isImageFile(file: File): boolean {
  return /\.(jpe?g|png|webp|svg|bmp)$/i.test(file.name) || file.type.startsWith('image/')
}

function isAppleTouchDevice(): boolean {
  if (typeof navigator === 'undefined') return false
  return (
    /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  )
}

type SyntheticGestureMode = 'none' | 'rotate' | 'scale' | 'explode' | 'section'

const ZERO_EDGES = { left: 0, right: 0, top: 0, bottom: 0 }

function buildSyntheticSnapshot(mode: Exclude<SyntheticGestureMode, 'none'>, nowMs: number): TrackingSnapshot {
  const t = nowMs * 0.001
  if (mode === 'rotate') {
    const x = 0.5 + 0.18 * Math.cos(t * 2.1)
    const y = 0.5 + 0.12 * Math.sin(t * 2.1)
    return {
      timestamp: nowMs,
      activeCount: 1,
      edges: ZERO_EDGES,
      hands: [
        {
          id: 901,
          x,
          y,
          vx: -0.18 * 2.1 * Math.sin(t * 2.1),
          vy: 0.12 * 2.1 * Math.cos(t * 2.1),
          pinchRatio: 0.25,
          pose: 'pinch',
          pinching: true,
          palmFacing: false,
          alpha: 1,
          present: true,
          side: 'right',
        },
      ],
    }
  }
  if (mode === 'scale') {
    const half = 0.14 + 0.08 * Math.sin(t * 2.2)
    const panX = 0.04 * Math.cos(t * 1.4)
    return {
      timestamp: nowMs,
      activeCount: 2,
      edges: ZERO_EDGES,
      hands: [
        {
          id: 901,
          x: 0.5 + panX - half,
          y: 0.5,
          vx: 0,
          vy: 0,
          pinchRatio: 0.25,
          pose: 'pinch',
          pinching: true,
          palmFacing: false,
          alpha: 1,
          present: true,
          side: 'left',
        },
        {
          id: 902,
          x: 0.5 + panX + half,
          y: 0.5,
          vx: 0,
          vy: 0,
          pinchRatio: 0.25,
          pose: 'pinch',
          pinching: true,
          palmFacing: false,
          alpha: 1,
          present: true,
          side: 'right',
        },
      ],
    }
  }
  if (mode === 'explode') {
    const half = 0.12 + 0.14 * (0.5 + 0.5 * Math.sin(t * 2.0))
    return {
      timestamp: nowMs,
      activeCount: 2,
      edges: ZERO_EDGES,
      hands: [
        {
          id: 901,
          x: 0.5 - half,
          y: 0.5,
          vx: 0,
          vy: 0,
          pinchRatio: 0.25,
          pose: 'pinch',
          pinching: true,
          palmFacing: false,
          alpha: 1,
          present: true,
          side: 'left',
        },
        {
          id: 902,
          x: 0.5 + half,
          y: 0.5,
          vx: 0,
          vy: 0,
          pinchRatio: 0.25,
          pose: 'pinch',
          pinching: true,
          palmFacing: false,
          alpha: 1,
          present: true,
          side: 'right',
        },
      ],
    }
  }
  const y = 0.5 + 0.32 * Math.sin(t * 2.0)
  return {
    timestamp: nowMs,
    activeCount: 1,
    edges: ZERO_EDGES,
    hands: [
      {
        id: 901,
        x: 0.52,
        y,
        vx: 0,
        vy: 0.32 * 2.0 * Math.cos(t * 2.0),
        pinchRatio: 0.25,
        pose: 'pinch',
        pinching: true,
        palmFacing: false,
        alpha: 1,
        present: true,
        side: 'right',
      },
    ],
  }
}

const EMPTY_MANIFEST: PartManifest = {
  modelId: 'none',
  displayName: 'Assembly',
  version: 1,
  units: 'mm',
  parts: [],
}

function buildCopilotSystemPrompt(
  manifest: PartManifest,
  tutorStyle: 'tutor' | 'explain',
  shareView: boolean
): string {
  const privacyNote = shareView
    ? 'Live viewport thumbnails may arrive when enabled by the user.'
    : 'CAD geometry and rendered views never leave the device; you receive ONLY the verified text manifest and live state.'
  const styleNote =
    tutorStyle === 'tutor'
      ? 'Act as an engineering CAD tutor: concise, direct, highlight or isolate the exact part you discuss, and ask brief understanding checks.'
      : 'Act as a precise CAD copilot: answer concisely, call deterministic viewer tools (explode, isolate, show, hide, highlight, focus, section, reset, select, count, measure, get_state) whenever manipulating or inspecting parts, and speak from verified manifest data.'
  return [
    privacyNote,
    styleNote,
    buildManifestPromptSummary(manifest),
  ].join('\n\n')
}

export function PearcePanel({
  title,
  initialPreview,
  initialAssetsJson,
  initialCadState,
  apiKey,
  tutorStyle = 'explain',
  onClose,
  onAskChalkPart,
  onUpdateAttachment,
}: PearcePanelProps) {
  const stageRef = useRef<HTMLDivElement>(null)
  const hudCanvasRef = useRef<HTMLCanvasElement>(null)
  const videoRef = useRef<HTMLVideoElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const diagramCanvasRef = useRef<HTMLCanvasElement>(null)

  const viewerRef = useRef<PearceStageViewer | null>(null)
  const trackerRef = useRef<HandTracker | null>(null)
  const gesturesRef = useRef<GestureEngine | null>(null)
  gesturesRef.current ??= new GestureEngine({ secondaryMenus: false, directManipulation: true })
  const hudRef = useRef<PearceHudRenderer | null>(null)
  const radialMenuRef = useRef<RadialMenuHandle | null>(null)
  const sfxRef = useRef<MicroSfx | null>(null)
  sfxRef.current ??= new MicroSfx()
  const perfMonitorRef = useRef<PearcePerfMonitor | null>(null)
  perfMonitorRef.current ??= new PearcePerfMonitor()
  const copilotBusRef = useRef<CopilotEventBus | null>(null)
  copilotBusRef.current ??= new CopilotEventBus()
  const copilotAdapterRef = useRef<CopilotSceneAdapter | null>(null)
  const copilotExecutorRef = useRef<CopilotCommandExecutor | null>(null)
  const [offGrid] = useOffGrid()
  const offlineVoiceRef = useRef<OfflineVoiceFallback | null>(null)
  if (!offlineVoiceRef.current) {
    offlineVoiceRef.current = new OfflineVoiceFallback()
  }
  const tourPlayerRef = useRef<TourPlayer | null>(null)
  const tourUnsubRef = useRef<(() => void) | null>(null)
  const [tourState, setTourState] = useState<TourPlayerState | null>(null)
  const tourStateRef = useRef<TourPlayerState | null>(null)
  tourStateRef.current = tourState
  const triggerBargeInRef = useRef<() => void>(() => {})
  const syntheticGestureRef = useRef<SyntheticGestureMode>('none')
  const loadSeqRef = useRef(0)
  const savedAssetsRef = useRef<PearceSavedAsset[]>(parseSavedAssets(initialAssetsJson))
  const modelMetaRef = useRef<{ modelId: string; modelTitle: string }>({
    modelId: MODEL_CATALOG[0]?.id ?? '2cylinder-engine',
    modelTitle: title || MODEL_CATALOG[0]?.name || '2-Cylinder engine',
  })

  const initialStateRef = useRef(readCadState(initialCadState))

  const [perfHudOpen, setPerfHudOpen] = useState(false)
  const [devManifestOpen, setDevManifestOpen] = useState(false)
  const [shareViewWithAi, setShareViewWithAi] = useState(false)
  const [manifest, setManifest] = useState<PartManifest | null>(null)
  const manifestRef = useRef<PartManifest | null>(null)
  manifestRef.current = manifest
  const [selectedManifestPartId, setSelectedManifestPartId] = useState<string | null>(null)
  const [commandCaption, setCommandCaption] = useState<string | null>(null)
  const [bargeInPrompt, setBargeInPrompt] = useState(false)
  const [onboardingVisible, setOnboardingVisible] = useState(true)
  const [onboardingSteps, setOnboardingSteps] = useState<OnboardingSteps>({
    grabTurn: false,
    openMenu: false,
    pullApart: false,
  })
  const onboardingDoneRef = useRef<OnboardingSteps>({
    grabTurn: false,
    openMenu: false,
    pullApart: false,
  })
  const [cameraUnavailable, setCameraUnavailable] = useState(false)
  const [renderMode, setRenderMode] = useState<RenderMode>('paper')
  const [interactionMode, setInteractionMode] = useState<InteractionMode>('VIEW')
  const [trackingState, setTrackingState] = useState<'off' | 'loading' | 'live' | 'error'>('off')
  const [trackingNote, setTrackingNote] = useState('')
  const [secondaryGestureMenus, setSecondaryGestureMenus] = useState(false)
  const [handsCount, setHandsCount] = useState(0)
  const [activeAction, setActiveAction] = useState<ActiveAction>('idle')
  const [statusLine, setStatusLine] = useState('Drag to orbit · enable hands for air control')
  const [sfxOn, setSfxOn] = useState(true)

  const [modelTitle, setModelTitle] = useState(title || '3D Inspection')
  const [modelFormat, setModelFormat] = useState<ModelFormat>('2D→3D')
  const [modelMeta, setModelMeta] = useState('')
  const [loadingText, setLoadingText] = useState('Preparing local 3D workspace…')
  const [stageError, setStageError] = useState('')
  const [loadError, setLoadError] = useState('')
  const [contextLost, setContextLost] = useState(false)
  const [sectionNorm, setSectionNorm] = useState(0.48)
  const [explodeNorm, setExplodeNorm] = useState(0)
  const explodeEditingUntil = useRef(0)
  const [selectedCatalogId, setSelectedCatalogId] = useState<string>('')
  const [draggingFile, setDraggingFile] = useState(false)
  const lastUiSyncValuesRef = useRef({
    handsCount: 0,
    activeAction: 'idle' as ActiveAction,
    statusLine: '',
  })
  const sourcePreviewRef = useRef<string | null>(
    initialPreview?.startsWith('data:image/') ? initialPreview : null
  )

  // Drawers
  const [partsOpen, setPartsOpen] = useState(false)
  const [parts, setParts] = useState<PartSummary[]>([])
  const [selectedPartId, setSelectedPartId] = useState<number | null>(null)
  const selectedPartIdRef = useRef<number | null>(null)
  selectedPartIdRef.current = selectedPartId

  // 2D -> 3D Synthesis Drawer
  const [diagramOpen, setDiagramOpen] = useState(false)
  const [diagramSource, setDiagramSource] = useState<DiagramSource | null>(null)
  const [diagramParams, setDiagramParams] = useState<Diagram2DParams>({ ...DEFAULT_DIAGRAM_PARAMS,
  })
  const [diagramAnalysis, setDiagramAnalysis] = useState<DiagramAnalysis | null>(null)
  const [diagramError, setDiagramError] = useState('')
  const [savedFeedback, setSavedFeedback] = useState(false)
  const [hoveredPartSummary, setHoveredPartSummary] = useState<{ name: string
    dimensions: string } | null>(null)
  const [tutorNote, setTutorNote] = useState<{ part: string
    text: string
    loading: boolean } | null>(null)
  const [reassemblyState, setReassemblyState] = useState<{
    active: boolean
    total: number
    fitted: PartSummary[]
    disassembled: PartSummary[]
    completed: boolean
  } | null>(null)
  const tutorReqSeqRef = useRef(0)
  const tutorAbortRef = useRef<AbortController | null>(null)
  const hoverKeepUntilRef = useRef(0)
  const dockHoveringRef = useRef(false)

  const refreshParts = useCallback(() => {
    const v = viewerRef.current
    if (!v) return
    setParts(v.getPartSummaries())
  }, [])

  const liveVoice = useLive3DVoice({
    apiKey,
    tutorStyle,
    workspaceKind: 'pearce',
    shareView: shareViewWithAi,
    systemPromptOverride: manifest
      ? buildCopilotSystemPrompt(manifest, tutorStyle, shareViewWithAi)
      : undefined,
    tools: manifest ? COPILOT_LIVE_TOOLS : PEARCE_LIVE_TOOLS,
    getContextSummary: () => {
      const v = viewerRef.current
      if (!v) return `Model: ${modelTitle} (${modelFormat})`
      if (copilotExecutorRef.current && manifestRef.current) {
        const st = copilotExecutorRef.current.getState().result
        return [
          `Model: ${modelTitle} (${modelFormat})`,
          modelMeta ? `Details: ${modelMeta}` : '',
          `State: ${JSON.stringify(st)}`,
        ]
          .filter(Boolean)
          .join('\n')
      }
      const t = v.getLiveTelemetry()
      const partList = t.parts
        .slice(0, 32)
        .map((p) => `#${p.id} "${p.name}" (${p.dimensions}${p.visible ? '' : ', hidden'})`)
        .join('; ')
      return [
        `Model: ${modelTitle} (${modelFormat})`,
        modelMeta ? `Details: ${modelMeta}` : '',
        `Shading: ${t.renderMode}, Mode: ${t.interactionMode}, Exploded: ${t.explodePercent}%, Section cut: ${t.sectionPercent}%, Zoom: ${t.zoomScale}x`,
        t.pinnedPart ? `Selected part: ${t.pinnedPart.name} (${t.pinnedPart.dimensions})` : '',
        t.hoveredPart ? `Hovered part: ${t.hoveredPart.name}` : '',
        t.isolatedPart ? `Isolated part: ${t.isolatedPart.name}` : '',
        partList ? `Parts (${t.parts.length}): ${partList}` : '',
      ]
        .filter(Boolean)
        .join('\n')
    },
    captureFrameJpegAsync: () => viewerRef.current?.captureLiveFrameJpegAsync() ?? Promise.resolve(null),
    onBargeIn: () => {
      triggerBargeInRef.current()
    },
    onToolCall: (name, args): Live3DToolResult => {
      const v = viewerRef.current
      if (!v) return { response: { ok: false, error: '3D viewer is not ready.' } }

      const exec = copilotExecutorRef.current
      if (exec && manifestRef.current !== null) {
        const res = executeCopilotToolCall(exec, name, args)
        const state = exec.getState().result
        if (state) {
          setInteractionMode(state.interactionMode as InteractionMode)
          if (state.section.active) setSectionNorm(v.getSectionNormalized())
        }
        refreshParts()
        sfxRef.current?.engage()
        return {
          response: { ...res } as Record<string, unknown>,
          actionLabel: res.caption || (res.ok ? name : res.error),
        }
      }

      switch (name) {
        case 'focus_part': {
          const query = String(args.partNameOrId ?? '')
          const isolate = Boolean(args.isolate)
          const matched = v.focusPartByQuery(query, isolate)
          if (!matched) {
            return {
              response: {
                ok: false,
                error: `No part matched "${query}".`,
                availableParts: v.getPartSummaries().map((p) => p.name),
              },
            }
          }
          setInteractionMode('INSPECT')
          setSelectedPartId(matched.id)
          refreshParts()
          sfxRef.current?.engage()
          return {
            response: { ok: true, focused: matched, isolated: isolate },
            actionLabel: isolate ? `Isolated: ${matched.name}` : `Focused: ${matched.name}`,
          }
        }
        case 'set_explode': {
          const amount = Math.max(0, Math.min(1, Number(args.amount ?? 0.72)))
          v.setExplodeAmount(amount)
          sfxRef.current?.engage()
          const pct = Math.round(amount * 100)
          return {
            response: { ok: true, explodePercent: pct },
            actionLabel: pct > 0 ? `Exploded ${pct}%` : 'Reassembled',
          }
        }
        case 'set_section': {
          const enabled = Boolean(args.enabled)
          const nextMode: InteractionMode = enabled ? 'SECTION' : 'VIEW'
          setInteractionMode(nextMode)
          v.setInteractionMode(nextMode)
          if (enabled && typeof args.position === 'number' && Number.isFinite(args.position)) {
            const clamped = Math.max(0.05, Math.min(0.95, args.position))
            setSectionNorm(clamped)
            v.setSectionNormalized(clamped)
          } else if (enabled) {
            setSectionNorm(v.getSectionNormalized())
          }
          sfxRef.current?.modeSwitch()
          return {
            response: {
              ok: true,
              sectionActive: enabled,
              position: Number(v.getSectionNormalized().toFixed(2)),
            },
            actionLabel: enabled ? 'Section cut active' : 'Section cut off',
          }
        }
        case 'set_render_mode': {
          const mode = String(args.mode ?? 'paper') as RenderMode
          if (!['paper', 'machined', 'blueprint', 'xray'].includes(mode)) {
            return { response: { ok: false, error: `Unknown render mode "${mode}"` } }
          }
          setRenderMode(mode)
          v.setRenderMode(mode)
          sfxRef.current?.modeSwitch()
          const labelMap: Record<RenderMode, string> = {
            paper: 'Paper view',
            machined: 'Machined view',
            blueprint: 'Blueprint view',
            xray: 'X-Ray view',
          }
          return {
            response: { ok: true, renderMode: mode },
            actionLabel: labelMap[mode],
          }
        }
        case 'set_camera_view': {
          const view = String(args.view ?? 'isometric') as
            | 'isometric'
            | 'front'
            | 'back'
            | 'left'
            | 'right'
            | 'top'
            | 'bottom'
          v.setCameraView(view)
          return {
            response: { ok: true, view },
            actionLabel: `View: ${view}`,
          }
        }
        case 'reset_view': {
          setSelectedPartId(null)
          setInteractionMode('VIEW')
          v.endReassemblyChallenge(true)
          setReassemblyState(null)
          v.setInteractionMode('VIEW')
          v.resetView(false)
          refreshParts()
          sfxRef.current?.reset()
          return {
            response: { ok: true },
            actionLabel: 'Reset 3D view',
          }
        }
        case 'disassemble_part': {
          const query = String(args.partNameOrId ?? '')
          const distance = typeof args.distance === 'number' ? args.distance : 0.95
          const pulled = v.disassemblePartByQuery(query, distance)
          if (!pulled) {
            return {
              response: {
                ok: false,
                error: `No part matched "${query}".`,
                availableParts: v.getPartSummaries().map((p) => p.name),
              },
            }
          }
          setInteractionMode('INSPECT')
          setSelectedPartId(pulled.id)
          refreshParts()
          sfxRef.current?.engage()
          return {
            response: {
              ok: true,
              disassembledPart: pulled,
              assemblyStatus: v.getAssemblyStatus(),
            },
            actionLabel: `Pulled out: ${pulled.name}`,
          }
        }
        case 'reassemble_part': {
          const query = String(args.partNameOrId ?? '')
          const fitted = v.reassemblePartByQuery(query)
          if (!fitted) {
            return {
              response: {
                ok: false,
                error: `No part matched "${query}".`,
                availableParts: v.getPartSummaries().map((p) => p.name),
              },
            }
          }
          refreshParts()
          sfxRef.current?.engage()
          const st = v.getAssemblyStatus()
          if (st.challengeActive || reassemblyState?.active) {
            setReassemblyState({
              active: true,
              total: st.total,
              fitted: st.fitted,
              disassembled: st.disassembled,
              completed: st.disassembled.length === 0,
            })
          }
          return {
            response: { ok: true, fittedPart: fitted, assemblyStatus: st },
            actionLabel: `Fitted: ${fitted.name}`,
          }
        }
        case 'start_reassembly_challenge': {
          const started = v.startReassemblyChallenge()
          setInteractionMode('INSPECT')
          setSelectedPartId(null)
          refreshParts()
          sfxRef.current?.modeSwitch()
          const st = v.getAssemblyStatus()
          setReassemblyState({
            active: true,
            total: st.total,
            fitted: st.fitted,
            disassembled: st.disassembled,
            completed: false,
          })
          return {
            response: {
              ok: true,
              challengeStarted: true,
              totalParts: started.totalParts,
              disassembledParts: started.partNames,
            },
            actionLabel: `Rebuild challenge (${started.totalParts} parts)`,
          }
        }
        case 'get_assembly_status': {
          return {
            response: { ok: true, ...v.getAssemblyStatus() },
          }
        }
        default:
          return { response: { ok: false, error: `Unknown tool "${name}"` } }
      }
    },
  })
  const liveVoiceRef = useRef(liveVoice)
  liveVoiceRef.current = liveVoice

  triggerBargeInRef.current = () => {
    const liveInterrupted = liveVoiceRef.current.bargeIn()
    const offlineWasSpeaking = offlineVoiceRef.current?.isSpeaking ?? false
    if (offlineWasSpeaking) offlineVoiceRef.current?.stop()
    const tourWasPlaying = tourStateRef.current?.status === 'playing'
    if (tourWasPlaying) tourPlayerRef.current?.interrupt()
    if (liveInterrupted || offlineWasSpeaking || tourWasPlaying) {
      setBargeInPrompt(true)
    }
  }

  const applyLoadedModel = useCallback(
    (res: LoadedModelResult, credit: string) => {
      const v = viewerRef.current
      if (!v) return
      const count = v.setModel(res.root, res.mmPerUnit, res.hasRealUnits,
        res.root.userData.chalkSourceId || `model:${res.name}`
      )
      setSelectedPartId(null)
      setModelTitle(res.name)
      setModelFormat(res.format)
      const meta: string[] = [`${count} ${count === 1 ? 'part' : 'parts'}`]
      if (res.brepFaceCount > 0) meta.push(`${res.brepFaceCount} B-Rep faces`)
      else meta.push(`${(res.triangleCount / 1000).toFixed(1)}k tris`)
      if (res.hasRealUnits) {
        const [x, y, z] = res.envelopeMm
        const fmt = (n: number) => (n >= 100 ? n.toFixed(0) : n.toFixed(1))
        meta.push(`${fmt(x)}×${fmt(y)}×${fmt(z)} mm`)
      }
      if (credit) meta.push(credit)
      setModelMeta(meta.join(' · '))
      refreshParts()
    },
    [refreshParts]
  )

  const loadCatalogAsset = useCallback(
    async (item: (typeof MODEL_CATALOG)[number], seq: number): Promise<boolean> => {
      const [rawRes, loadedManifest] = await Promise.all([
        loadModelFromUrl(item.url, item.name),
        loadPartManifest(item.id),
      ])
      if (seq !== loadSeqRef.current) return false
      let res = rawRes
      res.root.userData.chalkSourceId = `catalog:${item.id}`
      if (loadedManifest) {
        res = {
          ...rawRes,
          root: mergeLogicalParts(rawRes.root, loadedManifest, true),
        }
        res.root.userData.chalkSourceId = `catalog:${item.id}`
      }
      modelMetaRef.current = { modelId: item.id, modelTitle: item.name }
      setManifest(loadedManifest)
      setSelectedManifestPartId(null)
      copilotExecutorRef.current?.setManifest(loadedManifest ?? EMPTY_MANIFEST)
      applyLoadedModel(res, item.credit)

      tourUnsubRef.current?.()
      tourUnsubRef.current = null
      tourPlayerRef.current?.stop()
      tourPlayerRef.current = null
      setTourState(null)

      const tourScript = loadedManifest
        ? await loadTourScript(item.id, undefined, loadedManifest)
        : null
      if (seq !== loadSeqRef.current) return false
      if (tourScript && copilotExecutorRef.current) {
        const player = new TourPlayer({
          script: tourScript,
          executor: copilotExecutorRef.current,
          events: copilotBusRef.current!,
          speak: (text, onEnd) => {
            setCommandCaption(text)
            offlineVoiceRef.current?.speak(text, onEnd)
          },
          stopSpeech: () => {
            offlineVoiceRef.current?.stop()
            liveVoiceRef.current.bargeIn()
          },
        })
        tourUnsubRef.current = player.subscribe((next) => {
          setTourState(next)
          if (next.status === 'interrupted') setBargeInPrompt(true)
        })
        tourPlayerRef.current = player
        setTourState(player.getState())
      }
      return true
    },
    [applyLoadedModel]
  )

  const loadCatalogById = useCallback(
    async (
      catalogId: string,
      preservePreset?: SpatialWidgetPreset | null,
      persist = true
    ): Promise<boolean> => {
      const item = MODEL_CATALOG.find((m) => m.id === catalogId) ?? MODEL_CATALOG[0]
      const seq = ++loadSeqRef.current
      tutorAbortRef.current?.abort()
      setTutorNote(null)
      setSelectedCatalogId(item.id)
      setLoadError('')
      setLoadingText(
        item.format === 'STEP' || item.format === 'IGES'
          ? `Tessellating ${item.name} with local OpenCASCADE…`
          : `Loading ${item.name}…`
      )
      try {
        const ok = await loadCatalogAsset(item, seq)
        if (!ok) return false
        if (persist) {
          const nextRev = (savedAssetsRef.current[0]?.assetsRevision ?? 0) + 1
          savedAssetsRef.current = [
            {
              version: 1,
              kind: 'catalog',
              destination: 'new',
              catalogId: item.id,
              assetsRevision: nextRev,
              ...(preservePreset ? { spatialPreset: preservePreset } : {}),
              assets: [],
              status: 'ready',
            },
          ]
          onUpdateAttachment?.({
            title: item.name,
            cadState: null,
            assets: savedAssetsRef.current,
            status: 'ready',
          })
        }
        setLoadingText('')
        return true
      } catch (err) {
        if (seq !== loadSeqRef.current) return false
        setLoadingText('')
        setLoadError(err instanceof Error ? err.message : 'Could not load 3D model')
        return false
      }
    },
    [loadCatalogAsset, onUpdateAttachment]
  )

  const loadCatalogByIdRef = useRef(loadCatalogById)
  loadCatalogByIdRef.current = loadCatalogById
  const handleInteractionModeRef = useRef<(mode: InteractionMode) => void>(() => {})

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return
      const target = e.target as HTMLElement | null
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return
      }
      if (e.key === 'p' || e.key === 'P') {
        e.preventDefault()
        setPerfHudOpen((v) => !v)
      } else if (e.key === '1') {
        e.preventDefault()
        handleInteractionModeRef.current('VIEW')
      } else if (e.key === '2') {
        e.preventDefault()
        handleInteractionModeRef.current('SECTION')
      } else if (e.key === '3') {
        e.preventDefault()
        handleInteractionModeRef.current('INSPECT')
      } else if (e.key === '4') {
        e.preventDefault()
        handleInteractionModeRef.current('EXPLODE')
      } else if (e.key === 'e' || e.key === 'E') {
        e.preventDefault()
        viewerRef.current?.toggleExplode()
        sfxRef.current?.engage()
      } else if (e.key === 'l' || e.key === 'L') {
        e.preventDefault()
        setDevManifestOpen((v) => !v)
      } else if (e.key === 't' || e.key === 'T') {
        e.preventDefault()
        if (isNetworkBlocked()) {
          setBargeInPrompt(false)
          tourPlayerRef.current?.start(0)
        } else {
          liveVoiceRef.current.toggle()
        }
      } else if (e.key === 'r' || e.key === 'R') {
        e.preventDefault()
        setSelectedPartId(null)
        viewerRef.current?.endReassemblyChallenge(true)
        setReassemblyState(null)
        viewerRef.current?.resetView(false)
        handleInteractionModeRef.current('VIEW')
        refreshParts()
        sfxRef.current?.reset()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  // Recompute 2D analysis preview whenever source or params change
  useEffect(() => {
    if (!diagramSource) return
    try {
      const analysis = analyzeDiagram(
        diagramSource.gray,
        diagramSource.width,
        diagramSource.height,
        diagramParams
      )
      setDiagramAnalysis(analysis)
      setDiagramError('')
      if (diagramCanvasRef.current) {
        renderDiagramPreview(diagramCanvasRef.current, analysis, diagramParams)
      }
    } catch (err) {
      setDiagramError(err instanceof Error ? err.message : 'Could not trace diagram')
    }
  }, [diagramSource, diagramParams, diagramOpen])

  // Boot Three.js stage, HUD canvas, hand tracker, and auto-load Chalk attachment content
  useEffect(() => {
    const stage = stageRef.current
    const hudCanvas = hudCanvasRef.current
    const video = videoRef.current
    if (!stage || !hudCanvas || !video) return

    let viewer: PearceStageViewer
    let hud: PearceHudRenderer
    let tracker: HandTracker
    try {
      viewer = new PearceStageViewer(stage)
      hud = new PearceHudRenderer(hudCanvas, stage)
      tracker = new HandTracker(video)
    } catch (err) {
      setLoadingText('')
      setStageError(
        err instanceof Error
          ? err.message
          : 'WebGL is temporarily unavailable on this device. Close other tabs or retry.'
      )
      return
    }
    viewerRef.current = viewer
    hudRef.current = hud
    trackerRef.current = tracker

    const copilotAdapter = viewer.createCopilotSceneAdapter(() => modelMetaRef.current)
    copilotAdapterRef.current = copilotAdapter
    const copilotBus = copilotBusRef.current!
    const copilotExecutor = new CopilotCommandExecutor(
      manifestRef.current ?? EMPTY_MANIFEST,
      copilotAdapter,
      copilotBus
    )
    copilotExecutorRef.current = copilotExecutor

    const unsubscribeBus = copilotBus.on('commandExecuted', (ev) => {
      if (ev.result.caption) {
        setCommandCaption(ev.result.caption)
      }
      const st = copilotExecutor.getState().result
      if (st) {
        setInteractionMode(st.interactionMode as InteractionMode)
        if (st.section.active) setSectionNorm(viewer.getSectionNormalized())
        setSelectedManifestPartId(st.selectedPartId)
      }
      refreshParts()
    })

    tracker.setOnFrameProcessed((nowMs, latencyMs, _hands, delegate) => {
      perfMonitorRef.current?.recordTracking(nowMs, latencyMs, delegate)
    })
    viewer.setOnQualityTierChange((tier) => {
      perfMonitorRef.current?.setQualityTier(tier)
    })
    viewer.setOnContextLost((lost) => setContextLost(lost))
    viewer.setOnPartSelected((partId) => {
      setSelectedPartId(partId)
      const picked = partId !== null ? viewer.getPartSummary(partId) : null
      liveVoiceRef.current.notifyInteraction(
        picked ? `Student clicked part "${picked.name}" (${picked.dimensions}).` : 'Student cleared part selection.'
      )
    })
    viewer.setOnInteraction((reason) => {
      liveVoiceRef.current.notifyInteraction(`Student ${reason}.`)
    })
    viewer.setOnPartReassembled((part, st) => {
      sfxRef.current?.engage()
      const completed = st.disassembled.length === 0
      setReassemblyState({
        active: true,
        total: st.total,
        fitted: st.fitted,
        disassembled: st.disassembled,
        completed,
      })
      const remaining = st.disassembled.map((p) => p.name).join(', ')
      liveVoiceRef.current.notifyInteraction(
        completed
          ? `Student fitted the final piece "${part.name}" (${st.fitted.length}/${st.total} assembled — complete!). Congratulate them and briefly ask them to summarize why the assembly order mattered.`
          : `Student fitted "${part.name}" back into the assembly (${st.fitted.length}/${st.total} fitted). Remaining disassembled: ${remaining}. Briefly ask them why they fitted "${part.name}" at this step.`
      )
    })

    let rafId = 0
    let hasPrevFrame = false
    let prev = performance.now()
    let lastUiSync = 0

    const tick = (now: number) => {
      rafId = requestAnimationFrame(tick)
      const tickStart = performance.now()
      const rawFrameMs = hasPrevFrame ? now - prev : 0
      const dt = Math.min((now - prev) / 1000, 0.05)
      prev = now

      const synthMode = syntheticGestureRef.current
      const snap =
        synthMode !== 'none' ? buildSyntheticSnapshot(synthMode, now) : tracker.getSnapshot(now)
      const g = gesturesRef.current!.update(
        snap,
        viewer.currentInteractionMode,
        viewer.explodeFactor,
        viewer.hasHoveredPart
      )

      if (g.clutchStarted) {
        sfxRef.current?.engage()
        triggerBargeInRef.current()
      }
      if (g.clutchReleased) sfxRef.current?.release()

      const obs = onboardingDoneRef.current
      let obsChanged = false
      if (!obs.grabTurn && g.action === 'rotate' && !g.settling) {
        obs.grabTurn = true
        obsChanged = true
      }
      if (!obs.openMenu && g.action === 'radial_menu') {
        obs.openMenu = true
        obsChanged = true
      }
      if (!obs.pullApart && g.action === 'explode') {
        obs.pullApart = true
        obsChanged = true
      }
      if (obsChanged) {
        setOnboardingSteps({ ...obs })
      }
      if (g.radialSelected) {
        if (g.radialSelected === 'RESET') {
          setSelectedPartId(null)
          viewer.resetView(false)
          handleInteractionModeRef.current('VIEW')
          setParts(viewer.getPartSummaries())
          sfxRef.current?.reset()
        } else {
          handleInteractionModeRef.current(g.radialSelected)
        }
      }
      if (g.cycleModeTriggered) {
        const next = viewer.cycleInteractionMode()
        setInteractionMode(next)
        sfxRef.current?.modeSwitch()
      }
      if (g.resetTriggered) {
        setSelectedPartId(null)
        viewer.resetView(false)
        setParts(viewer.getPartSummaries())
        sfxRef.current?.reset()
      }

      radialMenuRef.current?.update(g, viewer.isDarkTheme)
      viewer.applyGestureFrame(g, now, dt)
      viewer.render(now, dt, snap.activeCount)

      const showCallout =
        viewer.currentInteractionMode === 'INSPECT' || selectedPartIdRef.current !== null
      const callout = showCallout ? viewer.getActivePartCallout() : null
      hud.render(snap, g, callout, viewer.isDarkTheme)

      if (hasPrevFrame) {
        const stats = viewer.getRenderStats()
        perfMonitorRef.current?.recordFrame(
          now,
          rawFrameMs,
          performance.now() - tickStart,
          stats.drawCalls,
          stats.triangles,
          stats.pixelRatio
        )
      }
      hasPrevFrame = true

      if (now - lastUiSync > 90) {
        lastUiSync = now
        const last = lastUiSyncValuesRef.current
        if (now > explodeEditingUntil.current) {
          const amount = Math.round(viewer.explodeFactor * 1000) / 1000
          setExplodeNorm(current => Math.abs(current - amount) > .002 ? amount : current)
        }
        if (last.handsCount !== snap.activeCount) {
          last.handsCount = snap.activeCount
          setHandsCount(snap.activeCount)
        }
        if (last.activeAction !== g.action) {
          last.activeAction = g.action
          setActiveAction(g.action)
        }
        if (callout) {
          hoverKeepUntilRef.current = now + 2200
          setHoveredPartSummary((prev) =>
            prev && prev.name === callout.name && prev.dimensions === callout.dimensions
              ? prev
              : { name: callout.name, dimensions: callout.dimensions }
          )
        } else if (!dockHoveringRef.current && now > hoverKeepUntilRef.current) {
          setHoveredPartSummary((prev) => (prev ? null : prev))
        }
        let nextStatus: string
        if (viewer.currentInteractionMode === 'SECTION') {
          const val = viewer.sectionOffsetMm.toFixed(1)
          const sign = viewer.sectionOffsetMm >= 0 ? '+' : ''
          const unit = viewer.usesRealUnits ? 'mm' : 'u'
          nextStatus = `Section · Y ${sign}${val} ${unit}`
        } else if (callout) {
          nextStatus = `Inspect · ${callout.name} (${callout.dimensions})`
        } else if (viewer.explodeFactor > 0.02 && g.action === 'idle') {
          nextStatus = `Exploded ${Math.round(viewer.explodeFactor * 100)}%`
        } else {
          nextStatus = actionLabel(g.action, viewer.currentInteractionMode)
        }
        if (last.statusLine !== nextStatus) {
          last.statusLine = nextStatus
          setStatusLine(nextStatus)
        }
      }
    }
    rafId = requestAnimationFrame(tick)

    // Hydrate from Chalk attachment props (catalog model, uploaded 2D diagrams, or cropped drawing)
    const savedEntries = parseSavedAssets(initialAssetsJson)
    const initialPreset = normalizeSpatialPreset(
      savedEntries.find((e) => e.spatialPreset)?.spatialPreset
    )
    let restoredState = false
    const applySpatialPreset = () => {
      const saved = initialStateRef.current
      if (saved && !restoredState) {
        restoredState = true
        viewer.restoreAssemblyState(saved)
        setRenderMode(saved.renderMode)
        setInteractionMode(saved.interactionMode)
        setSectionNorm(viewer.getSectionNormalized())
        if (saved.interactionMode === 'INSPECT') setPartsOpen(true)
        setSelectedPartId(viewer.selectedPartId)
        refreshParts()
        return
      }
      if (!initialPreset) return
      if (initialPreset.renderMode) {
        setRenderMode(initialPreset.renderMode)
        viewer.setRenderMode(initialPreset.renderMode)
      }
      if (initialPreset.interactionMode) {
        setInteractionMode(initialPreset.interactionMode)
        viewer.setInteractionMode(initialPreset.interactionMode)
        if (initialPreset.interactionMode === 'INSPECT') setPartsOpen(true)
      }
      if (initialPreset.exploded) {
        viewer.setExploded(true)
      }
    }
    const seq = ++loadSeqRef.current
    let disposed = false

    void (async () => {
      try {
        const parametricEntry = savedEntries.find((e) => e.parametricSpec)
        const catalogEntry = savedEntries.find((e) => e.catalogId)
        const allAssets = savedEntries.flatMap((e) =>
          (e.assets || []).map((a) => ({
            ...a,
            diagramParams: e.diagramParams,
            sourceKind: e.kind,
          }))
        )
        const imageItems = allAssets
          .filter((a) => a.sourceKind !== 'cad' && a.dataUrl?.startsWith('data:image/'))
          .map((a, index) => ({ ...a, id: cadAssetId(a, index) }))
        const cadItems = allAssets.filter((a) => a.sourceKind === 'cad' && a.dataUrl)
        if (cadItems.length) {
          const files = await Promise.all(
            cadItems.map(
              async (a) =>
                new File([await (await fetch(a.dataUrl)).blob()], a.name, {
                  type: a.mimeType,
                })
            )
          )
          const res = await loadModelsFromFiles(files)
          if (seq !== loadSeqRef.current) return
          res.root.userData.chalkSourceId = `cad:${cadItems.map((a, i) => cadAssetId(a, i)).join('|')}`
          applyLoadedModel(res, 'Saved local CAD file')
          for (const img of imageItems) {
            const synth = await synthesizeDiagramFromDataUrl(
              img.dataUrl,
              img.name,
              img.diagramParams
            )
            if (seq !== loadSeqRef.current) return
            viewer.addPartToAssembly(
              synth.group,
              img.name,
              img.diagramParams?.assemblyScale ?? 0.52,
              img.id
            )
          }
          applySpatialPreset()
          refreshParts()
          setLoadingText('')
          return
        }

        if (parametricEntry?.parametricSpec) {
          try {
            const spec = validateParametricSpec(parametricEntry.parametricSpec)
            const group = buildParametricAssembly(spec)
            if (seq !== loadSeqRef.current) return
            const count = viewer.setModelFromObject(group, spec.title, 'parametric-base')
            setSelectedPartId(null)
            setSelectedCatalogId('')
            setModelTitle(spec.title)
            setModelFormat('PARAMETRIC')
            const originLabel = parametricEntry.specSource === 'gemini' ? 'Gemini' : 'Local'
            setModelMeta(
              `${count} ${count === 1 ? 'part' : 'parts'} · Parametric · ${originLabel}`
            )
            // The parametric entry's image is its source sketch, not an extra component.
            // Hydrate appended components before restoring their saved transforms/removals.
            for (const img of imageItems.filter((item) => item.sourceKind !== 'parametric')) {
              const synth = await synthesizeDiagramFromDataUrl(
                img.dataUrl,
                img.name,
                img.diagramParams
              )
              if (disposed || seq !== loadSeqRef.current) return
              viewer.addPartToAssembly(
                synth.group,
                img.name,
                img.diagramParams?.assemblyScale ?? 0.52,
                img.id
              )
            }
            refreshParts()
            applySpatialPreset()
            setLoadingText('')
            // Keep the source sketch decoded in the background so the 2D→3D drawer stays usable.
            if (imageItems[0]) {
              const first = imageItems[0]
              void decodeImageDataUrl(first.dataUrl, first.name)
                .then((src) => {
                  if (disposed || seq !== loadSeqRef.current) return
                  setDiagramSource(src)
                  setDiagramParams({
                    ...DEFAULT_DIAGRAM_PARAMS,
                    preserveStrokes: true,
                    ...(parametricEntry.diagramParams || {}),
                  })
                })
                .catch(() => {})
            }
            return
          } catch {
            // Corrupt or unsupported parametric spec falls through cleanly to catalog / 2D→3D crop.
          }
        }

        if (catalogEntry?.catalogId) {
          const item =
            MODEL_CATALOG.find((m) => m.id === catalogEntry.catalogId) ?? MODEL_CATALOG[0]
          setSelectedCatalogId(item.id)
          setLoadingText(`Loading ${item.name}…`)
          const ok = await loadCatalogAsset(item, seq)
          if (!ok || seq !== loadSeqRef.current) return

          // Also merge any 2D diagram components added to this CAD attachment
          for (const img of imageItems) {
            try {
              const synth = await synthesizeDiagramFromDataUrl(
                img.dataUrl,
                img.name,
                img.diagramParams
              )
              if (seq !== loadSeqRef.current) return
              viewer.addPartToAssembly(
                synth.group,
                img.name,
                img.diagramParams?.assemblyScale ?? 0.52,
                img.id
              )
            } catch (cause) {
              throw new Error(
                `Could not restore component "${img.name}": ${cause instanceof Error ? cause.message : 'invalid image'}`
              )
            }
          }
          refreshParts()
          applySpatialPreset()
          setLoadingText('')
          return
        }

        if (imageItems.length > 0) {
          setLoadingText(`Synthesizing 3D geometry from ${imageItems[0].name}…`)
          const first = imageItems[0]
          const src = await decodeImageDataUrl(first.dataUrl, first.name)
          if (seq !== loadSeqRef.current) return
          const initialDiagramParams: Diagram2DParams = {
            ...DEFAULT_DIAGRAM_PARAMS,
            ...(savedEntries[0]?.diagramParams || {}),
          }
          const baseAnalysis = analyzeDiagram(src.gray, src.width, src.height, initialDiagramParams)
          const params: Diagram2DParams = {
            ...initialDiagramParams,
            mode:
              savedEntries[0]?.diagramParams?.mode ??
              initialPreset?.convertMode ??
              baseAnalysis.recommendedMode,
          }
          setDiagramSource(src)
          setDiagramParams(params)
          const baseGroup = build3DFromDiagram(baseAnalysis, params, src.name)
          viewer.setModelFromObject(baseGroup, src.name, first.id)
          setModelTitle(src.name)
          setModelFormat('2D→3D')
          setModelMeta(
            `${params.mode === 'revolve' ? 'Revolved 360°' : 'Extruded'} · ${baseAnalysis.holeCount} holes · Local`
          )

          // Merge every additional 2D diagram image attached to this model!
          for (let i = 1; i < imageItems.length; i++) {
            const extra = imageItems[i]
            try {
              const synth = await synthesizeDiagramFromDataUrl(
                extra.dataUrl,
                extra.name,
                extra.diagramParams
              )
              if (seq !== loadSeqRef.current) return
              viewer.addPartToAssembly(
                synth.group,
                extra.name,
                extra.diagramParams?.assemblyScale ?? 0.52,
                extra.id
              )
            } catch (cause) {
              throw new Error(
                `Could not restore component "${extra.name}": ${cause instanceof Error ? cause.message : 'invalid image'}`
              )
            }
          }
          if (imageItems.length > 1) {
            setModelMeta(`${imageItems.length} merged 2D→3D parts · Inspect to position`)
            setPartsOpen(true)
          }
          refreshParts()
          applySpatialPreset()
          setLoadingText('')
          return
        }

        // If the attachment came from lassoing a notebook drawing (e.g. Spur gears or custom sketch)
        if (initialPreview?.startsWith('data:image/')) {
          setLoadingText('Converting notebook diagram to 3D…')
          try {
            const src = await decodeImageDataUrl(initialPreview, title || 'Notebook diagram')
            if (seq !== loadSeqRef.current) return
            const analysis = analyzeDiagram(
              src.gray,
              src.width,
              src.height,
              DEFAULT_DIAGRAM_PARAMS
            )
            if (analysis.solidCount > 0) {
              const params: Diagram2DParams = {
                ...DEFAULT_DIAGRAM_PARAMS,
                mode: initialPreset?.convertMode ?? analysis.recommendedMode,
              }
              setDiagramSource(src)
              setDiagramParams(params)
              const group = build3DFromDiagram(analysis, params, src.name)
              viewer.setModelFromObject(
                group,
                src.name,
                cadAssetId({ name: src.name, dataUrl: initialPreview }, 0)
              )
              setModelTitle(title || 'Notebook diagram')
              setModelFormat('2D→3D')
              setModelMeta(
                `From notebook · ${analysis.solidCount} solid · ${analysis.holeCount} holes`
              )
              refreshParts()
              applySpatialPreset()
              setLoadingText('')
              return
            }
          } catch {
            /* Fall back cleanly to Gearbox CAD assembly */
          }
        }

        // Never overwrite the attachment's own saved data with the fallback catalog model.
        const loadedFallback = await loadCatalogById(MODEL_CATALOG[0].id, initialPreset, false)
        if (loadedFallback && !disposed) {
          if (!savedAssetsRef.current.length)
            savedAssetsRef.current = [
              {
                version: 1,
                kind: 'catalog',
                destination: 'new',
                catalogId: MODEL_CATALOG[0].id,
                assets: [],
                status: 'ready',
              },
            ]
          applySpatialPreset()
        }
      } catch (err) {
        setLoadingText('')
        const msg =
          err instanceof Error
            ? err.message
            : 'Could not convert this drawing to 3D. Open 2D→3D to adjust Threshold or choose a CAD model.'
        setDiagramError(msg)
        setStageError(msg)
        setStatusLine(msg)
      }
    })()

    const perfWin = window as unknown as Record<string, unknown>
    const perfBridge = {
      getSnapshot: () => perfMonitorRef.current?.getSnapshot() ?? null,
      reset: () => perfMonitorRef.current?.reset(),
      setHudVisible: (open: boolean) => setPerfHudOpen(open),
      setSyntheticGesture: (mode: SyntheticGestureMode) => {
        syntheticGestureRef.current = mode
        gesturesRef.current?.reset()
      },
      setInteractionMode: (mode: InteractionMode) => handleInteractionModeRef.current(mode),
      loadCatalog: (id: string) => loadCatalogByIdRef.current(id, null, false),
      startTracking: async () => {
        await tracker.start()
        if (trackerRef.current === tracker) {
          perfMonitorRef.current?.setTrackingDelegate(tracker.delegate)
          setTrackingState('live')
        }
        return tracker.delegate
      },
      stopTracking: () => {
        tracker.stop()
        perfMonitorRef.current?.setTrackingDelegate('off')
        gesturesRef.current?.reset()
        setTrackingState('off')
      },
      getParts: () => viewer.getPartSummaries(),
      selectFirstPart: () => {
        const first = viewer.getPartSummaries()[0]
        if (first) {
          setSelectedPartId(first.id)
          viewer.setPinnedPart(first.id)
        }
        return first ?? null
      },
    }
    perfWin.__pearcePerf = perfBridge
    perfWin.__pearceCopilot = {
      getPartScreenAnchors: () => viewer.getPartScreenAnchors(),
      events: copilotBus,
      getState: () => copilotExecutor.getState().result ?? copilotAdapter.getState(),
      getManifest: () => manifestRef.current,
    }

    return () => {
      if (perfWin.__pearcePerf === perfBridge) delete perfWin.__pearcePerf
      delete perfWin.__pearceCopilot
      unsubscribeBus()
      tourUnsubRef.current?.()
      tourUnsubRef.current = null
      tourPlayerRef.current?.stop()
      tourPlayerRef.current = null
      offlineVoiceRef.current?.stop()
      copilotExecutorRef.current = null
      copilotAdapterRef.current = null
      disposed = true
      loadSeqRef.current++
      tutorReqSeqRef.current++
      tutorAbortRef.current?.abort()
      tutorAbortRef.current = null
      cancelAnimationFrame(rafId)
      tracker.dispose()
      sfxRef.current?.dispose()
      hud.dispose()
      viewer.dispose()
      viewerRef.current = null
      hudRef.current = null
      trackerRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const toggleTracking = async () => {
    const tracker = trackerRef.current
    if (!tracker || trackingState === 'loading') return
    if (tracker.isRunning) {
      tracker.stop()
      perfMonitorRef.current?.setTrackingDelegate('off')
      gesturesRef.current?.reset()
      setTrackingState('off')
      setTrackingNote('')
      return
    }
    setTrackingState('loading')
    setTrackingNote('')
    try {
      await tracker.start()
      if (trackerRef.current !== tracker) return
      perfMonitorRef.current?.setTrackingDelegate(tracker.delegate)
      setCameraUnavailable(false)
      setTrackingState('live')
      sfxRef.current?.engage()
    } catch (err) {
      if (trackerRef.current !== tracker) return
      setCameraUnavailable(true)
      setTrackingState('error')
      setTrackingNote(
        err instanceof Error ? err.message : 'Camera unavailable — mouse & touch active'
      )
    }
  }

  const handleRenderMode = (mode: RenderMode) => {
    setRenderMode(mode)
    viewerRef.current?.setRenderMode(mode)
    liveVoiceRef.current.notifyInteraction(`Student switched shading to ${mode}.`)
  }

  const handleInteractionMode = (mode: InteractionMode) => {
    onboardingDoneRef.current.openMenu = true
    setOnboardingSteps({ ...onboardingDoneRef.current })
    gesturesRef.current?.reset()
    setInteractionMode(mode)
    viewerRef.current?.setInteractionMode(mode)
    if (mode === 'SECTION' && viewerRef.current) {
      setSectionNorm(viewerRef.current.getSectionNormalized())
    }
    sfxRef.current?.modeSwitch()
    liveVoiceRef.current.notifyInteraction(`Student switched interaction mode to ${mode}.`)
  }
  handleInteractionModeRef.current = handleInteractionMode

  const handleIncomingFiles = async (files: FileList | File[]) => {
    const list = Array.from(files)
    if (list.length === 0) return

    const has3D = list.some((f) =>
      /\.(step|stp|iges|igs|brep|brp|glb|gltf|stl|obj)$/i.test(f.name)
    )
    const imgFile = list.find(isImageFile)
    if (!has3D && imgFile) {
      try {
        const src = await decodeImageFile(imgFile)
        const analysis = analyzeDiagram(src.gray, src.width, src.height, DEFAULT_DIAGRAM_PARAMS)
        setDiagramSource(src)
        setDiagramParams({
          ...DEFAULT_DIAGRAM_PARAMS,
          mode: analysis.recommendedMode,
        })
        setDiagramOpen(true)
      } catch (err) {
        setLoadError(err instanceof Error ? err.message : 'Could not decode image')
      }
      return
    }

    const seq = ++loadSeqRef.current
    setSelectedCatalogId('')
    setLoadError('')
    setLoadingText('Importing CAD model locally…')
    try {
      const res = await loadModelsFromFiles(list)
      if (seq !== loadSeqRef.current) return
      const assets = await Promise.all(
        list.map(async (file) => ({
          id: crypto.randomUUID(),
          name: file.name,
          mimeType: file.type || 'application/octet-stream',
          dataUrl: await new Promise<string>((resolve, reject) => {
            const reader = new FileReader()
            reader.onload = () => resolve(String(reader.result))
            reader.onerror = () => reject(new Error('Could not save CAD file'))
            reader.readAsDataURL(file)
          }),
        }))
      )
      if (seq !== loadSeqRef.current) return
      res.root.userData.chalkSourceId = `cad:${assets.map((a) => a.id).join('|')}`
      modelMetaRef.current = { modelId: `cad:${res.name}`, modelTitle: res.name }
      setManifest(null)
      setSelectedManifestPartId(null)
      copilotExecutorRef.current?.setManifest(EMPTY_MANIFEST)
      tourUnsubRef.current?.()
      tourUnsubRef.current = null
      tourPlayerRef.current?.stop()
      tourPlayerRef.current = null
      setTourState(null)
      applyLoadedModel(res, 'Local CAD file')
      savedAssetsRef.current = [
        {
          version: 1,
          kind: 'cad',
          destination: 'new',
          assets,
          status: 'ready',
        },
      ]
      onUpdateAttachment?.({
        assets: savedAssetsRef.current,
        title: res.name,
        cadState: null,
        status: 'ready',
      })
      setLoadingText('')
    } catch (err) {
      if (seq !== loadSeqRef.current) return
      setLoadingText('')
      setLoadError(err instanceof Error ? err.message : 'Could not load CAD file')
    }
  }

  const commitDiagram = (addToAssembly: boolean) => {
    const v = viewerRef.current
    if (!v || !diagramSource || !diagramAnalysis) return
    try {
      const group = build3DFromDiagram(diagramAnalysis, diagramParams, diagramSource.name)
      const id = crypto.randomUUID()
      // Persist the local input raster as well as the resulting transforms; never trace the rendered thumbnail on reload.
      const canvas = document.createElement('canvas')
      canvas.width = diagramSource.width
      canvas.height = diagramSource.height
      const ctx = canvas.getContext('2d')!
      const pixels = ctx.createImageData(canvas.width, canvas.height)
      for (let i = 0; i < diagramSource.gray.length; i++) {
        pixels.data[i * 4] =
          pixels.data[i * 4 + 1] =
          pixels.data[i * 4 + 2] =
            diagramSource.gray[i]
        pixels.data[i * 4 + 3] = 255
      }
      ctx.putImageData(pixels, 0, 0)
      const entry: PearceSavedAsset = {
        version: 1,
        kind: 'diagram2d',
        destination: 'new',
        diagramParams: { ...diagramParams },
        assets: [
          {
            id,
            name: diagramSource.name,
            mimeType: 'image/png',
            dataUrl: canvas.toDataURL('image/png'),
          },
        ],
        status: 'ready',
      }
      if (addToAssembly) {
        const addedId = v.addPartToAssembly(
          group,
          diagramSource.name,
          diagramParams.assemblyScale,
          id
        )
        savedAssetsRef.current = [...savedAssetsRef.current, entry]
        setSelectedPartId(addedId)
        handleInteractionMode('INSPECT')
        setPartsOpen(true)
      } else {
        const count = v.setModelFromObject(group, diagramSource.name, id)
        savedAssetsRef.current = [entry]
        setSelectedPartId(null)
        setSelectedCatalogId('')
        setModelTitle(diagramSource.name)
        setModelFormat('2D→3D')
        setModelMeta(
          `${count} ${count === 1 ? 'part' : 'parts'} · ${diagramParams.mode} · from 2D diagram`
        )
      }
      refreshParts()
      sfxRef.current?.engage()
      setDiagramOpen(false)
      const updatedAssets = savedAssetsRef.current.map((entry, index) =>
        index === 0 ? { ...entry, assetsRevision: (entry.assetsRevision ?? 1) + 1 } : entry
      )
      savedAssetsRef.current = updatedAssets
      onUpdateAttachment?.({
        assets: updatedAssets,
        cadState: v.captureAssemblyState(),
        status: 'ready',
        ...(addToAssembly ? {} : { title: diagramSource.name }),
      })
      requestAnimationFrame(() => {
        if (viewerRef.current !== v) return
        const preview = v.captureTransparentSnapshot()
        onUpdateAttachment?.({
          preview,
          assets: updatedAssets,
          cadState: v.captureAssemblyState(),
          status: 'ready',
        })
      })
    } catch (err) {
      setDiagramError(err instanceof Error ? err.message : 'Could not synthesize 3D solid')
    }
  }

  const savePreviewToNotebook = () => {
    const v = viewerRef.current
    if (!v || !onUpdateAttachment) return
    const png = v.captureTransparentSnapshot()
    savedAssetsRef.current = savedAssetsRef.current.map((entry, index) =>
      index === 0 ? { ...entry, assetsRevision: (entry.assetsRevision ?? 1) + 1 } : entry
    )
    // Preserve any source 2D diagram image or parametric spec in savedAssets before replacing
    // the card preview so reopening does not re-trace the 3D render as a 2D drawing.
    const hasSavedSource = savedAssetsRef.current.some(
      (entry) =>
        Boolean(entry.catalogId) ||
        Boolean(entry.parametricSpec) ||
        (entry.assets && entry.assets.length > 0)
    )
    if (!hasSavedSource && sourcePreviewRef.current && modelFormat === '2D→3D') {
      savedAssetsRef.current = [
        {
          version: 1,
          kind: 'diagram2d',
          destination: 'new',
          assetsRevision: 2,
          diagramParams: { ...diagramParams },
          assets: [
            {
              name: modelTitle || 'Notebook diagram',
              mimeType: 'image/png',
              dataUrl: sourcePreviewRef.current,
            },
          ],
          status: 'ready',
        },
      ]
      onUpdateAttachment({
        preview: png,
        cadState: v.captureAssemblyState(),
        title: modelTitle,
        assets: savedAssetsRef.current,
        status: 'ready',
      })
    } else {
      onUpdateAttachment({
        preview: png,
        title: modelTitle,
        assets: savedAssetsRef.current,
        cadState: v.captureAssemblyState(),
        status: 'ready',
      })
    }
    setSavedFeedback(true)
    setTimeout(() => setSavedFeedback(false), 1600)
  }

  const activePartTarget =
    (selectedPartId !== null ? parts.find((p) => p.id === selectedPartId) ?? null : null) ||
    hoveredPartSummary

  const askChalkAboutPart = async (part?: { name: string; dimensions: string } | null) => {
    const target = part || activePartTarget
    if (!target) return
    const v = viewerRef.current
    const ctx: PartQuestionContext = {
      partName: target.name,
      dimensions: target.dimensions,
      assemblyTitle: modelTitle,
      partCount: Math.max(1, parts.length),
      interactionMode,
      exploded: (v?.explodeFactor ?? 0) > 0.08,
      format: modelFormat,
    }
    tutorAbortRef.current?.abort()
    const controller = new AbortController()
    tutorAbortRef.current = controller
    const reqSeq = ++tutorReqSeqRef.current
    setTutorNote({ part: target.name, text: `Asking markr about ${target.name}…`, loading: true })
    try {
      const answer = onAskChalkPart
        ? await onAskChalkPart(ctx, controller.signal)
        : explainPartLocally(ctx, 'explain')
      if (reqSeq !== tutorReqSeqRef.current || controller.signal.aborted) return
      setTutorNote({ part: target.name, text: answer, loading: false })
    } catch {
      if (reqSeq !== tutorReqSeqRef.current || controller.signal.aborted) return
      setTutorNote({
        part: target.name,
        text: explainPartLocally(ctx, 'explain'),
        loading: false,
      })
    }
  }

  const isDark = renderMode !== 'machined'

  return (
    <div
      className={`pearce-panel ${isDark ? 'is-dark-stage' : ''}`}
      data-lesson-workspace="cad"
      data-ready={!loadingText && !stageError && !loadError && !contextLost && parts.length > 0 && !!viewerRef.current ? 'true' : 'false'}
      data-model-title={modelTitle}
      data-explode-amount={explodeNorm.toFixed(3)}
      data-section-amount={sectionNorm.toFixed(3)}
      onDragOver={(e) => {
        e.preventDefault()
        setDraggingFile(true)
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDraggingFile(false)
      }}
      onDrop={(e) => {
        e.preventDefault()
        setDraggingFile(false)
        if (e.dataTransfer.files?.length) void handleIncomingFiles(e.dataTransfer.files)
      }}
    >
      {/* Hidden offscreen webcam element — strictly invisible */}
      <video ref={videoRef} className="pearce-hidden-video" playsInline muted autoPlay aria-hidden="true" />

      {/* Top Chalk-styled header */}
      <header className="pearce-header">
        <div className="pearce-header-scroll">
          <div className="pearce-head-left">
            <span className="pearce-format-pill">{modelFormat}</span>
            <span className="pearce-title" title={modelTitle}>
              {modelTitle}
            </span>
            {modelMeta && <span className="pearce-meta">{modelMeta}</span>}
          </div>

          <div className="pearce-head-right">
          <div className="pearce-segmented" role="group" aria-label="3D display style">
            {(
              [
                ['paper', 'Workshop'],
                ['machined', 'Machined'],
                ['blueprint', 'Blueprint'],
                ['xray', 'X-Ray'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                className={renderMode === id ? 'active' : ''}
                onClick={() => handleRenderMode(id)}
              >
                {label}
              </button>
            ))}
          </div>



          <button
            type="button"
            className={`pearce-btn ${shareViewWithAi ? 'active' : ''}`}
            aria-pressed={shareViewWithAi}
            onClick={() => setShareViewWithAi((v) => !v)}
            title="CAD geometry and rendered views never leave the device unless enabled"
          >
            {shareViewWithAi ? <Eye size={13} /> : <EyeOff size={13} />}
            <span>Share view with AI</span>
          </button>

          <button
            type="button"
            className={`pearce-btn ${trackingState === 'live' ? 'active' : ''}`}
            onClick={() => void toggleTracking()}
            title="On-device webcam hand tracking (no camera feed shown)"
          >
            <span
              className={`pearce-track-dot ${
                trackingState === 'live' ? 'live' : trackingState === 'loading' ? 'loading' : ''
              }`}
            />
            <Hand size={14} />
            <span>
              {trackingState === 'live'
                ? `Hands · ${handsCount}`
                : trackingState === 'loading'
                  ? 'Starting…'
                  : 'Hand control'}
            </span>
          </button>

          <button
            type="button"
            className={`pearce-btn ${diagramOpen ? 'active' : ''}`}
            onClick={() => {
              if (!diagramSource) {
                const sample = createSampleDiagram('flange')
                setDiagramSource(sample)
                setDiagramParams({ ...DEFAULT_DIAGRAM_PARAMS, mode: 'extrude' })
              }
              setDiagramOpen((v) => {
                const next = !v
                if (next && typeof window !== 'undefined' && window.innerWidth < 960) {
                  setPartsOpen(false)
                }
                return next
              })
            }}
            title="Convert 2D JPG/PNG CAD diagram to 3D piece & add to assembly"
          >
            <Sparkles size={14} />
            <span>2D→3D</span>
          </button>

          <button
            type="button"
            className={`pearce-btn ${partsOpen ? 'active' : ''}`}
            data-lesson-control="cad-parts"
            onClick={() => {
              refreshParts()
              setPartsOpen((v) => {
                const next = !v
                if (next && typeof window !== 'undefined' && window.innerWidth < 960) {
                  setDiagramOpen(false)
                }
                return next
              })
            }}
            title="Assembly parts tree"
          >
            <Layers size={14} />
            <span>Parts ({parts.length})</span>
          </button>

          <button
            type="button"
            className="pearce-btn"
            onClick={() => fileInputRef.current?.click()}
            title="Import .step, .iges, .brep, .glb, .stl, .obj, or .jpg/.png diagram"
          >
            <Upload size={14} />
            <span>Load</span>
          </button>

          {onUpdateAttachment && (
            <button
              type="button"
              className="pearce-btn"
              onClick={savePreviewToNotebook}
              title="Update transparent 3D preview on notebook page"
            >
              <Camera size={14} />
              <span>{savedFeedback ? 'Saved' : 'Save view'}</span>
            </button>
          )}

          <a
            className="pearce-external"
            href={PEARCE_URL}
            target="_blank"
            rel="noopener noreferrer"
          >
            Open Pearce <ExternalLink size={13} />
          </a>
          </div>
        </div>

        <button
          type="button"
          className="pearce-btn icon-only pearce-close-btn"
          onClick={onClose}
          aria-label="Close viewer"
          title="Close viewer"
        >
          <X size={17} />
        </button>
      </header>

      {/* Main 3D Stage */}
      <div
        className="pearce-stage"
        ref={stageRef}
        onPointerDown={() => {
          triggerBargeInRef.current()
        }}
      >
        <canvas ref={hudCanvasRef} className="pearce-hud-canvas" />

        <div className="pearce-stage-top">
          <span className="pearce-stage-pill" role={loadError ? 'alert' : 'status'}>
            <span>{loadError || trackingNote || (trackingState === 'live' && !handsCount ? 'Tracking lost · model held · show your hands to resume' : statusLine)}</span>
            {trackingState === 'live' && <code>· no video shown</code>}
          </span>

          <select
            className="pearce-catalog-select"
            aria-label="Choose bundled CAD assembly"
            value={selectedCatalogId}
            onChange={(e) => {
              if (e.target.value) void loadCatalogById(e.target.value)
            }}
          >
            <option value="">{selectedCatalogId ? 'Library models' : `Current: ${modelTitle}`}</option>
            {MODEL_CATALOG.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name} ({m.format})
              </option>
            ))}
          </select>
        </div>

        {loadingText && !stageError && (
          <div className="pearce-loading-scrim" aria-live="polite">
            <LoaderCircle size={22} className="spin" />
            <span>{loadingText}</span>
          </div>
        )}

        {(stageError || contextLost) && (
          <div className="pearce-error-scrim" role="alert">
            <AlertTriangle size={24} />
            <strong>
              {contextLost ? '3D graphics paused' : 'Could not start the 3D viewport'}
            </strong>
            <p>
              {contextLost
                ? 'Your browser temporarily paused WebGL to free memory. Close and reopen, or wait a moment for it to resume.'
                : stageError}
            </p>
            <button type="button" className="pearce-primary-cta" onClick={onClose}>
              Return to notebook
            </button>
          </div>
        )}

        {interactionMode === 'EXPLODE' && !stageError && (
          <div className="pearce-section-slider" role="group" aria-label="Exploded view separation">
            <Maximize2 size={13} />
            <label htmlFor="pearce-explode-range">Explode</label>
            <input
              id="pearce-explode-range"
              data-lesson-control="cad-explode"
              type="range" min={0} max={1} step={0.01}
              value={explodeNorm}
              aria-label="Exploded view separation"
              onChange={(event) => {
                const next = Number(event.target.value)
                explodeEditingUntil.current = performance.now() + 350
                setExplodeNorm(next)
                viewerRef.current?.setExplodeAmount(next)
                liveVoiceRef.current.notifyInteraction(`Student adjusted exploded view separation to ${Math.round(next * 100)}%.`)
              }}
            />
            <output>{Math.round(explodeNorm * 100)}%</output>
          </div>
        )}

        {interactionMode === 'SECTION' && !stageError && (
          <div className="pearce-section-slider" role="group" aria-label="Cross-section height">
            <Scissors size={13} />
            <label htmlFor="pearce-section-range">Slice</label>
            <input
              id="pearce-section-range"
              data-lesson-control="cad-section"
              type="range"
              min={0.05}
              max={0.95}
              step={0.005}
              value={sectionNorm}
              aria-label="Section cut height"
              onChange={(e) => {
                const next = Number(e.target.value)
                setSectionNorm(next)
                viewerRef.current?.setSectionNormalized(next)
                liveVoiceRef.current.notifyInteraction(`Student moved section cut to ${Math.round(next * 100)}%.`)
              }}
            />
          </div>
        )}

        {draggingFile && (
          <div className="pearce-drop-scrim">
            Drop .STEP / .IGES / .GLB / .STL CAD file or 2D .JPG / .PNG blueprint
          </div>
        )}

        {reassemblyState?.active && !stageError && (
          <div className="pearce-reassembly-card" role="region" aria-label="Reassembly challenge">
            <div className="pearce-reassembly-head">
              <span>
                {reassemblyState.completed
                  ? `Assembly complete · ${reassemblyState.total}/${reassemblyState.total} fitted`
                  : `Reassembly challenge · ${reassemblyState.fitted.length}/${reassemblyState.total} fitted`}
              </span>
              <button
                type="button"
                aria-label="Close reassembly challenge"
                onClick={() => {
                  viewerRef.current?.endReassemblyChallenge(false)
                  setReassemblyState(null)
                }}
              >
                <X size={13} />
              </button>
            </div>
            <p className="pearce-reassembly-sub">
              {reassemblyState.completed
                ? 'Every piece is snapped back into place! Tell markr why your assembly order worked.'
                : 'Tap any floating piece in 3D (or click a chip below) to fit it back, and explain your reasoning to markr.'}
            </p>
            <div className="pearce-reassembly-chips">
              {reassemblyState.fitted.map((p) => (
                <button
                  key={`fit-${p.id}`}
                  type="button"
                  disabled
                  className="pearce-reassembly-chip is-fitted"
                >
                  ✓ {p.name}
                </button>
              ))}
              {reassemblyState.disassembled.map((p) => (
                <button
                  key={`dis-${p.id}`}
                  type="button"
                  className="pearce-reassembly-chip"
                  onClick={() => {
                    viewerRef.current?.reassemblePartById(p.id)
                  }}
                >
                  + Fit {p.name}
                </button>
              ))}
            </div>
          </div>
        )}

        <Live3DVoiceBar
          status={liveVoice.status}
          detail={liveVoice.detail}
          muted={liveVoice.muted}
          micLevel={liveVoice.micLevel}
          aiLevel={liveVoice.aiLevel}
          caption={liveVoice.caption}
          actionChip={liveVoice.actionChip}
          darkSurface={isDark}
          onToggleMute={liveVoice.toggleMute}
          onStop={liveVoice.stop}
          onSendText={liveVoice.sendText}
        />

        {/* Left Collapsible Drawer: 2D CAD Diagram -> 3D Solid Synthesizer */}
        {diagramOpen && (
          <aside className="pearce-drawer left" aria-label="2D diagram to 3D converter">
            <div className="pearce-drawer-head">
              <span>2D CAD Diagram → 3D Piece</span>
              <button type="button" onClick={() => setDiagramOpen(false)} aria-label="Close 2D panel">
                <X size={14} />
              </button>
            </div>
            <div className="pearce-drawer-body">
              <canvas ref={diagramCanvasRef} width={220} height={220} className="pearce-2d-canvas" />
              <div className="pearce-2d-stats">
                {diagramError
                  ? diagramError
                  : diagramAnalysis
                    ? `${diagramAnalysis.solidCount} solid · ${diagramAnalysis.holeCount} holes · rec: ${diagramAnalysis.recommendedMode}`
                    : 'Choose an image or sample'}
              </div>

              <div className="pearce-segmented" role="group" aria-label="Synthesis mode">
                {(
                  [
                    ['extrude', 'Extrude'],
                    ['revolve', 'Revolve'],
                    ['relief', 'Relief'],
                  ] as const
                ).map(([m, label]) => (
                  <button
                    key={m}
                    type="button"
                    className={diagramParams.mode === m ? 'active' : ''}
                    onClick={() => setDiagramParams((p) => ({ ...p, mode: m as ConvertMode }))}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <div className="pearce-segmented" role="group" aria-label="Input detection">
                {(
                  [
                    ['auto', 'Auto'],
                    ['outline', 'Outline'],
                    ['silhouette', 'Solid'],
                  ] as const
                ).map(([s, label]) => (
                  <button
                    key={s}
                    type="button"
                    className={diagramParams.inputStyle === s ? 'active' : ''}
                    onClick={() => setDiagramParams((p) => ({ ...p, inputStyle: s as InputStyle }))}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <div className="pearce-segmented" role="group" aria-label="Orientation">
                {(
                  [
                    ['upright', 'Upright'],
                    ['flat', 'Flat'],
                    ['side', 'Side'],
                  ] as const
                ).map(([o, label]) => (
                  <button
                    key={o}
                    type="button"
                    className={diagramParams.orientation === o ? 'active' : ''}
                    onClick={() =>
                      setDiagramParams((p) => ({ ...p, orientation: o as OrientationPreset }))
                    }
                  >
                    {label}
                  </button>
                ))}
              </div>

              <label className="pearce-slider-row">
                <span>Thickness</span>
                <input
                  type="range"
                  min={0.04}
                  max={0.6}
                  step={0.01}
                  value={diagramParams.thicknessRatio}
                  onChange={(e) =>
                    setDiagramParams((p) => ({ ...p, thicknessRatio: Number(e.target.value) }))
                  }
                />
                <span>{Math.round(diagramParams.thicknessRatio * 100)}%</span>
              </label>

              <label className="pearce-slider-row">
                <span>Threshold</span>
                <input
                  type="range"
                  min={-0.3}
                  max={0.3}
                  step={0.01}
                  value={diagramParams.thresholdBias}
                  onChange={(e) =>
                    setDiagramParams((p) => ({ ...p, thresholdBias: Number(e.target.value) }))
                  }
                />
                <span>
                  {Math.abs(diagramParams.thresholdBias) < 0.01
                    ? 'Auto'
                    : `${Math.round(diagramParams.thresholdBias * 100)}`}
                </span>
              </label>

              <label className="pearce-slider-row">
                <span>Smooth</span>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.02}
                  value={diagramParams.smoothing}
                  onChange={(e) =>
                    setDiagramParams((p) => ({ ...p, smoothing: Number(e.target.value) }))
                  }
                />
                <span>{Math.round(diagramParams.smoothing * 100)}%</span>
              </label>

              <div className="pearce-check-row">
                <label>
                  <input
                    type="checkbox"
                    checked={diagramParams.bevel}
                    onChange={(e) => setDiagramParams((p) => ({ ...p, bevel: e.target.checked }))}
                  />
                  Bevel edges
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={diagramParams.denoise}
                    onChange={(e) => setDiagramParams((p) => ({ ...p, denoise: e.target.checked }))}
                  />
                  Clean noise
                </label>
              </div>

              <div className="pearce-2d-actions">
                <button
                  type="button"
                  className="pearce-primary-cta"
                  onClick={() => commitDiagram(true)}
                >
                  + Add piece to current assembly
                </button>
                <button type="button" className="pearce-btn" onClick={() => commitDiagram(false)}>
                  Replace with this 3D piece
                </button>
              </div>
            </div>
            <div className="pearce-drawer-foot">
              <button type="button" onClick={() => fileInputRef.current?.click()}>
                JPG/PNG…
              </button>
              <button
                type="button"
                onClick={() => {
                  setDiagramSource(createSampleDiagram('flange'))
                  setDiagramParams((p) => ({ ...p, mode: 'extrude' }))
                }}
              >
                Flange
              </button>
              <button
                type="button"
                onClick={() => {
                  setDiagramSource(createSampleDiagram('nozzle'))
                  setDiagramParams((p) => ({ ...p, mode: 'revolve' }))
                }}
              >
                Nozzle
              </button>
            </div>
          </aside>
        )}

        {/* Right Collapsible Drawer: CAD Assembly Parts Tree */}
        {partsOpen && (
          <aside className="pearce-drawer" aria-label="CAD assembly parts">
            <div className="pearce-drawer-head">
              <span>Assembly · {parts.length} parts</span>
              <div style={{ display: 'flex', gap: 6 }}>
                <button
                  type="button"
                  onClick={() => {
                    viewerRef.current?.toggleIsolateActivePart()
                    refreshParts()
                  }}
                >
                  Isolate
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedPartId(null)
                    viewerRef.current?.showAllParts()
                    refreshParts()
                  }}
                >
                  All
                </button>
              </div>
            </div>
            <div className="pearce-drawer-body">
              {parts.map((p) => (
                <div
                  key={p.id}
                  data-part-name={p.name}
                  role="button"
                  tabIndex={0}
                  className={`pearce-part-row ${!p.visible ? 'hidden-part' : ''} ${
                    selectedPartId === p.id ? 'selected' : ''
                  }`}
                  onClick={() => {
                    const next = selectedPartId === p.id ? null : p.id
                    setSelectedPartId(next)
                    viewerRef.current?.setPinnedPart(next)
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      const next = selectedPartId === p.id ? null : p.id
                      setSelectedPartId(next)
                      viewerRef.current?.setPinnedPart(next)
                    }
                  }}
                >
                  <button
                    type="button"
                    aria-label={p.visible ? `Hide ${p.name}` : `Show ${p.name}`}
                    onClick={(e) => {
                      e.stopPropagation()
                      viewerRef.current?.togglePartVisibility(p.id)
                      refreshParts()
                    }}
                  >
                    {p.visible ? <Eye size={13} /> : <EyeOff size={13} />}
                  </button>
                  <span className="pearce-part-name">{p.name}</span>
                  <span className="pearce-part-dim">{p.dimensions}</span>
                </div>
              ))}
            </div>
            {selectedPartId !== null && (
              <>
                <div className="pearce-drawer-ask">
                  <button
                    type="button"
                    className="pearce-ask-part-btn"
                    disabled={Boolean(tutorNote?.loading)}
                    aria-busy={Boolean(tutorNote?.loading)}
                    onClick={() => void askChalkAboutPart()}
                  >
                    <MessageSquare size={13} />
                    <span>{tutorNote?.loading ? 'Asking markr…' : 'Ask markr about this part'}</span>
                  </button>
                </div>
                <div className="pearce-drawer-foot">
                  <button
                    type="button"
                    onClick={() => viewerRef.current?.rotatePinnedPart('x', Math.PI / 2)}
                  >
                    RX
                  </button>
                  <button
                    type="button"
                    onClick={() => viewerRef.current?.rotatePinnedPart('y', Math.PI / 2)}
                  >
                    RY
                  </button>
                  <button
                    type="button"
                    onClick={() => viewerRef.current?.rotatePinnedPart('z', Math.PI / 2)}
                  >
                    RZ
                  </button>
                  <button type="button" onClick={() => viewerRef.current?.scalePinnedPart(0.86)}>
                    −
                  </button>
                  <button type="button" onClick={() => viewerRef.current?.scalePinnedPart(1.16)}>
                    +
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (viewerRef.current?.removePinnedPart()) {
                        setSelectedPartId(null)
                        refreshParts()
                      }
                    }}
                  >
                    Del
                  </button>
                </div>
              </>
            )}
          </aside>
        )}

        {/* Contextual "Ask Chalk about this part" pill + persistent aria-live tutor response */}
        <div
          className="pearce-tutor-dock"
          aria-live="polite"
          onPointerEnter={() => {
            dockHoveringRef.current = true
          }}
          onPointerLeave={() => {
            dockHoveringRef.current = false
            hoverKeepUntilRef.current = performance.now() + 600
          }}
        >
          <HoldToTalk
            className={`pearce-btn live3d-trigger-btn ${liveVoice.isActive ? 'active' : ''}`}
            recording={liveVoice.recording} onPress={liveVoice.pressToTalk} onRelease={liveVoice.releaseToTalk} onCancel={liveVoice.cancelTalk}
            title="Real-time voice conversation with markr while it watches your 3D view"
          >
            <span
              className={`live3d-trigger-dot ${
                liveVoice.status === 'listening' || liveVoice.status === 'speaking' || liveVoice.status === 'muted'
                  ? 'is-live'
                  : liveVoice.status === 'connecting'
                    ? 'is-connecting'
                    : ''
              }`}
            />
            <Mic size={14} />
            <span>
              {liveVoice.status === 'connecting'
                ? 'Connecting…'
                : liveVoice.recording
                  ? 'Recording · release to send'
                  : 'Hold to talk'}
            </span>
          </HoldToTalk>
          {activePartTarget && !partsOpen && (
            <button
              type="button"
              className="pearce-ask-pill"
              disabled={Boolean(tutorNote?.loading)}
              aria-busy={Boolean(tutorNote?.loading)}
              onClick={() => void askChalkAboutPart(activePartTarget)}
            >
              <MessageSquare size={13} />
              <span>
                {tutorNote?.loading ? 'Asking markr…' : `Ask markr about ${activePartTarget.name}`}
              </span>
            </button>
          )}
          {tutorNote && (
            <div className="pearce-tutor-card" role="status" aria-busy={tutorNote.loading}>
              <div className="pearce-tutor-card-head">
                <span>markr · {tutorNote.part}</span>
                <button
                  type="button"
                  aria-label="Dismiss tutor note"
                  onClick={() => {
                    tutorAbortRef.current?.abort()
                    setTutorNote(null)
                  }}
                >
                  <X size={13} />
                </button>
              </div>
              <p>{tutorNote.text}</p>
            </div>
          )}
        </div>

        <RadialMenu ref={radialMenuRef} />

        <CommandCaption
          commandCaption={commandCaption}
          bargeInPrompt={bargeInPrompt}
          darkSurface={isDark}
          onCarryOn={() => {
            setBargeInPrompt(false)
            if (tourStateRef.current?.status === 'interrupted') {
              tourPlayerRef.current?.resume()
            } else if (liveVoiceRef.current.isActive) {
              liveVoiceRef.current.sendText('Carry on from where we paused.')
            }
          }}
          onDismissBargeIn={() => {
            setBargeInPrompt(false)
            if (tourStateRef.current?.status === 'interrupted') {
              tourPlayerRef.current?.pause()
            }
          }}
        />

        {manifest && !stageError && !contextLost && (
          <div
            style={{
              position: 'absolute',
              left: 14,
              bottom: 58,
              zIndex: 9,
              maxWidth: 'min(540px, calc(100% - 28px))',
              pointerEvents: 'none',
            }}
          >
            <OfflineControlsBar
              offGrid={offGrid || isNetworkBlocked()}
              darkSurface={isDark}
              tourActive={Boolean(
                tourState && tourState.status !== 'idle' && tourState.status !== 'completed'
              )}
              tourStatus={tourState?.status ?? 'idle'}
              tourStepIndex={tourState?.stepIndex ?? 0}
              tourTotalSteps={tourState?.totalSteps ?? 0}
              tourStepTitle={tourState?.currentStep?.title}
              onStartTour={() => {
                setBargeInPrompt(false)
                tourPlayerRef.current?.start(0)
              }}
              onTourBack={() => {
                setBargeInPrompt(false)
                tourPlayerRef.current?.back()
              }}
              onTourNext={() => {
                setBargeInPrompt(false)
                tourPlayerRef.current?.next()
              }}
              onTourPauseResume={() => {
                const st = tourPlayerRef.current?.getState()
                if (!st) return
                if (st.status === 'playing') {
                  tourPlayerRef.current?.pause()
                } else {
                  setBargeInPrompt(false)
                  tourPlayerRef.current?.resume()
                }
              }}
              onTourStop={() => {
                setBargeInPrompt(false)
                tourPlayerRef.current?.stop()
              }}
              onRunChip={(chipId) => {
                if (chipId === 'tour') {
                  setBargeInPrompt(false)
                  tourPlayerRef.current?.start(0)
                  return
                }
                const exec = copilotExecutorRef.current
                if (!exec) return
                const outcome = runOfflineChipAction(chipId, exec, manifestRef.current)
                if (outcome.narration) {
                  setCommandCaption(outcome.narration)
                  copilotBusRef.current?.emit('narration', {
                    text: outcome.narration,
                    partId: outcome.partId,
                    startMs: Date.now(),
                  })
                  offlineVoiceRef.current?.speak(outcome.narration)
                }
              }}
            />
          </div>
        )}

        <JudgeOnboarding
          visible={onboardingVisible && !stageError && !contextLost && !partsOpen && !diagramOpen}
          handsActive={trackingState === 'live'}
          cameraUnavailable={cameraUnavailable}
          steps={onboardingSteps}
          onEnableHands={() => void toggleTracking()}
          onDismiss={() => setOnboardingVisible(false)}
        />

        {devManifestOpen && (
          <PartManifestDevView
            manifest={manifest}
            selectedPartId={selectedManifestPartId}
            onSelectPart={(id) => {
              setSelectedManifestPartId(id)
              copilotExecutorRef.current?.select(id)
            }}
            onIsolatePart={(id) => {
              copilotExecutorRef.current?.isolate([id])
            }}
            onClose={() => setDevManifestOpen(false)}
          />
        )}

        {perfHudOpen && perfMonitorRef.current && (
          <PerfHud monitor={perfMonitorRef.current} darkSurface={isDark} />
        )}
      </div>

      {/* Bottom Spatial Controls Bar */}
      <footer className="pearce-footer">
        <div className="pearce-foot-left">
          <div className="pearce-segmented" role="group" aria-label="Interaction mode">
            <button
              type="button"
              className={interactionMode === 'VIEW' ? 'active' : ''}
              aria-pressed={interactionMode === 'VIEW'} data-pearce-mode="view"
              onClick={() => handleInteractionMode('VIEW')}
            >
              <Orbit size={12} /> View
            </button>
            <button
              type="button"
              className={interactionMode === 'SECTION' ? 'active' : ''}
              aria-pressed={interactionMode === 'SECTION'} data-pearce-mode="section"
              onClick={() => handleInteractionMode('SECTION')}
            >
              <Scissors size={12} /> Section
            </button>
            <button
              type="button"
              className={interactionMode === 'INSPECT' ? 'active' : ''}
              aria-pressed={interactionMode === 'INSPECT'} data-pearce-mode="inspect"
              onClick={() => handleInteractionMode('INSPECT')}
            >
              <Crosshair size={12} /> Inspect
            </button>
            <button
              type="button"
              className={interactionMode === 'EXPLODE' ? 'active' : ''}
              aria-pressed={interactionMode === 'EXPLODE'} data-pearce-mode="explode"
              onClick={() => handleInteractionMode('EXPLODE')}
            >
              <Maximize2 size={12} /> Explode
            </button>
          </div>

          <button
            type="button"
            className="pearce-btn"
            onClick={() => {
              viewerRef.current?.toggleExplode()
              sfxRef.current?.engage()
              const nextPct = Math.round((viewerRef.current?.explodeFactor ?? 0) > 0.1 ? 0 : 72)
              liveVoiceRef.current.notifyInteraction(
                nextPct > 0 ? 'Student exploded the 3D assembly.' : 'Student reassembled the 3D assembly.'
              )
            }}
          >
            <Maximize2 size={13} />
            <span>Explode</span>
          </button>

          <button
            type="button"
            className={`pearce-btn ${reassemblyState?.active ? 'active' : ''}`}
            disabled={parts.length < 2}
            onClick={() => {
              const v = viewerRef.current
              if (!v) return
              if (reassemblyState?.active) {
                v.endReassemblyChallenge(true)
                setReassemblyState(null)
                sfxRef.current?.reset()
                return
              }
              v.startReassemblyChallenge()
              setInteractionMode('INSPECT')
              setSelectedPartId(null)
              const st = v.getAssemblyStatus()
              setReassemblyState({
                active: true,
                total: st.total,
                fitted: st.fitted,
                disassembled: st.disassembled,
                completed: false,
              })
              sfxRef.current?.modeSwitch()
              liveVoiceRef.current.notifyInteraction(
                `Student started the interactive Reassembly Challenge (${st.total} parts disassembled). Invite them to reassemble the pieces in order and explain their reasoning.`
              )
            }}
            title="Disassemble all pieces so you can put the model back together and explain your reasoning"
          >
            <Layers size={13} />
            <span>{reassemblyState?.active ? 'Assemble all' : 'Rebuild quiz'}</span>
          </button>

          <button
            type="button"
            className="cp-big-reset" data-pearce-action="reset"
            onClick={() => {
              setSelectedPartId(null)
              setSelectedManifestPartId(null)
              viewerRef.current?.endReassemblyChallenge(true)
              setReassemblyState(null)
              copilotExecutorRef.current?.reset()
              if (!copilotExecutorRef.current) {
                viewerRef.current?.resetView(false)
                handleInteractionModeRef.current('VIEW')
              }
              refreshParts()
              sfxRef.current?.reset()
            }}
            title="Reset view, section cut, and assembly (R)"
          >
            <RotateCcw size={13} />
            <span>Reset</span>
          </button>

          <button
            type="button"
            className={`pearce-btn icon-only ${sfxOn ? 'active' : ''}`}
            onClick={() => setSfxOn(sfxRef.current?.toggle() ?? false)}
            aria-label={sfxOn ? 'Mute tactile ticks' : 'Enable tactile ticks'}
            title="Tactile audio ticks"
          >
            {sfxOn ? <Volume2 size={14} /> : <VolumeX size={14} />}
          </button>
        </div>

        <div className="pearce-foot-right">
          <div className="pearce-gesture-legend">
            <span className={activeAction === 'rotate' ? 'active' : ''}>● Pinch: Rotate</span>
            <span className={activeAction === 'scale' || activeAction === 'explode' ? 'active' : ''}>
              ●● Pinch: Zoom / Explode
            </span>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }} title="Optional palm-dwell menu and two-palm reset; mode buttons work without the camera">
              <input type="checkbox" checked={secondaryGestureMenus} onChange={event => {
                setSecondaryGestureMenus(event.target.checked)
                gesturesRef.current?.setSecondaryMenusEnabled(event.target.checked)
              }} /> Palm menus
            </label>
            <span
              className={
                activeAction === 'section' ||
                activeAction === 'inspect_hover' ||
                activeAction === 'inspect_grab'
                  ? 'active'
                  : ''
              }
            >
              ● Pinch: Slice / Pull · release to stop
            </span>
          </div>
          <button
            type="button"
            className="pearce-btn"
            onClick={() => {
              setDiagramOpen(true)
              if (!diagramSource) setDiagramSource(createSampleDiagram('flange'))
            }}
          >
            <SlidersHorizontal size={13} />
            <span>Add 2D piece</span>
          </button>
        </div>
      </footer>

      <input
        ref={fileInputRef}
        type="file"
        hidden
        multiple
        accept={
          isAppleTouchDevice()
            ? undefined
            : '.step,.stp,.iges,.igs,.brep,.brp,.glb,.gltf,.stl,.obj,.jpg,.jpeg,.png,.webp,.svg'
        }
        onChange={(e) => {
          if (e.target.files?.length) void handleIncomingFiles(e.target.files)
          e.target.value = ''
        }}
      />
    </div>
  )
}
