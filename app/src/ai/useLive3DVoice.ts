import { useCallback, useEffect, useRef, useState } from 'react'
import type { FunctionDeclaration } from '@google/genai'
import type { TutorStyle } from './geminiSession'
import {
  Live3DTutorSession,
  type Live3DStatus,
  type Live3DToolResult,
} from './live3dSession'

export interface UseLive3DVoiceOptions {
  apiKey?: string
  tutorStyle?: TutorStyle
  workspaceKind: 'pearce' | 'workshop'
  shareView?: boolean
  systemPromptOverride?: string
  getContextSummary: () => string
  captureFrameJpeg?: () => string | null
  captureFrameJpegAsync?: () => Promise<string | null>
  tools: FunctionDeclaration[]
  onToolCall: (name: string, args: Record<string, unknown>) => Live3DToolResult
  onBargeIn?: () => void
}

export function useLive3DVoice(options: UseLive3DVoiceOptions) {
  const [status, setStatus] = useState<Live3DStatus>('idle')
  const [detail, setDetail] = useState('')
  const [muted, setMuted] = useState(false)
  const [micLevel, setMicLevel] = useState(0)
  const [aiLevel, setAiLevel] = useState(0)
  const [caption, setCaption] = useState<{ speaker: 'user' | 'ai'; text: string } | null>(null)
  const [actionChip, setActionChip] = useState('')

  const sessionRef = useRef<Live3DTutorSession | null>(null)
  const actionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const lastLevelSyncRef = useRef(0)
  const optsRef = useRef(options)
  optsRef.current = options

  const stop = useCallback(() => {
    if (actionTimerRef.current) {
      clearTimeout(actionTimerRef.current)
      actionTimerRef.current = null
    }
    sessionRef.current?.disconnect()
    sessionRef.current = null
    setStatus('idle')
    setDetail('')
    setMuted(false)
    setMicLevel(0)
    setAiLevel(0)
    setCaption(null)
    setActionChip('')
  }, [])

  const start = useCallback(() => {
    if (sessionRef.current) {
      stop()
      return
    }
    const opts = optsRef.current
    const session = new Live3DTutorSession({
      apiKey: opts.apiKey || '',
      tutorStyle: opts.tutorStyle || 'explain',
      workspaceKind: opts.workspaceKind,
      shareView: opts.shareView,
      systemPromptOverride: opts.systemPromptOverride,
      getContextSummary: () => optsRef.current.getContextSummary(),
      captureFrameJpeg: opts.captureFrameJpeg ? () => optsRef.current.captureFrameJpeg?.() ?? null : undefined,
      captureFrameJpegAsync: opts.captureFrameJpegAsync
        ? () => optsRef.current.captureFrameJpegAsync?.() ?? Promise.resolve(null)
        : undefined,
      tools: opts.tools,
      onToolCall: (name, args) => optsRef.current.onToolCall(name, args),
      callbacks: {
        onStatus: (next, info) => {
          setStatus(next)
          if (info !== undefined) setDetail(info)
          if (next === 'idle') {
            sessionRef.current = null
            setMicLevel(0)
            setAiLevel(0)
          }
        },
        onCaption: (next) => setCaption(next),
        onAction: (label) => {
          setActionChip(label)
          if (actionTimerRef.current) clearTimeout(actionTimerRef.current)
          actionTimerRef.current = setTimeout(() => setActionChip(''), 4200)
        },
        onLevels: (mic, ai) => {
          const now = performance.now()
          if (now - lastLevelSyncRef.current < 55) return
          lastLevelSyncRef.current = now
          setMicLevel(mic)
          setAiLevel(ai)
        },
        onBargeIn: () => optsRef.current.onBargeIn?.(),
      },
    })
    sessionRef.current = session
    setMuted(false)
    setCaption(null)
    setActionChip('')
    void session.start()
  }, [stop])

  const toggle = useCallback(() => {
    if (status === 'idle' || status === 'error') {
      if (status === 'error') stop()
      start()
    } else {
      stop()
    }
  }, [status, start, stop])

  const toggleMute = useCallback(() => {
    const s = sessionRef.current
    if (!s) return
    const next = !s.isMuted
    s.setMuted(next)
    setMuted(next)
  }, [])

  const sendText = useCallback((text: string) => {
    sessionRef.current?.sendTextMessage(text)
  }, [])

  useEffect(() => {
    if (options.shareView !== undefined) {
      sessionRef.current?.setShareView(options.shareView)
    }
  }, [options.shareView])

  const notifyInteraction = useCallback((summary?: string) => {
    sessionRef.current?.notifyInteraction(summary)
  }, [])

  const bargeIn = useCallback(() => {
    return sessionRef.current?.bargeIn() ?? false
  }, [])

  // Cleanly release mic & WebSocket when the 3D viewer unmounts or tab hides.
  useEffect(() => {
    const onHidden = () => {
      if (document.hidden && sessionRef.current) stop()
    }
    document.addEventListener('visibilitychange', onHidden)
    return () => {
      document.removeEventListener('visibilitychange', onHidden)
      stop()
    }
  }, [stop])

  return {
    status,
    detail,
    muted,
    micLevel,
    aiLevel,
    caption,
    actionChip,
    isActive: status !== 'idle',
    isSpeaking: status === 'speaking',
    start,
    stop,
    toggle,
    toggleMute,
    sendText,
    notifyInteraction,
    bargeIn,
  }
}
