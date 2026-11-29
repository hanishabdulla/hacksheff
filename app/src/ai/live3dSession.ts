import {
  GoogleGenAI,
  Modality,
  Type,
  type FunctionDeclaration,
  type LiveServerMessage,
} from '@google/genai'
import { AudioEngine, arrayBufferToBase64 } from './audioEngine'
import { detectBestModels, type TutorStyle } from './geminiSession'
import { requestLiveToken } from './service'
import { isNetworkBlocked, isOffGrid } from '../notebook/offGrid'

export type Live3DStatus =
  | 'idle'
  | 'connecting'
  | 'listening'
  | 'speaking'
  | 'muted'
  | 'error'

export interface Live3DToolResult {
  response: Record<string, unknown>
  /** Short UI chip label shown in the voice bar when Chalk drives the 3D scene (e.g. "Exploded 75%"). */
  actionLabel?: string
}

export interface Live3DCallbacks {
  onStatus: (status: Live3DStatus, detail?: string) => void
  onCaption: (caption: { speaker: 'user' | 'ai'; text: string }) => void
  onAction: (label: string) => void
  onLevels: (micLevel: number, aiLevel: number) => void
  onBargeIn?: () => void
}

export interface Live3DSessionOptions {
  apiKey: string
  tutorStyle: TutorStyle
  workspaceKind: 'pearce' | 'workshop'
  voiceName?: string
  shareView?: boolean
  systemPromptOverride?: string
  getContextSummary: () => string
  captureFrameJpeg?: () => string | null
  captureFrameJpegAsync?: () => Promise<string | null>
  tools: FunctionDeclaration[]
  onToolCall: (name: string, args: Record<string, unknown>) => Live3DToolResult
  callbacks: Live3DCallbacks
}

type LiveHandle = Awaited<ReturnType<GoogleGenAI['live']['connect']>>

export const PEARCE_LIVE_TOOLS: FunctionDeclaration[] = [
  {
    name: 'focus_part',
    description:
      'Highlight or isolate a specific part in the 3D CAD assembly by name or id while explaining it.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        partNameOrId: {
          type: Type.STRING,
          description: 'Exact or partial part name (e.g. "Driver gear", "Bob", "Shaft 1") or numeric id.',
        },
        isolate: {
          type: Type.BOOLEAN,
          description: 'If true, hide all other parts so only this part is visible.',
        },
      },
      required: ['partNameOrId'],
    },
  },
  {
    name: 'set_explode',
    description: 'Smoothly explode or reassemble the 3D model so internal components are visible.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        amount: {
          type: Type.NUMBER,
          description: '0 for fully assembled, 0.65–0.85 for exploded inspection, 1.0 for maximum spread.',
        },
      },
      required: ['amount'],
    },
  },
  {
    name: 'set_section',
    description: 'Enable or disable the cross-section slicing plane to reveal internal geometry.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        enabled: { type: Type.BOOLEAN, description: 'Whether the section cut plane is active.' },
        position: {
          type: Type.NUMBER,
          description: 'Optional normalized slice height from 0.05 (top) to 0.95 (bottom), 0.5 is center.',
        },
      },
      required: ['enabled'],
    },
  },
  {
    name: 'set_render_mode',
    description: 'Switch the 3D CAD shading style.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        mode: {
          type: Type.STRING,
          enum: ['paper', 'machined', 'blueprint', 'xray'],
          description: 'paper (warm notebook), machined (satin metal), blueprint (navy drafting), or xray (translucent internal view).',
        },
      },
      required: ['mode'],
    },
  },
  {
    name: 'set_camera_view',
    description: 'Rotate the 3D model smoothly to a clear engineering angle.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        view: {
          type: Type.STRING,
          enum: ['isometric', 'front', 'back', 'left', 'right', 'top', 'bottom'],
        },
      },
      required: ['view'],
    },
  },
  {
    name: 'reset_view',
    description: 'Reset camera angle, explode, section plane, and show all parts.',
    parameters: {
      type: Type.OBJECT,
      properties: {},
    },
  },
  {
    name: 'disassemble_part',
    description:
      'Pull ONE specific part smoothly out of the 3D assembly along its disassembly axis and highlight it while explaining its function.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        partNameOrId: {
          type: Type.STRING,
          description: 'Exact or partial part name (e.g. "Cylinder sleeve", "Piston crown", "Wrist pin") or numeric id.',
        },
        distance: {
          type: Type.NUMBER,
          description: 'Optional pull distance factor from 0.4 to 1.4 (default 0.95).',
        },
      },
      required: ['partNameOrId'],
    },
  },
  {
    name: 'reassemble_part',
    description: 'Smoothly snap one disassembled part back into its assembled home position.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        partNameOrId: {
          type: Type.STRING,
          description: 'Exact or partial part name or numeric id to fit back into place.',
        },
      },
      required: ['partNameOrId'],
    },
  },
  {
    name: 'start_reassembly_challenge',
    description:
      'Disassemble all parts into staged positions and start the interactive Reassembly Challenge so the student can put the model back together piece by piece and explain their reasoning.',
    parameters: {
      type: Type.OBJECT,
      properties: {},
    },
  },
  {
    name: 'get_assembly_status',
    description:
      'Check which parts are currently fitted vs still disassembled during a teardown or reassembly challenge.',
    parameters: {
      type: Type.OBJECT,
      properties: {},
    },
  },
]

export const WORKSHOP_LIVE_TOOLS: FunctionDeclaration[] = [
  {
    name: 'set_parameter',
    description:
      'Adjust one live physics simulation parameter (e.g. gravity, rod length, input RPM, spring stiffness, damping) so the student sees the physical effect immediately.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        parameterId: {
          type: Type.STRING,
          description: 'Exact parameter id or label from the simulation state.',
        },
        value: {
          type: Type.NUMBER,
          description: 'New numeric value within the parameter min/max range.',
        },
      },
      required: ['parameterId', 'value'],
    },
  },
  {
    name: 'set_playback',
    description: 'Play, pause, or change the playback speed (e.g. 0.25 for slow motion) of the 3D simulation.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        playing: { type: Type.BOOLEAN, description: 'True to run, false to pause.' },
        speed: {
          type: Type.NUMBER,
          description: 'Optional playback speed multiplier: 0.25, 0.5, 1, or 2.',
        },
      },
      required: ['playing'],
    },
  },
  {
    name: 'set_camera_view',
    description: 'Move the 3D physics stage camera to a helpful viewing angle.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        view: {
          type: Type.STRING,
          enum: ['reset', 'front', 'side', 'isometric'],
        },
      },
      required: ['view'],
    },
  },
  {
    name: 'reset_simulation',
    description: 'Reset the live physics simulation back to its initial state.',
    parameters: {
      type: Type.OBJECT,
      properties: {},
    },
  },
  {
    name: 'get_live_measurements',
    description: 'Read the latest live physics telemetry (time, period, angles, RPM, gear ratios, energy, and current slider values).',
    parameters: {
      type: Type.OBJECT,
      properties: {},
    },
  },
]

function buildLive3DSystemPrompt(
  workspaceKind: 'pearce' | 'workshop',
  tutorStyle: TutorStyle,
  initialContext: string,
  shareView: boolean
): string {
  const styleLine =
    tutorStyle === 'tutor'
      ? 'Use a warm Socratic tutoring style: give concise, intuitive explanations and occasionally ask a short guiding question so the student discovers the answer.'
      : 'Use a warm, direct, conversational STEM tutoring style: explain clearly in 1–3 crisp spoken sentences without lecturing.'

  const roleDetails =
    workspaceKind === 'pearce'
      ? shareView
        ? `You are inside Chalk's native 3D CAD workspace (Pearce). The user explicitly enabled "Share view with AI", so you receive low-resolution viewport frames along with the parts manifest, live interaction events, and deterministic CAD tools.`
        : `You are inside Chalk's native 3D CAD workspace (Pearce). PRIVACY MODE IS ACTIVE: CAD geometry and rendered views NEVER leave the user's device, so no viewport video frames are sent. Rely strictly on the structured parts manifest, live interaction events, and deterministic tool results (count, measure, get_state). Never invent counts or measurements; always call tools first, and ask a short clarifying question if a part reference is ambiguous.`
      : `You are inside Chalk's live 3D Physics Workshop. You receive live video frames of the running 3D simulation AND real-time updates whenever the student drags objects, changes sliders, pauses, or resets.
You can ALSO run live experiments with the student using your tools (set_parameter, set_playback, set_camera_view, reset_simulation, get_live_measurements) — for example, slowing time to 0.25x, changing gravity to the Moon (1.62), doubling rod length, or adjusting gear RPM while explaining the physics.`

  const pearceToolsGuide =
    workspaceKind === 'pearce'
      ? `
You can directly drive the 3D model using your tools (explode, isolate, show, hide, highlight, focus, section, reset, select, count, measure, get_state, and legacy focus_part/set_explode/disassemble_part/reassemble_part/start_reassembly_challenge/get_assembly_status if declared).
Always ground answers in tool outputs and the parts manifest below.`
      : ''

  return `You are Chalk, a brilliant, friendly real-time 3D science and engineering voice tutor.
${roleDetails}${pearceToolsGuide}
${styleLine}

VOICE & CONVERSATION RULES:
- Speak naturally in calm, conversational English — NEVER read out markdown, bullet points, code, JSON, or raw tool names.
- Keep each reply concise (1–3 sentences) so it feels like a genuine, snappy back-and-forth conversation.
- Ground what you say in verified tool results and the current model state; never invent parts or measurements that aren't there.
- When you notice the student clicking/hovering a specific part or dragging a control, react naturally to what they are looking at if they ask about "this part" or "what just happened".
- If the student interrupts you, immediately respond to their new question.

CURRENT 3D WORKSPACE STATE:
${initialContext}`
}

const FRAME_INTERVAL_MS = 1200
const INTERACTION_FRAME_DEBOUNCE_MS = 260
const INTERACTION_STATE_THROTTLE_MS = 950

/**
 * Full-duplex Gemini Live Native Audio + 3D Vision session.
 * Streams 16kHz mic PCM + live 3D canvas JPEG frames + interaction state,
 * plays back gapless 24kHz native voice with automatic barge-in, and executes
 * bidirectional 3D viewer tools live while talking.
 */
export class Live3DTutorSession {
  private readonly opts: Live3DSessionOptions
  private readonly audio: AudioEngine

  private session: LiveHandle | null = null
  private connected = false
  private closed = false
  private muted = false
  private shareView: boolean
  private modelSpeaking = false
  private handlingToolCall = false
  private micReady = false
  private activeModel = ''
  private capturingAsync = false

  private frameTimer: ReturnType<typeof setInterval> | null = null
  private levelRaf = 0
  private interactionFrameTimer: ReturnType<typeof setTimeout> | null = null
  private lastStateSentAt = 0
  private pendingInteractionSummary: string | null = null
  private lastMicRms = 0
  private currentAiTranscript = ''
  private currentUserTranscript = ''

  constructor(opts: Live3DSessionOptions, audio?: AudioEngine) {
    this.opts = opts
    this.audio = audio ?? new AudioEngine()
    this.shareView = opts.shareView ?? opts.workspaceKind !== 'pearce'
  }

  get isConnected(): boolean {
    return this.connected && !this.closed
  }

  get isMuted(): boolean {
    return this.muted
  }

  get isSharingView(): boolean {
    return this.shareView
  }

  get isSpeaking(): boolean {
    return this.modelSpeaking
  }

  get modelName(): string {
    return this.activeModel
  }

  setShareView(enabled: boolean): void {
    this.shareView = Boolean(enabled)
    if (!this.shareView && this.interactionFrameTimer) {
      clearTimeout(this.interactionFrameTimer)
      this.interactionFrameTimer = null
    }
    if (this.connected && !this.modelSpeaking) {
      this.opts.callbacks.onStatus(
        this.muted ? 'muted' : 'listening',
        this.statusDetailText()
      )
    }
    if (this.shareView && this.connected) {
      this.sendVideoFrameNow()
    }
  }

  bargeIn(): boolean {
    const wasSpeaking = this.modelSpeaking
    this.audio.stopPlayback()
    this.currentAiTranscript = ''
    if (wasSpeaking) {
      this.opts.callbacks.onBargeIn?.()
    }
    return wasSpeaking
  }

  private statusDetailText(): string {
    const viewNote = this.shareView ? 'sees 3D view' : 'manifest only · view private'
    if (this.muted) return `Mic muted · ${viewNote}`
    return this.micReady ? `Listening · ${viewNote}` : `${viewNote} · type below`
  }

  /**
   * Must be triggered directly from a user tap/click handler so iOS Safari unlocks WebAudio synchronously.
   */
  async start(): Promise<boolean> {
    if (this.closed) return false

    if (isNetworkBlocked()) {
      this.opts.callbacks.onStatus(
        'error',
        isOffGrid()
          ? 'Off-Grid mode is active — disable Off-Grid mode for live cloud voice.'
          : 'Live 3D voice needs an internet connection. Local 3D tools and cached audio still work.'
      )
      return false
    }

    this.audio.unlockSync()
    this.opts.callbacks.onStatus('connecting', 'Starting microphone & Gemini Live…')

    const directKey = this.opts.apiKey.trim()
    let authKey = directKey
    let liveModel = ''
    let apiVersion: 'v1alpha' | 'v1beta' = 'v1beta'
    let micOk = false

    if (directKey) {
      const [micRes, detected] = await Promise.all([
        this.audio.initMic(),
        detectBestModels(directKey),
      ])
      micOk = micRes
      liveModel =
        detected.liveModel ||
        detected.allLiveModels[0] ||
        'gemini-2.5-flash-native-audio-latest'
      apiVersion = 'v1beta'
    } else {
      // Server-only credential architecture: mint a single-use ephemeral token via /api/live-token.
      try {
        const [micRes, minted] = await Promise.all([
          this.audio.initMic(),
          requestLiveToken(),
        ])
        micOk = micRes
        authKey = minted.token
        liveModel = minted.model
        apiVersion = minted.apiVersion
      } catch (err) {
        this.audio.releaseMic()
        const msg =
          err instanceof Error && err.message
            ? err.message
            : 'Live 3D voice requires server-side Gemini configuration.'
        this.opts.callbacks.onStatus('error', msg)
        return false
      }
    }

    if (this.closed) {
      this.audio.releaseMic()
      return false
    }

    this.micReady = micOk
    this.activeModel = liveModel

    this.audio.onMicRms = (rms) => {
      this.lastMicRms = this.muted ? 0 : Math.min(1, rms * 14)
    }

    this.audio.onPcmChunk = (buf) => {
      if (!this.connected || this.closed || this.muted || !this.session) return
      try {
        this.session.sendRealtimeInput({
          audio: {
            data: arrayBufferToBase64(buf),
            mimeType: 'audio/pcm;rate=16000',
          },
        })
      } catch {
        /* Ignore transient socket send failures */
      }
    }

    this.audio.onPlaybackStateChange = (playing) => {
      if (this.closed) return
      this.modelSpeaking = playing
      if (playing) {
        this.opts.callbacks.onStatus('speaking', `Chalk speaking · ${this.activeModel}`)
      } else {
        this.flushPendingInteraction()
        if (this.connected) {
          this.opts.callbacks.onStatus(
            this.muted ? 'muted' : 'listening',
            this.statusDetailText()
          )
        }
      }
    }

    const initialContext = this.opts.getContextSummary()
    const systemPrompt =
      this.opts.systemPromptOverride ||
      buildLive3DSystemPrompt(
        this.opts.workspaceKind,
        this.opts.tutorStyle,
        initialContext,
        this.shareView
      )

    try {
      const ai = new GoogleGenAI({
        apiKey: authKey,
        httpOptions: { apiVersion },
      })

      const session = await ai.live.connect({
        model: liveModel,
        config: {
          responseModalities: [Modality.AUDIO],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName: this.opts.voiceName || 'Aoede' },
            },
          },
          systemInstruction: { parts: [{ text: systemPrompt }] },
          tools: [{ functionDeclarations: this.opts.tools }],
          inputAudioTranscription: {},
          outputAudioTranscription: {},
          contextWindowCompression: { slidingWindow: {} },
        },
        callbacks: {
          onopen: () => {
            if (this.closed) return
            this.connected = true
          },
          onmessage: (msg: LiveServerMessage) => {
            if (!this.closed) this.handleServerMessage(msg)
          },
          onerror: (err: ErrorEvent) => {
            if (this.closed) return
            this.opts.callbacks.onStatus(
              'error',
              err?.message || 'Live voice connection interrupted.'
            )
          },
          onclose: (ev: CloseEvent) => {
            this.connected = false
            this.session = null
            this.stopTimers()
            if (!this.closed) {
              const reason = ev?.reason ? ` (${ev.reason})` : ''
              this.opts.callbacks.onStatus(
                'idle',
                ev?.code && ev.code !== 1000 ? `Voice disconnected${reason}` : ''
              )
            }
          },
        },
      })

      if (this.closed) {
        try {
          session.close()
        } catch {
          /* ignore */
        }
        return false
      }

      this.session = session
      this.connected = true
      this.opts.callbacks.onStatus(
        this.muted ? 'muted' : 'listening',
        this.micReady
          ? `Live · ${liveModel} · ${this.shareView ? 'sees 3D view' : 'manifest only · view private'}`
          : `Live · ${liveModel} · type below`
      )

      if (this.micReady) {
        this.audio.startCapture()
      }

      if (this.shareView) {
        this.sendVideoFrameNow()
      }
      this.startTimers()
      return true
    } catch (err) {
      this.disconnect()
      const msg = err instanceof Error ? err.message : 'Could not connect to Gemini Live.'
      this.opts.callbacks.onStatus('error', msg)
      return false
    }
  }

  private handleServerMessage(msg: LiveServerMessage): void {
    const sc = msg.serverContent

    if (sc?.interrupted) {
      const wasSpeaking = this.modelSpeaking
      this.audio.stopPlayback()
      this.currentAiTranscript = ''
      if (wasSpeaking) {
        this.opts.callbacks.onBargeIn?.()
      }
    }

    if (sc?.inputTranscription?.text) {
      this.currentUserTranscript += sc.inputTranscription.text
      this.opts.callbacks.onCaption({
        speaker: 'user',
        text: this.currentUserTranscript.trim(),
      })
    }

    if (sc?.outputTranscription?.text) {
      this.currentUserTranscript = ''
      this.currentAiTranscript += sc.outputTranscription.text
      this.opts.callbacks.onCaption({
        speaker: 'ai',
        text: this.currentAiTranscript.trim(),
      })
    }

    if (sc?.modelTurn?.parts) {
      for (const part of sc.modelTurn.parts) {
        if (part.inlineData?.data && part.inlineData.mimeType?.startsWith('audio/')) {
          this.audio.enqueuePcm24k(part.inlineData.data)
        }
      }
    }

    if (sc?.turnComplete) {
      this.currentAiTranscript = ''
      this.currentUserTranscript = ''
      this.flushPendingInteraction()
    }

    if (msg.toolCall?.functionCalls && msg.toolCall.functionCalls.length > 0) {
      this.handlingToolCall = true
      let responses: Array<{ id: string | undefined; name: string; response: Record<string, unknown> }> = []
      try {
        responses = msg.toolCall.functionCalls.map((fc) => {
          const name = fc.name || ''
          const args = (fc.args as Record<string, unknown>) || {}
          try {
            const result = this.opts.onToolCall(name, args)
            if (result.actionLabel) {
              this.opts.callbacks.onAction(result.actionLabel)
            }
            return {
              id: fc.id,
              name,
              response: result.response,
            }
          } catch (err) {
            return {
              id: fc.id,
              name,
              response: {
                ok: false,
                error: err instanceof Error ? err.message : 'Tool action failed',
              },
            }
          }
        })

        this.session?.sendToolResponse({ functionResponses: responses })
      } catch {
        /* ignore transient tool response failure */
      } finally {
        this.handlingToolCall = false
      }

      if (this.shareView) {
        setTimeout(() => this.sendVideoFrameNow(), 220)
      }
    }
  }

  /** Toggle microphone mute while keeping the 3D session connected. */
  setMuted(muted: boolean): void {
    this.muted = muted
    if (muted) this.lastMicRms = 0
    if (this.connected && !this.modelSpeaking) {
      this.opts.callbacks.onStatus(muted ? 'muted' : 'listening', this.statusDetailText())
    }
  }

  /** Send a typed message into the active live voice conversation (handy if mic is muted/unavailable). */
  sendTextMessage(text: string): void {
    const trimmed = text.trim()
    if (!trimmed || !this.connected || !this.session) return
    this.audio.stopPlayback()
    this.currentAiTranscript = ''
    this.opts.callbacks.onCaption({ speaker: 'user', text: trimmed })
    if (this.shareView) this.sendVideoFrameNow()
    try {
      this.session.sendClientContent({
        turns: [{ role: 'user', parts: [{ text: trimmed }] }],
        turnComplete: true,
      })
    } catch {
      /* ignore */
    }
  }

  /**
   * Inform Chalk about a meaningful live 3D interaction (e.g. hovering/selecting a part,
   * slicing with section plane, changing explode %, orbiting, or dragging a physics slider).
   * Streams a fresh video frame only if Share View is enabled; always sends state updates.
   */
  notifyInteraction(summary?: string): void {
    if (!this.connected || this.closed || !this.session || this.handlingToolCall) return

    if (this.shareView) {
      if (this.interactionFrameTimer) clearTimeout(this.interactionFrameTimer)
      this.interactionFrameTimer = setTimeout(() => {
        this.interactionFrameTimer = null
        this.sendVideoFrameNow()
      }, INTERACTION_FRAME_DEBOUNCE_MS)
    }

    if (summary && summary.trim()) {
      this.pendingInteractionSummary = summary.trim()
      if (!this.modelSpeaking) {
        this.flushPendingInteraction()
      }
    }
  }

  private flushPendingInteraction(): void {
    if (!this.pendingInteractionSummary || !this.connected || this.closed || !this.session) return
    const now = performance.now()
    if (now - this.lastStateSentAt < INTERACTION_STATE_THROTTLE_MS) return
    const text = `[3D INTERACTION] ${this.pendingInteractionSummary}`
    this.pendingInteractionSummary = null
    this.lastStateSentAt = now
    try {
      this.session.sendClientContent({
        turns: [{ role: 'user', parts: [{ text }] }],
        turnComplete: false,
      })
    } catch {
      /* ignore */
    }
  }

  private sendVideoFrameNow(): void {
    if (!this.shareView || !this.connected || this.closed || !this.session) return
    if (this.opts.captureFrameJpegAsync) {
      if (this.capturingAsync) return
      this.capturingAsync = true
      void this.opts
        .captureFrameJpegAsync()
        .then((jpegBase64) => {
          if (!jpegBase64 || !this.shareView || !this.connected || this.closed || !this.session) {
            return
          }
          try {
            this.session.sendRealtimeInput({
              video: {
                data: jpegBase64,
                mimeType: 'image/jpeg',
              },
            })
          } catch {
            /* ignore transient frame send errors */
          }
        })
        .catch(() => {})
        .finally(() => {
          this.capturingAsync = false
        })
      return
    }
    if (!this.opts.captureFrameJpeg) return
    try {
      const jpegBase64 = this.opts.captureFrameJpeg()
      if (!jpegBase64) return
      this.session.sendRealtimeInput({
        video: {
          data: jpegBase64,
          mimeType: 'image/jpeg',
        },
      })
    } catch {
      /* ignore transient frame capture errors */
    }
  }

  private startTimers(): void {
    this.stopTimers()
    this.frameTimer = setInterval(() => {
      if (this.shareView) this.sendVideoFrameNow()
      if (!this.modelSpeaking) this.flushPendingInteraction()
    }, FRAME_INTERVAL_MS)

    const pumpLevels = () => {
      if (this.closed || !this.connected) return
      const aiLevel = this.audio.getPlaybackLevel()
      this.opts.callbacks.onLevels(this.lastMicRms, aiLevel)
      this.levelRaf = requestAnimationFrame(pumpLevels)
    }
    this.levelRaf = requestAnimationFrame(pumpLevels)
  }

  private stopTimers(): void {
    if (this.frameTimer) {
      clearInterval(this.frameTimer)
      this.frameTimer = null
    }
    if (this.interactionFrameTimer) {
      clearTimeout(this.interactionFrameTimer)
      this.interactionFrameTimer = null
    }
    if (this.levelRaf) {
      cancelAnimationFrame(this.levelRaf)
      this.levelRaf = 0
    }
  }

  disconnect(): void {
    this.closed = true
    this.connected = false
    this.stopTimers()
    this.audio.onPcmChunk = null
    this.audio.onMicRms = null
    this.audio.onPlaybackStateChange = null
    this.audio.stopPlayback()
    this.audio.releaseMic()
    try {
      this.session?.close()
    } catch {
      /* ignore */
    }
    this.session = null
  }
}
