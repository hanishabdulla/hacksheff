import { useEffect, useRef, useState, type ReactNode } from 'react'

/** Holding longer than this (mouse / keyboard) means "push-to-talk": releasing sends. */
export const HOLD_THRESHOLD_MS = 450

type Phase = 'idle' | 'holding' | 'toggled'

/**
 * Microphone button: **tap to start recording, tap again to stop and send.**
 *
 * - Touch and Apple Pencil toggle on *pointerup*. iPadOS only grants the user activation that the
 *   microphone and audio need on touch *end*, and it fires pointercancel / lostpointercapture when
 *   the permission prompt or a system gesture appears, which made hold-to-talk unusable on iPad.
 * - Mouse and keyboard also keep hold-to-talk: press and hold, then release to send. A quick click or
 *   key tap leaves recording on until the next click/tap.
 * - Escape cancels; leaving the app cancels. Window blur does not (permission prompts blur Safari).
 */
export function HoldToTalk({
  onPress,
  onRelease,
  onCancel,
  recording = false,
  disabled = false,
  className = '',
  children,
  label = 'Tap to talk',
  title,
}: {
  onPress: () => unknown
  onRelease: () => unknown
  onCancel: () => unknown
  recording?: boolean
  disabled?: boolean
  className?: string
  children: ReactNode
  label?: string
  title?: string
}) {
  const phase = useRef<Phase>('idle')
  const pressedAt = useRef(0)
  const [active, setActive] = useState(false)
  const callbacks = useRef({ onPress, onRelease, onCancel })
  callbacks.current = { onPress, onRelease, onCancel }
  const wasRecording = useRef(recording)

  const setPhase = (next: Phase) => {
    phase.current = next
    setActive(next !== 'idle')
  }

  const start = (next: Phase) => {
    if (phase.current !== 'idle' || disabled) return
    pressedAt.current = performance.now()
    setPhase(next)
    // If the microphone could not start (permission denied, offline), return to idle so the next
    // tap starts again instead of "sending" nothing.
    Promise.resolve(callbacks.current.onPress())
      .then((ok) => {
        if (ok === false && phase.current !== 'idle') setPhase('idle')
      })
      .catch(() => {
        if (phase.current !== 'idle') setPhase('idle')
      })
  }
  const send = () => {
    if (phase.current === 'idle') return
    setPhase('idle')
    void callbacks.current.onRelease()
  }
  const cancel = () => {
    if (phase.current === 'idle') return
    setPhase('idle')
    void callbacks.current.onCancel()
  }

  // Recording can end on its own (30s capture limit, session error): resync so the next tap starts.
  useEffect(() => {
    if (wasRecording.current && !recording && phase.current !== 'idle') {
      phase.current = 'idle'
      setActive(false)
    }
    wasRecording.current = recording
  }, [recording])

  useEffect(() => {
    const hidden = () => {
      if (document.hidden) cancel()
    }
    // Capture phase: the first Escape only cancels the recording; panels close on a second Escape.
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || phase.current === 'idle') return
      event.stopPropagation()
      event.preventDefault()
      cancel()
    }
    // Only an in-progress mouse *hold* is abandoned on window blur; toggled recording survives
    // the iPad/Safari permission prompt, which blurs the window.
    const blur = () => {
      if (phase.current === 'holding') cancel()
    }
    document.addEventListener('visibilitychange', hidden)
    window.addEventListener('keydown', escape, true)
    window.addEventListener('blur', blur)
    return () => {
      document.removeEventListener('visibilitychange', hidden)
      window.removeEventListener('keydown', escape, true)
      window.removeEventListener('blur', blur)
      if (phase.current !== 'idle') {
        phase.current = 'idle'
        void callbacks.current.onCancel()
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const on = active || recording
  return (
    <button
      type="button"
      className={`${className} ${recording ? 'is-recording' : ''} ${active && !recording ? 'is-arming' : ''}`}
      aria-label={on ? 'Stop and send' : label}
      aria-pressed={on}
      disabled={disabled && !on}
      title={title || (on ? 'Tap again to stop and send · Esc cancels' : 'Tap to talk · tap again to send')}
      style={{ touchAction: 'manipulation', userSelect: 'none', WebkitUserSelect: 'none', minWidth: 44, minHeight: 44 }}
      onPointerDown={(e) => {
        if (e.button !== 0 || !e.isPrimary) return
        if (e.pointerType === 'mouse') {
          e.preventDefault()
          // Mouse: pressing while recording sends; otherwise start (may become a hold).
          if (phase.current === 'toggled') send()
          else start('holding')
        }
        // Touch / Pencil act on pointerup (the activation-granting event on iPadOS).
      }}
      onPointerUp={(e) => {
        if (e.button !== 0 || !e.isPrimary) return
        if (e.pointerType === 'mouse') {
          if (phase.current !== 'holding') return
          if (performance.now() - pressedAt.current >= HOLD_THRESHOLD_MS) send()
          else setPhase('toggled') // quick click: keep recording until the next click
          return
        }
        e.preventDefault()
        if (phase.current === 'idle') start('toggled')
        else send()
      }}
      onKeyDown={(e) => {
        if ((e.code !== 'Space' && e.code !== 'Enter') || e.repeat) return
        e.preventDefault()
        if (phase.current === 'toggled') send()
        else start('holding')
      }}
      onKeyUp={(e) => {
        if (e.code !== 'Space' && e.code !== 'Enter') return
        e.preventDefault()
        if (phase.current !== 'holding') return
        if (performance.now() - pressedAt.current >= HOLD_THRESHOLD_MS) send()
        else setPhase('toggled')
      }}
      onClick={(e) => e.preventDefault()}
      onContextMenu={(e) => e.preventDefault()}
    >
      {children}
    </button>
  )
}
