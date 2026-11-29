import { useCallback, useEffect, useRef, useState, type ChangeEvent } from 'react'
import { createPortal } from 'react-dom'
import jsQR from 'jsqr'
import { Camera, ImageUp, RefreshCw, SwitchCamera, X } from 'lucide-react'
import { normalizeRoomCode } from './protocol'
import { decodeSignal } from './p2pWebRtc'

/* ------------------------------------------------------------------------------------------------
 * Fully offline QR scanning: native BarcodeDetector when the browser has it, otherwise the bundled
 * jsQR decoder. No network requests, so it works on a plane, a hotspot, or an air-gapped LAN.
 * ---------------------------------------------------------------------------------------------- */

export type ScannedCode =
  | { kind: 'room'; code: string }
  | { kind: 'p2p-offer'; code: string }
  | { kind: 'p2p-answer'; code: string }

/** Works out what a scanned markr QR code is: a room invite link/code, or a P2P invite/reply. */
export async function classifyScannedText(raw: string): Promise<ScannedCode | null> {
  const text = String(raw || '').trim()
  if (!text) return null

  if (text.includes('MARKR-P2P-')) {
    try {
      const sdp = await decodeSignal(text)
      return { kind: sdp.type === 'offer' ? 'p2p-offer' : 'p2p-answer', code: text.replace(/\s+/g, '') }
    } catch {
      return null
    }
  }

  // Room invite link: https://host/?room=ABC-123 (any origin — LAN IPs included).
  try {
    const url = new URL(text)
    const room = normalizeRoomCode(url.searchParams.get('room') || '')
    if (room.length >= 4) return { kind: 'room', code: room }
    return null
  } catch {
    /* Not a URL — maybe a bare room code. */
  }
  const bare = normalizeRoomCode(text)
  // Bare codes look like "ABC-123"; anything else (random text, other apps' QR codes) is rejected.
  if (bare === text.toUpperCase() && /^[A-Z0-9]{2,11}-[A-Z0-9]{2,11}$/.test(bare)) {
    return { kind: 'room', code: bare }
  }
  return null
}

interface NativeBarcodeDetector {
  detect(source: CanvasImageSource): Promise<Array<{ rawValue: string }>>
}
type BarcodeDetectorCtor = {
  new (options: { formats: string[] }): NativeBarcodeDetector
  getSupportedFormats?: () => Promise<string[]>
}

let nativeDetectorPromise: Promise<NativeBarcodeDetector | null> | null = null
function getNativeDetector(): Promise<NativeBarcodeDetector | null> {
  if (!nativeDetectorPromise) {
    nativeDetectorPromise = (async () => {
      const Ctor = (globalThis as { BarcodeDetector?: BarcodeDetectorCtor }).BarcodeDetector
      if (!Ctor) return null
      try {
        const formats = (await Ctor.getSupportedFormats?.()) ?? ['qr_code']
        if (!formats.includes('qr_code')) return null
        return new Ctor({ formats: ['qr_code'] })
      } catch {
        return null
      }
    })()
  }
  return nativeDetectorPromise
}

/** Decodes a QR code from a video frame or image, trying the native detector first. */
async function decodeFrame(
  source: HTMLVideoElement | HTMLImageElement,
  canvas: HTMLCanvasElement,
  maxSide: number,
  inversion: 'dontInvert' | 'attemptBoth' = 'attemptBoth'
): Promise<string | null> {
  const native = await getNativeDetector()
  if (native) {
    try {
      const hits = await native.detect(source)
      if (hits[0]?.rawValue) return hits[0].rawValue
      // Native detector found nothing; fall through to jsQR, which handles dense P2P codes well.
    } catch {
      /* fall back to jsQR */
    }
  }
  const sw = source instanceof HTMLVideoElement ? source.videoWidth : source.naturalWidth
  const sh = source instanceof HTMLVideoElement ? source.videoHeight : source.naturalHeight
  if (!sw || !sh) return null
  const scale = Math.min(1, maxSide / Math.max(sw, sh))
  const w = Math.max(1, Math.round(sw * scale))
  const h = Math.max(1, Math.round(sh * scale))
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) return null
  ctx.drawImage(source, 0, 0, w, h)
  const image = ctx.getImageData(0, 0, w, h)
  const hit = jsQR(image.data, w, h, { inversionAttempts: inversion })
  return hit?.data || null
}

function cameraLabel(device: MediaDeviceInfo, index: number): string {
  const label = device.label.trim()
  if (!label) return `Camera ${index + 1}`
  if (/back|rear|environment/i.test(label)) return label.replace(/\s*\(.*\)$/, '') || 'Back camera'
  return label.replace(/\s*\([0-9a-f]{4}:[0-9a-f]{4}\)$/i, '')
}

export type ScanResult = true | string | { progress: number; message: string }

export interface QrScannerProps {
  title?: string
  hint?: string
  /**
   * Called with every decoded QR payload. Resolve `true` to close the scanner, a string to show
   * as an inline message while scanning continues (e.g. "That's not a markr code"), or a progress
   * object for multi-frame codes (QR beam) to keep collecting frames with a progress bar.
   */
  onResult: (text: string) => Promise<ScanResult>
  onClose: () => void
}

type ScanStatus = 'starting' | 'scanning' | 'checking' | 'no-camera' | 'denied' | 'insecure'

export function QrScanner({ title = 'Scan QR code', hint, onResult, onClose }: QrScannerProps) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const busyRef = useRef(false)
  const lastRejectedRef = useRef<{ text: string; at: number } | null>(null)
  const onResultRef = useRef(onResult)
  onResultRef.current = onResult

  const [status, setStatus] = useState<ScanStatus>('starting')
  const [message, setMessage] = useState('')
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([])
  // `requestedId` drives (re)starting the stream; `activeId` only reflects what is running.
  const [requestedId, setRequestedId] = useState<string>('')
  const [activeId, setActiveId] = useState<string>('')
  const [restartKey, setRestartKey] = useState(0)
  const [progress, setProgress] = useState<number | null>(null)

  if (!canvasRef.current && typeof document !== 'undefined') {
    canvasRef.current = document.createElement('canvas')
  }

  const stopStream = useCallback(() => {
    streamRef.current?.getTracks().forEach((track) => track.stop())
    streamRef.current = null
    if (videoRef.current) videoRef.current.srcObject = null
  }, [])

  /** Hands a decoded payload to the caller; keeps scanning if it is rejected. */
  const submit = useCallback(
    async (text: string): Promise<boolean> => {
      const last = lastRejectedRef.current
      if (last && last.text === text && Date.now() - last.at < 2500) return false
      busyRef.current = true
      // Only show "Reading code…" if handling is slow; beam frames are handled in ~1ms.
      const slowTimer = setTimeout(() => setStatus((s) => (s === 'scanning' ? 'checking' : s)), 250)
      try {
        const result = await onResultRef.current(text)
        if (typeof result === 'object') {
          setProgress(result.progress)
          setMessage(result.message)
          return false
        }
        if (result === true) {
          try {
            navigator.vibrate?.(40)
          } catch {
            /* optional */
          }
          stopStream()
          onClose()
          return true
        }
        lastRejectedRef.current = { text, at: Date.now() }
        setMessage(result)
        return false
      } catch (err) {
        lastRejectedRef.current = { text, at: Date.now() }
        setMessage(err instanceof Error && err.message ? err.message : 'That code could not be used.')
        return false
      } finally {
        clearTimeout(slowTimer)
        busyRef.current = false
        setStatus((s) => (s === 'checking' ? (streamRef.current ? 'scanning' : 'no-camera') : s))
      }
    },
    [onClose, stopStream]
  )

  // Start (or restart on camera switch) the live camera stream.
  useEffect(() => {
    let cancelled = false
    const start = async () => {
      if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
        setStatus(window.isSecureContext ? 'no-camera' : 'insecure')
        return
      }
      setStatus('starting')
      stopStream()
      const video: MediaTrackConstraints = requestedId
        ? { deviceId: { exact: requestedId }, width: { ideal: 1920 }, height: { ideal: 1080 } }
        : { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ video, audio: false })
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop())
          return
        }
        streamRef.current = stream
        const el = videoRef.current
        if (el) {
          el.srcObject = stream
          await el.play().catch(() => {})
        }
        setStatus('scanning')
        // Labels are only available after permission is granted.
        try {
          const all = await navigator.mediaDevices.enumerateDevices()
          if (!cancelled) setDevices(all.filter((d) => d.kind === 'videoinput'))
          const runningId = stream.getVideoTracks()[0]?.getSettings().deviceId
          if (!cancelled && runningId) setActiveId(runningId)
        } catch {
          /* enumerate optional */
        }
      } catch (err) {
        if (cancelled) return
        const name = (err as DOMException)?.name
        setStatus(name === 'NotAllowedError' || name === 'SecurityError' ? 'denied' : 'no-camera')
      }
    }
    void start()
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestedId, restartKey])

  useEffect(() => () => stopStream(), [stopStream])

  // Decode loop: ~8 fps is plenty and keeps phones cool.
  useEffect(() => {
    if (status !== 'scanning') return
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | null = null
    const tick = async () => {
      if (stopped) return
      const video = videoRef.current
      const canvas = canvasRef.current
      if (video && canvas && !busyRef.current && video.readyState >= 2) {
        try {
          // markr codes are always dark-on-light, so skip the costly inverted pass on live frames.
          const text = await decodeFrame(video, canvas, 1024, 'dontInvert')
          if (text && !stopped && (await submit(text))) return
        } catch {
          /* keep scanning */
        }
      }
      if (!stopped) timer = setTimeout(tick, 60)
    }
    timer = setTimeout(tick, 100)
    return () => {
      stopped = true
      if (timer) clearTimeout(timer)
    }
  }, [status, submit])

  // Escape closes the scanner (and not the surrounding popover).
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.stopImmediatePropagation()
      event.preventDefault()
      stopStream()
      onClose()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose, stopStream])

  // Photo fallback: works on plain-HTTP LAN addresses where live camera access is blocked.
  const onPhoto = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file || !canvasRef.current) return
    setMessage('')
    const url = URL.createObjectURL(file)
    try {
      const img = new Image()
      img.src = url
      await img.decode()
      let text: string | null = null
      for (const side of [2000, 1200, 800]) {
        text = await decodeFrame(img, canvasRef.current, side)
        if (text) break
      }
      if (!text) {
        setMessage('No QR code found in that photo. Fill the frame with the code and try again.')
        return
      }
      lastRejectedRef.current = null
      await submit(text)
    } catch {
      setMessage('Could not read that photo.')
    } finally {
      URL.revokeObjectURL(url)
    }
  }

  const switchCamera = () => {
    if (devices.length < 2) return
    const index = devices.findIndex((d) => d.deviceId === activeId)
    setRequestedId(devices[(index + 1) % devices.length].deviceId)
  }

  const liveCamera = status === 'scanning' || status === 'starting' || status === 'checking'
  const blockedText =
    status === 'insecure'
      ? 'Live camera needs a secure (https) page. Take a photo of the QR code instead — it works fully offline.'
      : status === 'denied'
        ? 'Camera permission was blocked. Allow camera access in your browser settings, or take a photo instead.'
        : status === 'no-camera'
          ? 'No camera is available. Take or choose a photo of the QR code instead.'
          : ''

  return createPortal(
    <div
      className="markr-qr-scanner"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <div className="markr-qr-panel">
        <header className="markr-qr-header">
          <strong>
            <Camera size={15} /> {title}
          </strong>
          <button
            type="button"
            className="markr-qr-icon-btn"
            aria-label="Close scanner"
            onClick={() => {
              stopStream()
              onClose()
            }}
          >
            <X size={17} />
          </button>
        </header>

        <div className={`markr-qr-viewport ${liveCamera ? '' : 'is-blocked'}`}>
          <video ref={videoRef} playsInline muted autoPlay aria-hidden="true" />
          {liveCamera ? (
            <div className="markr-qr-frame" aria-hidden="true">
              <span />
              <span />
              <span />
              <span />
              {status === 'scanning' && <i className="markr-qr-laser" />}
            </div>
          ) : (
            <p className="markr-qr-blocked">{blockedText}</p>
          )}
          {(status === 'starting' || status === 'checking') && (
            <p className="markr-qr-status">
              <RefreshCw size={13} className="markr-collab-spin" />
              {status === 'starting' ? 'Starting camera…' : 'Reading code…'}
            </p>
          )}
        </div>

        {progress !== null && (
          <div
            className="markr-qr-progress"
            role="progressbar"
            aria-label="QR beam received"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(progress * 100)}
          >
            <span style={{ width: `${Math.round(progress * 100)}%` }} />
          </div>
        )}
        <p className="markr-qr-hint" role="status" aria-live="polite">
          {message || hint || 'Point the camera at a markr QR code. It scans automatically.'}
        </p>

        <div className="markr-qr-controls">
          {devices.length > 1 && (
            <>
              <label className="markr-qr-select">
                <select
                  aria-label="Camera"
                  value={activeId}
                  onChange={(event) => setRequestedId(event.target.value)}
                >
                  {devices.map((device, index) => (
                    <option key={device.deviceId || index} value={device.deviceId}>
                      {cameraLabel(device, index)}
                    </option>
                  ))}
                </select>
              </label>
              <button type="button" className="markr-qr-btn" onClick={switchCamera} aria-label="Switch camera">
                <SwitchCamera size={15} />
              </button>
            </>
          )}
          {(status === 'denied' || status === 'no-camera') && window.isSecureContext && (
            <button type="button" className="markr-qr-btn" onClick={() => setRestartKey((k) => k + 1)}>
              <RefreshCw size={14} /> Retry camera
            </button>
          )}
          <input ref={fileRef} type="file" accept="image/*" capture="environment" hidden onChange={onPhoto} />
          <button
            type="button"
            className={`markr-qr-btn ${liveCamera ? '' : 'is-primary'}`}
            onClick={() => fileRef.current?.click()}
          >
            <ImageUp size={15} /> {liveCamera ? 'Use a photo' : 'Take photo of QR'}
          </button>
        </div>
      </div>
    </div>,
    document.body
  )
}

export default QrScanner
