import { useState, type FormEvent } from 'react'
import { plainCaptionText } from './captionText'
import { Eye, Mic, MicOff, PhoneOff, Send, Sparkles } from 'lucide-react'
import type { Live3DStatus } from './live3dSession'
import './live3d-voice.css'

export interface Live3DVoiceBarProps {
  status: Live3DStatus
  detail: string
  muted: boolean
  micLevel: number
  aiLevel: number
  caption: { speaker: 'user' | 'ai'; text: string } | null
  actionChip: string
  darkSurface?: boolean
  bottomOffset?: number
  onRetry?: () => void
  onToggleMute: () => void
  onStop: () => void
  onSendText: (text: string) => void
}

const BAR_WEIGHTS = [0.55, 0.9, 1.0, 0.85, 0.5]

export function Live3DVoiceBar({
  status,
  detail,
  muted,
  micLevel,
  aiLevel,
  caption,
  actionChip,
  darkSurface = false,
  bottomOffset,
  onRetry,
  onToggleMute,
  onStop,
  onSendText,
}: Live3DVoiceBarProps) {
  const [textOpen, setTextOpen] = useState(false)
  const [draft, setDraft] = useState('')

  if (status === 'idle') return null

  const activeLevel = status === 'speaking' ? aiLevel : status === 'listening' ? micLevel : 0
  const isError = status === 'error'
  const isConnecting = status === 'connecting'

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault()
    if (!draft.trim()) return
    onSendText(draft)
    setDraft('')
  }

  return (
    <div
      className={`live3d-bar ${darkSurface ? 'is-dark' : ''} status-${status}`}
      style={bottomOffset !== undefined ? { bottom: `${bottomOffset}px` } : undefined}
      role="region"
      aria-label="Live 3D voice tutor"
    >
      <div className="live3d-bar-main">
        <div
          className={`live3d-wave ${status === 'speaking' ? 'is-ai' : ''}`}
          aria-hidden="true"
        >
          {BAR_WEIGHTS.map((weight, i) => {
            const h = isConnecting
              ? 6 + ((i % 2) * 5)
              : Math.max(4, Math.min(20, 4 + activeLevel * 18 * weight))
            return <span key={i} style={{ height: `${h.toFixed(1)}px` }} />
          })}
        </div>

        <div className="live3d-copy">
          <div className="live3d-status-row">
            <span className="live3d-badge">
              <Eye size={11} />
              <span>Live 3D</span>
            </span>
            <span className="live3d-detail">
              {detail ||
                (status === 'speaking'
                  ? 'markr speaking · interrupt anytime'
                  : status === 'muted'
                    ? 'Mic muted · sees 3D view'
                    : status === 'connecting'
                      ? 'Connecting live voice…'
                      : 'Listening · sees your 3D view')}
            </span>
            {actionChip && (
              <span className="live3d-action-chip">
                <Sparkles size={11} />
                {actionChip}
              </span>
            )}
          </div>

          {caption?.text && (
            <p className={`live3d-caption speaker-${caption.speaker}`} aria-live="polite">
              {caption.speaker === 'user' ? `You: ${caption.text}` : plainCaptionText(caption.text)}
            </p>
          )}
        </div>

        <div className="live3d-controls">
          {isError && onRetry && <button type="button" className="markr-primary" onClick={onRetry}>Try again</button>}
          {!isError && !isConnecting && (
            <>
              <button
                type="button"
                className={`live3d-ctl ${muted ? 'is-muted' : ''}`}
                onClick={onToggleMute}
                aria-label={muted ? 'Unmute microphone' : 'Mute microphone'}
                title={muted ? 'Unmute mic' : 'Mute mic'}
              >
                {muted ? <MicOff size={14} /> : <Mic size={14} />}
              </button>
              <button
                type="button"
                className={`live3d-ctl ${textOpen ? 'is-active' : ''}`}
                onClick={() => setTextOpen((v) => !v)}
                aria-label="Type to live tutor"
                title="Type a message"
              >
                <Send size={13} />
              </button>
            </>
          )}
          <button
            type="button"
            className="live3d-ctl is-end"
            onClick={onStop}
            aria-label="End live voice session"
            title="End live voice"
          >
            <PhoneOff size={14} />
          </button>
        </div>
      </div>

      {textOpen && !isError && !isConnecting && (
        <form className="live3d-text-form" onSubmit={handleSubmit}>
          <input
            type="text"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="Ask markr about what you're looking at…"
            aria-label="Send message to live 3D tutor"
          />
          <button type="submit" disabled={!draft.trim()} aria-label="Send">
            <Send size={13} />
          </button>
        </form>
      )}
    </div>
  )
}
