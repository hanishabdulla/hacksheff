import { useEffect, useState } from 'react'
import { Pause, Play, Terminal, X } from 'lucide-react'
import './copilot-ui.css'

export interface CommandCaptionProps {
  commandCaption: string | null
  bargeInPrompt: boolean
  darkSurface?: boolean
  onCarryOn?: () => void
  onDismissBargeIn?: () => void
}

export function CommandCaption({
  commandCaption,
  bargeInPrompt,
  darkSurface = false,
  onCarryOn,
  onDismissBargeIn,
}: CommandCaptionProps) {
  const [visible, setVisible] = useState(true)
  useEffect(() => {
    setVisible(true)
    const timer = setTimeout(() => setVisible(false), 4000)
    return () => clearTimeout(timer)
  }, [commandCaption])
  const caption = visible ? commandCaption?.trim() ?? '' : ''
  if (!caption && !bargeInPrompt) return null

  const darkClass = darkSurface ? 'is-dark' : ''

  return (
    <div className={`cp-caption-stack ${darkClass}`.trim()} aria-live="polite">
      {caption && (
        <div className={`cp-command-caption ${darkClass}`.trim()} role="status">
          <span className="markr-orb" aria-hidden="true" /><span className="markr-command-name">markr</span>
          <span className="cp-command-caption-text">{caption}</span>
        </div>
      )}
      {bargeInPrompt && (
        <div className={`cp-bargein-pill ${darkClass}`.trim()} role="status">
          <Pause size={12} aria-hidden="true" />
          <span>Paused — Shall I carry on?</span>
          <div className="cp-bargein-actions">
            <button
              type="button"
              className="cp-chip cp-chip-primary"
              onClick={onCarryOn}
            >
              <Play size={11} aria-hidden="true" />
              <span>Carry on</span>
            </button>
            <button
              type="button"
              className="cp-chip"
              onClick={onDismissBargeIn}
            >
              <X size={11} aria-hidden="true" />
              <span>Dismiss</span>
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
