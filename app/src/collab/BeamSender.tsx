import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import QRCode from 'qrcode'
import { Gauge, RefreshCw, X } from 'lucide-react'
import type { EncodedBeam } from './qrBeam'

const SPEEDS = [
  { label: 'Slow', ms: 450 },
  { label: 'Normal', ms: 260 },
  { label: 'Fast', ms: 160 },
] as const

interface WakeLockSentinelLike {
  release(): Promise<void>
}

/** Full-screen looping QR animation that another device's camera reads with "Receive by camera". */
export function BeamSender({ beam, onClose }: { beam: EncodedBeam; onClose: () => void }) {
  const [images, setImages] = useState<string[] | null>(null)
  const [index, setIndex] = useState(0)
  const [loops, setLoops] = useState(0)
  const [speed, setSpeed] = useState(1)
  const [error, setError] = useState('')

  // Pre-render every frame once so the animation never stutters.
  useEffect(() => {
    let cancelled = false
    Promise.all(
      beam.frames.map((frame) =>
        QRCode.toDataURL(frame, {
          errorCorrectionLevel: 'L',
          margin: 2,
          width: 720,
          color: { dark: '#000000', light: '#ffffff' },
        })
      )
    )
      .then((urls) => {
        if (!cancelled) setImages(urls)
      })
      .catch(() => {
        if (!cancelled) setError('Could not draw the QR frames on this device.')
      })
    return () => {
      cancelled = true
    }
  }, [beam])

  useEffect(() => {
    if (!images || images.length < 2) return
    const timer = setInterval(() => {
      setIndex((i) => {
        const next = (i + 1) % images.length
        if (next === 0) setLoops((l) => l + 1)
        return next
      })
    }, SPEEDS[speed].ms)
    return () => clearInterval(timer)
  }, [images, speed])

  // Keep the screen on while beaming; close on Escape.
  useEffect(() => {
    let lock: WakeLockSentinelLike | null = null
    const nav = navigator as Navigator & { wakeLock?: { request(type: 'screen'): Promise<WakeLockSentinelLike> } }
    nav.wakeLock
      ?.request('screen')
      .then((l) => (lock = l))
      .catch(() => {})
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.stopImmediatePropagation()
      onClose()
    }
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      void lock?.release().catch(() => {})
    }
  }, [onClose])

  const total = beam.frames.length
  const kb = Math.max(1, Math.round(beam.bytes / 1024))
  const seconds = Math.max(1, Math.round((total * SPEEDS[speed].ms) / 1000))

  return createPortal(
    <div
      className="markr-beam"
      role="dialog"
      aria-modal="true"
      aria-label="Beaming notebook by QR"
      onPointerDown={(event) => event.stopPropagation()}
    >
      <header className="markr-beam-header">
        <div>
          <strong>Beaming this notebook</strong>
          <small>
            {total} frame{total === 1 ? '' : 's'} · {kb} KB · one loop ≈ {seconds}s · no network used
          </small>
        </div>
        <button type="button" className="markr-qr-icon-btn" aria-label="Stop beaming" onClick={onClose}>
          <X size={18} />
        </button>
      </header>

      <div className="markr-beam-stage">
        {error ? (
          <p className="markr-collab-error">{error}</p>
        ) : images ? (
          <img src={images[index]} alt={`QR frame ${index + 1} of ${total}`} draggable={false} />
        ) : (
          <p className="markr-beam-wait">
            <RefreshCw size={16} className="markr-collab-spin" /> Preparing QR frames…
          </p>
        )}
      </div>

      <div className="markr-beam-footer">
        <div className="markr-beam-meter" aria-hidden="true">
          <span style={{ width: `${((index + 1) / total) * 100}%` }} />
        </div>
        <p>
          On the other device open <b>Collaborate → No Network → Receive by camera</b> and point it at this screen.
          Frames repeat until it's done{loops ? ` (loop ${loops + 1})` : ''}.
        </p>
        {total > 1 && (
          <div className="markr-beam-speed" role="radiogroup" aria-label="Beam speed">
            <Gauge size={14} aria-hidden="true" />
            {SPEEDS.map((option, i) => (
              <button
                key={option.label}
                type="button"
                role="radio"
                aria-checked={speed === i}
                className={speed === i ? 'is-active' : ''}
                onClick={() => setSpeed(i)}
              >
                {option.label}
              </button>
            ))}
          </div>
        )}
        {beam.skippedAssets > 0 && (
          <small className="markr-beam-note">
            {beam.skippedAssets} large image{beam.skippedAssets === 1 ? ' was' : 's were'} left out — send those with
            AirDrop / Quick Share.
          </small>
        )}
      </div>
    </div>,
    document.body
  )
}

export default BeamSender
