import { ENGLISH_ONLY } from './language'
import {
  GoogleGenAI,
  Modality,
  ThinkingLevel,
  type Content,
  type LiveServerMessage,
} from '@google/genai'
import type { Editor } from 'tldraw'
import { Box } from 'tldraw'
import type { DiagramSelection, WorldScene } from '../worlds/contracts'
import { AudioEngine, arrayBufferToBase64 } from './audioEngine'
import { withAbort } from './cancellation'
import {
  captureViewportSnapshot,
  executeCanvasTool,
  type CanvasSnapshot,
} from './canvasActions'
import { buildSystemPrompt, CANVAS_TOOLS } from './tools'

export type VoiceMode = 'live' | 'turn'
export type TutorStyle = 'tutor' | 'explain'
export type OrbState = 'idle' | 'listening' | 'thinking' | 'speaking'
export type ConnStatus = 'disconnected' | 'connecting' | 'connected' | 'fallback'

export interface DetectedModels {
  liveModel: string | null
  flashModel: string
  imageModel: string
  allLiveModels: string[]
}

export interface SessionCallbacks {
  onOrbState: (state: OrbState) => void
  onConnStatus: (status: ConnStatus, detail?: string) => void
  onCaption: (text: string, speaker: 'ai' | 'user') => void
  onLog: (msg: string) => void
}

/**
 * Inspects the user's Gemini API key via REST (v1beta) to pick the best verified
 * Live, Flash, and Image models automatically.
 */
export async function detectBestModels(apiKey: string): Promise<DetectedModels> {
  const defaultFlash = 'gemini-flash-latest'
  const defaultImage = 'gemini-3.1-flash-lite-image'
  const defaultLive = 'gemini-3.8-live'

  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}&pageSize=200`
    )
    if (!res.ok) {
      return {
        liveModel: defaultLive,
        flashModel: defaultFlash,
        imageModel: defaultImage,
        allLiveModels: [],
      }
    }
    const data = (await res.json()) as {
      models?: Array<{ name: string; supportedGenerationMethods?: string[] }>
    }
    const models = data.models || []

    const bidiNames = models
      .filter((m) => m.supportedGenerationMethods?.includes('bidiGenerateContent'))
      .map((m) => m.name.replace(/^models\//, ''))

    const genNames = models
      .filter((m) => m.supportedGenerationMethods?.includes('generateContent'))
      .map((m) => m.name.replace(/^models\//, ''))

    const livePriority = [
      'gemini-3.8-live',
      'gemini-3.1-flash-live-preview',
      'gemini-2.5-flash-native-audio-latest',
      'gemini-2.5-flash-native-audio-preview-12-2025',
    ]
    const liveModel =
      livePriority.find((p) => bidiNames.includes(p)) ||
      bidiNames.find((n) => n.includes('live') || n.includes('native-audio')) ||
      bidiNames[0] ||
      null

    const flashPriority = [
      'gemini-3.8-flash',
      'gemini-3.7-flash',
      'gemini-3.6-flash',
      'gemini-3.5-flash',
      'gemini-flash-latest',
    ]
    const flashModel =
      flashPriority.find((p) => genNames.includes(p)) ||
      genNames.find(
        (n) =>
          n.includes('flash') &&
          !n.includes('live') &&
          !n.includes('tts') &&
          !n.includes('image') &&
          !n.includes('audio')
      ) ||
      defaultFlash

    const imagePriority = [
      'gemini-3.1-flash-lite-image',
      'gemini-3.1-flash-image',
      'gemini-3-pro-image',
      'gemini-2.5-flash-image',
    ]
    const imageModel =
      imagePriority.find((p) => genNames.includes(p)) ||
      genNames.find((n) => n.includes('image')) ||
      defaultImage

    return { liveModel, flashModel, imageModel, allLiveModels: bidiNames }
  } catch {
    return {
      liveModel: defaultLive,
      flashModel: defaultFlash,
      imageModel: defaultImage,
      allLiveModels: [],
    }
  }
}

type LiveSessionHandle = Awaited<ReturnType<GoogleGenAI['live']['connect']>>

export class ChalkSession {
  public ai: GoogleGenAI
  public flashModel: string
  public imageModel: string
  public liveModel: string | null
  public voiceMode: VoiceMode
  public tutorStyle: TutorStyle

  private apiKey: string
  private editor: Editor
  private audio: AudioEngine
  private cb: SessionCallbacks

  private liveSession: LiveSessionHandle | null = null
  private liveFailedCount = 0
  private lastSnap: CanvasSnapshot | null = null
  private turnHistory: Content[] = []
  private currentAiCaption = ''
  private isPlayingAudio = false
  private thinkingTimeout: ReturnType<typeof setTimeout> | null = null
  private contextCapture = false
  private selectedTurn: AbortController | null = null

  constructor(opts: {
    apiKey: string
    flashModel: string
    imageModel: string
    liveModel: string | null
    voiceMode: VoiceMode
    tutorStyle: TutorStyle
    editor: Editor
    audio: AudioEngine
    callbacks: SessionCallbacks
  }) {
    this.apiKey = opts.apiKey
    // Always use v1beta so gemini-3.8-flash / gemini-3.1-flash-lite-image never hit v1 404s!
    this.ai = new GoogleGenAI({
      apiKey: opts.apiKey,
      httpOptions: { apiVersion: 'v1beta' },
    })
    this.flashModel = opts.flashModel
    this.imageModel = opts.imageModel
    this.liveModel = opts.liveModel
    this.voiceMode = opts.liveModel ? opts.voiceMode : 'turn'
    this.tutorStyle = opts.tutorStyle
    this.editor = opts.editor
    this.audio = opts.audio
    this.cb = opts.callbacks

    this.audio.onPcmChunk = (buf) => {
      if (!this.contextCapture && this.voiceMode === 'live' && this.liveSession) {
        try {
          this.liveSession.sendRealtimeInput({
            audio: {
              data: arrayBufferToBase64(buf),
              mimeType: 'audio/pcm;rate=16000',
            },
          })
        } catch {
          // ignore transient send errors
        }
      }
    }

    this.audio.onPlaybackStateChange = (playing) => {
      this.isPlayingAudio = playing
      if (playing) {
        this.clearThinkingTimeout()
        this.cb.onOrbState('speaking')
      } else {
        this.cb.onOrbState('idle')
      }
    }
  }

  /** Explore records one structured multimodal turn; do not also stream it to Live. */
  setContextCapture(active: boolean): void {
    this.contextCapture = active
  }

  private setThinkingWithTimeout(): void {
    this.clearThinkingTimeout()
    this.cb.onOrbState('thinking')
    this.thinkingTimeout = setTimeout(() => {
      this.cb.onOrbState('idle')
      this.cb.onLog('Response timeout — reset to ready')
    }, 20000)
  }

  private clearThinkingTimeout(): void {
    if (this.thinkingTimeout) {
      clearTimeout(this.thinkingTimeout)
      this.thinkingTimeout = null
    }
  }

  async connectLiveIfNeeded(): Promise<boolean> {
    if (this.voiceMode !== 'live') {
      this.cb.onConnStatus('fallback', `Turn mode · ${this.flashModel}`)
      return false
    }
    if (!this.liveModel) {
      this.voiceMode = 'turn'
      this.cb.onConnStatus('fallback', `No Live model on key — using ${this.flashModel}`)
      return false
    }
    if (this.liveSession) return true

    this.cb.onConnStatus('connecting', `Connecting ${this.liveModel}…`)
    try {
      const liveAi = new GoogleGenAI({
        apiKey: this.apiKey,
        httpOptions: { apiVersion: 'v1alpha' },
      })

      const session = await liveAi.live.connect({
        model: this.liveModel,
        config: {
          responseModalities: [Modality.AUDIO],
          systemInstruction: {
            parts: [{ text: (buildSystemPrompt(this.tutorStyle) + '\n' + ENGLISH_ONLY) }],
          },
          tools: [{ functionDeclarations: CANVAS_TOOLS }],
          speechConfig: {
            voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Kore' } },
          },
          realtimeInputConfig: {
            automaticActivityDetection: { disabled: true },
          },
          inputAudioTranscription: {},
          outputAudioTranscription: {},
          contextWindowCompression: { slidingWindow: {} },
        },
        callbacks: {
          onopen: () => {
            this.liveFailedCount = 0
            this.cb.onConnStatus('connected', `Live · ${this.liveModel}`)
            this.cb.onLog(`Live WebSocket connected (${this.liveModel})`)
          },
          onmessage: (msg: LiveServerMessage) => {
            this.handleLiveMessage(msg)
          },
          onerror: (e: ErrorEvent) => {
            this.cb.onLog(`Live error: ${e.message || 'WebSocket error'}`)
          },
          onclose: (e: CloseEvent) => {
            this.liveSession = null
            this.cb.onLog(`Live closed (${e.code} ${e.reason || ''})`)
            this.liveFailedCount++
            if (this.liveFailedCount >= 2 && this.voiceMode === 'live') {
              this.voiceMode = 'turn'
              this.cb.onConnStatus('fallback', `Auto-fallback to ${this.flashModel}`)
            } else if (this.voiceMode === 'live') {
              this.cb.onConnStatus('disconnected', 'Live disconnected — hold orb to reconnect')
            }
          },
        },
      })

      this.liveSession = session
      return true
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      this.cb.onLog(`Live connect failed: ${msg}`)
      this.liveFailedCount++
      this.voiceMode = 'turn'
      this.cb.onConnStatus('fallback', `Fallback · ${this.flashModel}`)
      return false
    }
  }

  private handleLiveMessage(msg: LiveServerMessage): void {
    const sc = msg.serverContent
    if (sc?.interrupted) {
      this.audio.stopPlayback()
      this.currentAiCaption = ''
    }

    if (sc?.inputTranscription?.text) {
      this.cb.onCaption(sc.inputTranscription.text, 'user')
    }

    if (sc?.outputTranscription?.text) {
      this.currentAiCaption += sc.outputTranscription.text
      this.cb.onCaption(this.currentAiCaption, 'ai')
    }

    if (sc?.modelTurn?.parts) {
      for (const part of sc.modelTurn.parts) {
        if (part.inlineData?.data && part.inlineData.mimeType?.startsWith('audio/')) {
          this.audio.enqueuePcm24k(part.inlineData.data)
        }
      }
    }

    if (sc?.turnComplete) {
      this.clearThinkingTimeout()
      this.currentAiCaption = ''
      if (!this.isPlayingAudio) {
        this.cb.onOrbState('idle')
      }
    }

    if (msg.toolCall?.functionCalls && msg.toolCall.functionCalls.length > 0) {
      const snap = this.lastSnap
      const calls = msg.toolCall.functionCalls

      try {
        this.liveSession?.sendToolResponse({
          functionResponses: calls.map((fc) => ({
            id: fc.id,
            name: fc.name,
            response: {
              ok: true,
              status:
                fc.name === 'spawn_widget' || fc.name === 'spawn_diagram'
                  ? 'building'
                  : 'drawn',
            },
          })),
        })
      } catch {
        // ignore
      }

      if (snap) {
        for (const fc of calls) {
          this.cb.onLog(`Tool: ${fc.name}(${JSON.stringify(fc.args || {})})`)
          executeCanvasTool(this.editor, this.ai, this.flashModel, this.imageModel, snap, {
            name: fc.name || '',
            args: (fc.args as Record<string, unknown>) || {},
          }).catch((e) => this.cb.onLog(`Tool error: ${String(e)}`))
        }
      }
    }
  }

  async onOrbPress(): Promise<void> {
    this.audio.stopPlayback()
    this.currentAiCaption = ''
    this.cb.onOrbState('listening')

    const snapPromise = captureViewportSnapshot(this.editor)
    this.audio.startCapture()
    this.lastSnap = await snapPromise

    if (this.voiceMode === 'live') {
      const ok = await this.connectLiveIfNeeded()
      if (ok && this.liveSession && this.lastSnap) {
        try {
          this.liveSession.sendRealtimeInput({
            video: {
              data: this.lastSnap.jpegBase64,
              mimeType: 'image/jpeg',
            },
          })
          this.liveSession.sendRealtimeInput({ activityStart: {} })
        } catch (err) {
          this.cb.onLog(`Live send error: ${String(err)}`)
        }
      }
    }
  }

  async onOrbRelease(): Promise<void> {
    const { wavBase64, durationMs } = await this.audio.stopCapture()

    if (this.voiceMode === 'live' && this.liveSession) {
      try {
        this.liveSession.sendRealtimeInput({ activityEnd: {} })
      } catch {
        this.cb.onOrbState('idle')
        return
      }
      if (durationMs < 250) {
        this.cb.onOrbState('idle')
      } else {
        this.setThinkingWithTimeout()
      }
      return
    }

    if (durationMs < 250) {
      this.cb.onOrbState('idle')
      return
    }

    this.setThinkingWithTimeout()
    await this.runTurnBased({ audioWavBase64: wavBase64 })
  }

  async sendTextPrompt(text: string): Promise<void> {
    if (!text.trim()) return
    this.audio.stopPlayback()
    this.cb.onCaption(text, 'user')
    this.setThinkingWithTimeout()
    this.lastSnap = await captureViewportSnapshot(this.editor)
    await this.runTurnBased({ text })
  }

  /** Keep tutor annotations grounded in the selected ink and bounded simulation telemetry. */
  async sendSelectedPrompt(text: string, selection: DiagramSelection, world?: WorldScene | null, snapshot?: unknown, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted()
    const { x, y, w, h } = selection.bounds
    this.audio.stopPlayback()
    this.cb.onCaption(text.split('\n')[0].slice(0, 180), 'user')
    this.setThinkingWithTimeout()
    this.lastSnap = {
      bounds: new Box(x, y, w, h),
      jpegBase64: selection.imageDataUrl.split(',')[1],
      mimeType: selection.imageDataUrl.match(/^data:([^;]+);/)?.[1] || 'image/jpeg',
      isEmpty: false,
    }
    const context = world ? `\nCurrent physical scene (SI units): ${JSON.stringify(world)}\nLatest measured state: ${JSON.stringify(snapshot)}\nThe 3D experiment already exists. Explain it with notebook annotations rather than spawning an HTML widget. The pendulum uses planar, frictionless point masses with rigid links. Distinguish the small-angle single-pendulum approximation from double-pendulum dynamics.` : ''
    const controller = new AbortController()
    this.selectedTurn?.abort(new DOMException('Superseded', 'AbortError'))
    this.selectedTurn = controller
    const abort = () => controller.abort(signal?.reason)
    signal?.addEventListener('abort', abort, { once: true })
    const deadline = setTimeout(() => controller.abort(new Error('The tutor took too long. Please ask again.')), 20_000)
    try {
      await this.runTurnBased({ text: text + context, signal: controller.signal })
    } finally {
      clearTimeout(deadline)
      signal?.removeEventListener('abort', abort)
      if (this.selectedTurn === controller) {
        this.selectedTurn = null
        this.clearThinkingTimeout()
        if (controller.signal.aborted) this.cb.onOrbState('idle')
      }
    }
  }

  private async runTurnBased(input: { audioWavBase64?: string; text?: string; signal?: AbortSignal }): Promise<void> {
    input.signal?.throwIfAborted()
    const snap = this.lastSnap || (await captureViewportSnapshot(this.editor))
    this.lastSnap = snap

    const userParts: Array<Record<string, unknown>> = [
      {
        inlineData: {
          mimeType: snap.mimeType || 'image/jpeg',
          data: snap.jpegBase64,
        },
      },
    ]

    if (input.audioWavBase64) {
      userParts.push({
        inlineData: {
          mimeType: 'audio/wav',
          data: input.audioWavBase64,
        },
      })
      userParts.push({
        text: 'Respond in English to what the student just asked aloud about this whiteboard. Use board tools (spawn_diagram, spawn_widget, highlight, draw_arrow, add_note) to mark or visualize your answer.',
      })
    } else if (input.text) {
      userParts.push({ text: input.text })
    }

    const contents: Content[] = [
      ...this.turnHistory.slice(-6),
      { role: 'user', parts: userParts as Content['parts'] },
    ]

    try {
      const res = await withAbort(this.ai.models.generateContent({
        model: this.flashModel,
        contents,
        config: {
          abortSignal: input.signal,
          systemInstruction: (buildSystemPrompt(this.tutorStyle) + '\n' + ENGLISH_ONLY),
          tools: [{ functionDeclarations: CANVAS_TOOLS }],
          temperature: 0.35,
          thinkingConfig: this.flashModel.includes('gemini-3') ? { thinkingLevel: ThinkingLevel.LOW } : undefined,
        },
      }), input.signal)
      input.signal?.throwIfAborted()

      const calls = res.functionCalls || []
      let spokenText = res.text?.trim() || ''

      // Execute all canvas tools immediately
      const toolResults: string[] = []
      for (const fc of calls) {
        input.signal?.throwIfAborted()
        this.cb.onLog(`Tool: ${fc.name}(${JSON.stringify(fc.args || {})})`)
        const summary = await withAbort(executeCanvasTool(
          this.editor,
          this.ai,
          this.flashModel,
          this.imageModel,
          snap,
          {
            name: fc.name || '',
            args: (fc.args as Record<string, unknown>) || {},
          }, input.signal,
        ), input.signal)
        toolResults.push(summary)
      }

      // Fast 1-2 sentence spoken line if model only emitted tool calls
      if (!spokenText && calls.length > 0) {
        const follow = await withAbort(this.ai.models.generateContent({
          model: this.flashModel,
          contents: [
            ...contents,
            {
              role: 'model',
              parts: [{ text: `I just put on the whiteboard: ${toolResults.join(' ')}` }],
            },
            {
              role: 'user',
              parts: [
                {
                  text: 'Give a warm, spoken 1–2 sentence English explanation to the student about what you just put on the board. No markdown, no coordinates.',
                },
              ],
            },
          ],
          config: {
            abortSignal: input.signal,
            systemInstruction: (buildSystemPrompt(this.tutorStyle) + '\n' + ENGLISH_ONLY),
            temperature: 0.4,
            thinkingConfig: this.flashModel.includes('gemini-3') ? { thinkingLevel: ThinkingLevel.LOW } : undefined,
          },
        }), input.signal)
        spokenText = follow.text?.trim() || 'Take a look at what I just put on the board.'
      }

      input.signal?.throwIfAborted()
      this.turnHistory.push(
        { role: 'user', parts: [{ text: input.text || '[Student spoke about the whiteboard]' }] },
        { role: 'model', parts: [{ text: spokenText }] }
      )

      this.clearThinkingTimeout()
      if (spokenText) {
        this.cb.onCaption(spokenText, 'ai')
        await withAbort(this.audio.speakTextFallback(spokenText), input.signal)
      } else {
        this.cb.onOrbState('idle')
      }
    } catch (err) {
      if (input.signal?.aborted) throw input.signal.reason
      this.clearThinkingTimeout()
      const msg = err instanceof Error ? err.message : String(err)
      this.cb.onLog(`Turn error: ${msg}`)
      this.cb.onCaption(`Error: ${msg.slice(0, 110)}`, 'ai')
      this.cb.onOrbState('idle')
    }
  }

  disconnect(): void {
    this.selectedTurn?.abort(new DOMException('Disconnected', 'AbortError'))
    this.clearThinkingTimeout()
    try {
      this.liveSession?.close()
    } catch {
      // ignore
    }
    this.liveSession = null
  }
}
