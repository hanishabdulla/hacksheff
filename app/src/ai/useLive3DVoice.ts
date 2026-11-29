import { isNetworkBlocked, OFF_GRID_CHANGE_EVENT } from '../notebook/offGrid'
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
  workspaceKind: 'pearce' | 'workshop' | 'notebook'
  shareView?: boolean
  systemInstruction?: string
  systemPromptOverride?: string
  onSpeech?: (text: string) => void
  onInputStart?: () => void
  onTurn?: (turn: { speaker: 'user' | 'ai'; text: string }) => void
  onInterrupted?: () => void
  onStop?: () => void
  getContextSummary: () => string
  captureFrameJpeg?: () => string | null
  captureFrameJpegAsync?: () => Promise<string | null>
  tools: FunctionDeclaration[]
  onToolCall: (name: string, args: Record<string, unknown>) => Live3DToolResult | Promise<Live3DToolResult>
  onBargeIn?: () => void
  pushToTalk?: boolean
  onCompletedUtterance?: (text: string) => boolean | Promise<boolean>
}

export function useLive3DVoice(options: UseLive3DVoiceOptions) {
  const [status, setStatus] = useState<Live3DStatus>('idle')
  const [detail, setDetail] = useState('')
  const [muted, setMuted] = useState(false)
  const [recording, setRecording] = useState(false)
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
    optsRef.current.onStop?.()
    sessionRef.current?.disconnect()
    sessionRef.current = null
    setStatus('idle')
    setDetail('')
    setMuted(false)
    setRecording(false)
    setMicLevel(0)
    setAiLevel(0)
    setCaption(null)
    setActionChip('')
  }, [])

  const start = useCallback((microphone = true, initialText?: string) => {
    if (sessionRef.current) return sessionRef.current
    const opts = optsRef.current
    const session = new Live3DTutorSession({
      apiKey: opts.apiKey || '',
      tutorStyle: opts.tutorStyle || 'explain',
      workspaceKind: opts.workspaceKind,
      systemInstruction: opts.systemInstruction,
      systemPromptOverride: opts.systemPromptOverride,
      shareView: opts.shareView,
      microphone,
      pushToTalk: opts.pushToTalk !== false,
      onCompletedUtterance: text => optsRef.current.onCompletedUtterance?.(text) ?? false,
      getContextSummary: () => optsRef.current.getContextSummary(),
      captureFrameJpeg: opts.captureFrameJpeg ? () => optsRef.current.captureFrameJpeg?.() ?? null : undefined,
      captureFrameJpegAsync: opts.captureFrameJpegAsync
        ? () => optsRef.current.captureFrameJpegAsync?.() ?? Promise.resolve(null)
        : undefined,
      tools: opts.tools,
      onToolCall: (name, args) => opts.onToolCall(name, args),
      callbacks: {
        onStatus: (next, info) => {
          if (sessionRef.current !== session) return
          if (next === 'idle' || next === 'error') opts.onStop?.()
          setStatus(next)
          if (next === 'muted') setMuted(true)
          if (next === 'listening') setMuted(false)
          if (info !== undefined) setDetail(info)
          if (next === 'idle' || next === 'error') {
            session.disconnect(false)
            sessionRef.current = null
            setMicLevel(0)
            setAiLevel(0)
          }
        },
        onRecordingChange: next => { if (sessionRef.current === session) setRecording(next) },
        onCaption: (next) => { if (sessionRef.current === session) setCaption(next) },
        onTurn: turn => opts.onTurn?.(turn),
        onSpeech: text => opts.onSpeech?.(text),
        onInputStart: () => opts.onInputStart?.(),
        onInterrupted: () => optsRef.current.onInterrupted?.(),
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
    setMuted(!microphone)
    setCaption(null)
    setActionChip('')
    void session.start().then(ok => {
      if (ok && sessionRef.current === session && initialText) session.sendTextMessage(initialText)
    })
    return session
  }, [])

  const pressToTalk = useCallback(async () => {
    const session = sessionRef.current || start(true)
    return session.beginPushToTalk()
  }, [start])
  const releaseToTalk = useCallback(async () => { await sessionRef.current?.endPushToTalk() }, [])
  const cancelTalk = useCallback(() => { void sessionRef.current?.endPushToTalk(true); setRecording(false) }, [])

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
    if (muted) {
      void s.enableMicrophone().then(ok => { if (ok) { s.setMuted(false); setMuted(false) } })
    } else { s.setMuted(true); setMuted(true) }
  }, [muted])

  const sendText = useCallback((text: string) => {
    if (sessionRef.current?.isConnected) sessionRef.current.sendTextMessage(text)
    else if (!sessionRef.current) start(false, text)
  }, [start])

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
    const offline = () => { if (isNetworkBlocked()) stop() }
    window.addEventListener(OFF_GRID_CHANGE_EVENT, offline)
    window.addEventListener('offline', offline)
    document.addEventListener('visibilitychange', onHidden)
    return () => {
      window.removeEventListener(OFF_GRID_CHANGE_EVENT, offline)
      window.removeEventListener('offline', offline)
      document.removeEventListener('visibilitychange', onHidden)
      stop()
    }
  }, [stop])

  return {
    status,
    detail,
    muted,
    recording,
    micLevel,
    aiLevel,
    caption,
    actionChip,
    isActive: status !== 'idle',
    isSpeaking: status === 'speaking',
    start,
    pressToTalk,
    releaseToTalk,
    cancelTalk,
    stop,
    toggle,
    toggleMute,
    sendText,
    notifyInteraction,
    interrupt: () => sessionRef.current?.interrupt(),
    bargeIn,
  }
}
