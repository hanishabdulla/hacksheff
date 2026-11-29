import { useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from 'react'
import QRCode from 'qrcode'
import {
  Check,
  CloudCog,
  Copy,
  FileUp,
  Link2,
  QrCode,
  Share2,
  LogOut,
  Radio,
  RefreshCw,
  Router,
  ScanQrCode,
  Unplug,
  Users,
  WifiOff,
  X,
} from 'lucide-react'
import { normalizeRoomCode, type CollabMode, type CollabPeer } from './protocol'
import type { P2PState } from './p2pWebRtc'
import { QrScanner, classifyScannedText, type ScanResult, type ScannedCode } from './QrScanner'
import { BeamAssembler, decodeBeamPayload, isBeamFrame, type EncodedBeam } from './qrBeam'
import { BeamSender } from './BeamSender'
import type { DocumentSnapshot } from './protocol'
import './collab.css'

export interface CollabPopoverProps {
  roomCode: string | null
  mode: CollabMode
  peers: CollabPeer[]
  selfPeer: { peerId: string; name: string; color: string }
  offGrid: boolean
  onStartRoom: (roomCode?: string) => Promise<void>
  onJoinRoom: (roomCode: string) => Promise<void>
  onLeaveRoom: () => void
  // P2P Off-Grid callbacks:
  p2pState: P2PState
  p2pError: string
  p2pLocalCode: string
  onCreateP2POffer: () => Promise<void>
  onAcceptP2PAnswer: (answerCode: string) => Promise<void>
  onAcceptP2POffer: (offerCode: string) => Promise<void>
  onDisconnectP2P: () => void
  // Optional non-destructive .markr.json merge for air-gapped Airplane Mode:
  onMergeNotebookFile: (file: File) => Promise<void>
  // No network at all: camera QR beam + OS share sheet (AirDrop / Quick Share).
  onCreateBeam: () => Promise<EncodedBeam>
  onMergeBeamSnapshot: (snapshot: DocumentSnapshot) => number
  onShareNotebook: () => Promise<'shared' | 'downloaded' | 'cancelled'>
  onClose: () => void
}

type Tab = 'room' | 'p2p' | 'beam'
type P2PRole = 'host' | 'join'

/** A QR code scanned in-app, tagged with a unique id so each scan triggers exactly one action. */
interface ScanEvent {
  id: number
  item: ScannedCode
}

interface ScanProps {
  scanned: ScanEvent | null
  onOpenScanner: (purpose: ScanPurpose) => void
}

type ScanPurpose = 'room' | 'p2p-invite' | 'p2p-reply' | 'beam'

const SCAN_COPY: Record<ScanPurpose, { title: string; hint: string }> = {
  room: {
    title: 'Scan to join',
    hint: 'Point at the QR code on the other device. Room and Off-Grid invites both work.',
  },
  'p2p-invite': {
    title: "Scan host's invite",
    hint: "Point at the host's invite QR. Your reply code appears right after.",
  },
  'p2p-reply': {
    title: 'Scan reply code',
    hint: "Point at the reply QR on the guest's screen to connect.",
  },
  beam: {
    title: 'Receive by camera',
    hint: 'Point at the other screen while it beams. Frames repeat, so just hold steady until it fills up.',
  },
}

const QR_MAX_LENGTH = 2000

const MODE_STATUS: Record<CollabMode, { label: string; tone: 'live' | 'lan' | 'queued' | 'idle' }> = {
  cloud: { label: 'Tiger Data Cloud DB', tone: 'live' },
  lan: { label: 'Local LAN · No Internet', tone: 'lan' },
  p2p: { label: 'Direct P2P · Live', tone: 'live' },
  'offline-queued': { label: 'Offline · Changes queued', tone: 'queued' },
  idle: { label: 'Not connected', tone: 'idle' },
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    /* Fall back to execCommand below (e.g. insecure LAN origin). */
  }
  try {
    const area = document.createElement('textarea')
    area.value = text
    area.setAttribute('readonly', '')
    area.style.position = 'fixed'
    area.style.opacity = '0'
    document.body.appendChild(area)
    area.select()
    const ok = document.execCommand('copy')
    area.remove()
    return ok
  } catch {
    return false
  }
}

function useQrCode(value: string | null | undefined): string | null {
  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => {
    let cancelled = false
    if (!value || value.length > QR_MAX_LENGTH) {
      setUrl(null)
      return
    }
    QRCode.toDataURL(value, {
      errorCorrectionLevel: value.length > 600 ? 'L' : 'M',
      margin: 1,
      width: 480,
      color: { dark: '#30343b', light: '#ffffff' },
    })
      .then((dataUrl) => {
        if (!cancelled) setUrl(dataUrl)
      })
      .catch(() => {
        if (!cancelled) setUrl(null)
      })
    return () => {
      cancelled = true
    }
  }, [value])
  return url
}

function CopyButton({ text, label, icon = 'copy' }: { text: string; label: string; icon?: 'copy' | 'link' }) {
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 1600)
    return () => clearTimeout(timer)
  }, [copied])
  return (
    <button
      type="button"
      className="markr-collab-btn markr-collab-btn-ghost"
      onClick={async () => setCopied(await copyText(text))}
      disabled={!text}
    >
      {copied ? <Check size={14} /> : icon === 'link' ? <Link2 size={14} /> : <Copy size={14} />}
      {copied ? 'Copied' : label}
    </button>
  )
}

function QrBlock({ value, caption }: { value: string; caption: string }) {
  const url = useQrCode(value)
  if (value.length > QR_MAX_LENGTH) {
    return <p className="markr-collab-note">This code is too long for a QR code. Copy and send it instead.</p>
  }
  return (
    <figure className="markr-collab-qr">
      {url ? <img src={url} alt={caption} width={168} height={168} /> : <div className="markr-collab-qr-placeholder" />}
      <figcaption>{caption}</figcaption>
    </figure>
  )
}

function PeerList({ peers, selfPeer }: { peers: CollabPeer[]; selfPeer: CollabPopoverProps['selfPeer'] }) {
  const others = peers.filter((peer) => peer.peerId !== selfPeer.peerId)
  return (
    <ul className="markr-collab-peers" aria-label="People in this notebook">
      <li>
        <span className="markr-collab-dot" style={{ background: selfPeer.color }} />
        <span className="markr-collab-peer-name">{selfPeer.name}</span>
        <small>(You)</small>
      </li>
      {others.map((peer) => (
        <li key={peer.peerId}>
          <span className="markr-collab-dot" style={{ background: peer.color }} />
          <span className="markr-collab-peer-name">{peer.name || 'Guest'}</span>
        </li>
      ))}
      {!others.length && <li className="markr-collab-peers-empty">Waiting for others to join…</li>}
    </ul>
  )
}

export function CollabPopover(props: CollabPopoverProps) {
  const { roomCode, mode, selfPeer, offGrid, p2pState, onClose } = props
  const p2pActive =
    p2pState === 'waiting-answer' ||
    p2pState === 'connecting' ||
    p2pState === 'waiting-host' ||
    p2pState === 'connected'
  const [tab, setTab] = useState<Tab>(() => (p2pActive ? 'p2p' : offGrid && !roomCode ? 'beam' : 'room'))
  const rootRef = useRef<HTMLDivElement>(null)
  const [scanPurpose, setScanPurpose] = useState<ScanPurpose | null>(null)
  const [scanned, setScanned] = useState<ScanEvent | null>(null)
  const scanIdRef = useRef(0)
  const scannerOpenRef = useRef(false)
  scannerOpenRef.current = scanPurpose !== null

  /** Routes any scanned markr QR to the right flow, whichever button opened the scanner. */
  const beamRef = useRef<BeamAssembler | null>(null)
  const handleScan = async (text: string): Promise<ScanResult> => {
    if (isBeamFrame(text)) {
      beamRef.current ??= new BeamAssembler()
      const step = beamRef.current.push(text)
      if (!step) return { progress: 0, message: 'Hold steady on the beaming screen…' }
      if (step.status === 'progress') {
        return {
          progress: step.received / step.total,
          message: `Receiving by camera… ${step.received} of ${step.total} frames`,
        }
      }
      try {
        const snapshot = await decodeBeamPayload(step.payload)
        props.onMergeBeamSnapshot(snapshot)
        beamRef.current.reset()
        setTab('beam')
        return true
      } catch (err) {
        beamRef.current.reset()
        return { progress: 0, message: errorMessage(err, 'Could not read that beam. Keep scanning.') }
      }
    }
    if (scanPurpose === 'beam') {
      return "That's not a markr beam. On the other device choose No Network → Beam this notebook."
    }
    const item = await classifyScannedText(text)
    if (!item) return "That QR code isn't a markr invite. Scan the code shown in another device's Collaborate panel."
    // Keep the flow you started: a host scanning for a reply must not silently turn into a guest.
    if (scanPurpose === 'p2p-reply' && item.kind !== 'p2p-answer') {
      return item.kind === 'p2p-offer'
        ? "That's an invite code. Scan the reply code shown on the other device."
        : "That's a room code. Scan the reply code shown on the other device."
    }
    if (scanPurpose === 'p2p-invite' && item.kind === 'p2p-answer') {
      return "That's a reply code. Scan the invite code shown on the host device."
    }
    if (item.kind === 'p2p-answer') {
      if (p2pState === 'connecting' || p2pState === 'connected') return true
      if (p2pState !== 'waiting-answer') {
        return 'That is a reply code. Scan it on the host device, after the host creates an invite.'
      }
    }
    setTab(item.kind === 'room' ? 'room' : 'p2p')
    setScanned({ id: ++scanIdRef.current, item })
    return true
  }

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (scannerOpenRef.current) return
        event.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])

  useEffect(() => {
    rootRef.current?.focus({ preventScroll: true })
  }, [])

  return (
    <div
      ref={rootRef}
      className="markr-collab-popover"
      role="dialog"
      aria-modal="false"
      aria-label="Collaborate"
      tabIndex={-1}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <header className="markr-collab-header">
        <strong>
          <Users size={14} /> Collaborate
        </strong>
        <button type="button" className="markr-collab-icon-btn" onClick={onClose} aria-label="Close collaborate">
          <X size={15} />
        </button>
      </header>

      <div className="markr-collab-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'room'}
          className={tab === 'room' ? 'is-active' : ''}
          onClick={() => setTab('room')}
        >
          <CloudCog size={14} /> Live Room
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'p2p'}
          className={tab === 'p2p' ? 'is-active' : ''}
          onClick={() => setTab('p2p')}
        >
          <Radio size={14} /> Local P2P
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'beam'}
          className={tab === 'beam' ? 'is-active' : ''}
          onClick={() => setTab('beam')}
        >
          <QrCode size={14} /> No Network
        </button>
      </div>

      <div className="markr-collab-body" role="tabpanel">
        {tab === 'room' ? (
          <RoomTab {...props} scanned={scanned} onOpenScanner={setScanPurpose} />
        ) : tab === 'p2p' ? (
          <P2PTab {...props} scanned={scanned} onOpenScanner={setScanPurpose} />
        ) : (
          <NoNetworkTab {...props} onOpenScanner={setScanPurpose} />
        )}
      </div>

      {scanPurpose && (
        <QrScanner
          title={SCAN_COPY[scanPurpose].title}
          hint={SCAN_COPY[scanPurpose].hint}
          onResult={handleScan}
          onClose={() => {
            beamRef.current?.reset()
            setScanPurpose(null)
          }}
        />
      )}

      <footer className="markr-collab-footer">
        <span className="markr-collab-dot" style={{ background: selfPeer.color }} />
        <span>
          You appear as <b>{selfPeer.name}</b>
        </span>
        {mode !== 'idle' && <StatusPill mode={mode} />}
      </footer>
    </div>
  )
}

function StatusPill({ mode }: { mode: CollabMode }) {
  const status = MODE_STATUS[mode]
  const Icon = mode === 'lan' ? Router : mode === 'offline-queued' ? WifiOff : mode === 'p2p' ? Radio : CloudCog
  return (
    <span className={`markr-collab-pill is-${status.tone}`}>
      <Icon size={12} /> {status.label}
    </span>
  )
}

/* ---------------------------------------------------------------------------------------------- */

function RoomTab({
  roomCode,
  mode,
  peers,
  selfPeer,
  offGrid,
  onStartRoom,
  onJoinRoom,
  onLeaveRoom,
  scanned,
  onOpenScanner,
}: CollabPopoverProps & ScanProps) {
  const [joinCode, setJoinCode] = useState('')
  const [busy, setBusy] = useState<'start' | 'join' | null>(null)
  const [error, setError] = useState('')
  const handledScanRef = useRef(0)

  // Join straight away when a room QR was scanned.
  useEffect(() => {
    if (!scanned || scanned.item.kind !== 'room' || handledScanRef.current === scanned.id) return
    handledScanRef.current = scanned.id
    const code = scanned.item.code
    if (code === roomCode) return
    setJoinCode(code)
    setBusy('join')
    setError('')
    onJoinRoom(code)
      .then(() => setJoinCode(''))
      .catch((err) => setError(errorMessage(err, 'Could not join that room.')))
      .finally(() => setBusy(null))
  }, [scanned, roomCode, onJoinRoom])
  const inviteLink = useMemo(
    () => (roomCode ? `${window.location.origin}/?room=${encodeURIComponent(roomCode)}` : ''),
    [roomCode]
  )

  const start = async () => {
    setBusy('start')
    setError('')
    try {
      await onStartRoom()
    } catch (err) {
      setError(errorMessage(err, 'Could not start a shared room.'))
    } finally {
      setBusy(null)
    }
  }

  const join = async (event: FormEvent) => {
    event.preventDefault()
    const code = normalizeRoomCode(joinCode)
    if (code.length < 4) {
      setError('Enter the room code shown on the other device, e.g. ABC-123.')
      return
    }
    setBusy('join')
    setError('')
    try {
      await onJoinRoom(code)
      setJoinCode('')
    } catch (err) {
      setError(errorMessage(err, 'Could not join that room.'))
    } finally {
      setBusy(null)
    }
  }

  if (roomCode) {
    return (
      <div className="markr-collab-section">
        <StatusPill mode={mode === 'idle' ? 'offline-queued' : mode} />
        <div className="markr-collab-room-code" aria-label="Room code">
          {roomCode}
        </div>
        <div className="markr-collab-row">
          <CopyButton text={roomCode} label="Copy code" />
          <CopyButton text={inviteLink} label="Copy invite link" icon="link" />
        </div>
        <QrBlock value={inviteLink} caption="Scan to join this notebook" />
        <h4 className="markr-collab-subhead">In this room</h4>
        <PeerList peers={peers} selfPeer={selfPeer} />
        <button type="button" className="markr-collab-btn markr-collab-btn-danger" onClick={onLeaveRoom}>
          <LogOut size={14} /> Leave room
        </button>
      </div>
    )
  }

  return (
    <div className="markr-collab-section">
      <p className="markr-collab-lede">
        Draw together in real time. Rooms sync through the cloud, or over your local network when there is no internet.
      </p>
      {offGrid && (
        <p className="markr-collab-note is-warn">
          <WifiOff size={13} /> Off-Grid is on. Live rooms need a server — try the Off-Grid P2P tab for a direct
          connection.
        </p>
      )}
      <button
        type="button"
        className="markr-collab-btn markr-collab-btn-primary markr-collab-btn-block"
        onClick={start}
        disabled={busy !== null}
      >
        {busy === 'start' ? <RefreshCw size={14} className="markr-collab-spin" /> : <Users size={14} />}
        Start shared room
      </button>
      <div className="markr-collab-divider">
        <span>or</span>
      </div>
      <form className="markr-collab-join" onSubmit={join}>
        <label htmlFor="markr-collab-join-code">Join with code</label>
        <div className="markr-collab-row">
          <input
            id="markr-collab-join-code"
            className="markr-collab-input is-mono"
            value={joinCode}
            onChange={(event) => setJoinCode(event.target.value.toUpperCase())}
            placeholder="ABC-123"
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            inputMode="text"
            maxLength={24}
          />
          <button type="submit" className="markr-collab-btn markr-collab-btn-secondary" disabled={busy !== null || !joinCode.trim()}>
            {busy === 'join' ? <RefreshCw size={14} className="markr-collab-spin" /> : null}
            Join
          </button>
        </div>
      </form>
      <button
        type="button"
        className="markr-collab-btn markr-collab-btn-ghost markr-collab-btn-block"
        onClick={() => onOpenScanner('room')}
        disabled={busy !== null}
      >
        <ScanQrCode size={15} /> Scan QR code with camera
      </button>
      {error && (
        <p className="markr-collab-error" role="alert">
          {error}
        </p>
      )}
    </div>
  )
}

/* ---------------------------------------------------------------------------------------------- */

function P2PTab({
  peers,
  selfPeer,
  p2pState,
  p2pError,
  p2pLocalCode,
  onCreateP2POffer,
  onAcceptP2PAnswer,
  onAcceptP2POffer,
  onDisconnectP2P,
  scanned,
  onOpenScanner,
}: CollabPopoverProps & ScanProps) {
  const [role, setRole] = useState<P2PRole>(p2pState === 'waiting-host' ? 'join' : 'host')
  const [answerInput, setAnswerInput] = useState('')
  const [offerInput, setOfferInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [localError, setLocalError] = useState('')
  const handledScanRef = useRef(0)

  // A scanned invite generates our reply immediately; a scanned reply connects immediately.
  useEffect(() => {
    if (!scanned || handledScanRef.current === scanned.id) return
    const { item } = scanned
    if (item.kind === 'room') return
    handledScanRef.current = scanned.id
    if (item.kind === 'p2p-offer') {
      setRole('join')
      setOfferInput(item.code)
      void run(() => onAcceptP2POffer(item.code), 'Could not read that invite code.')
    } else {
      setRole('host')
      setAnswerInput(item.code)
      void run(() => onAcceptP2PAnswer(item.code), 'Could not connect with that reply code.')
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scanned])

  useEffect(() => {
    if (p2pState === 'waiting-host') setRole('join')
    else if (p2pState === 'waiting-answer' || p2pState === 'connecting') setRole('host')
  }, [p2pState])

  useEffect(() => {
    if (p2pState === 'connected') {
      setAnswerInput('')
      setOfferInput('')
      setLocalError('')
    }
  }, [p2pState])

  const run = async (action: () => Promise<void>, fallback: string) => {
    setBusy(true)
    setLocalError('')
    try {
      await action()
    } catch (err) {
      setLocalError(errorMessage(err, fallback))
    } finally {
      setBusy(false)
    }
  }

  const error = localError || (p2pState === 'error' ? p2pError || 'The direct connection failed.' : '')
  const errorRef = useRef<HTMLParagraphElement>(null)
  // Errors render below the steps; bring them into view so a failed scan is never silent.
  useEffect(() => {
    if (error) errorRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [error])
  const hostCode = role === 'host' && p2pState === 'waiting-answer' ? p2pLocalCode : ''
  const hostConnecting = role === 'host' && p2pState === 'connecting'
  const guestCode = role === 'join' && p2pState === 'waiting-host' ? p2pLocalCode : ''

  return (
    <div className="markr-collab-section">
      <p className="markr-collab-badge">
        <Radio size={13} /> Live direct link · needs both devices on one network or hotspot (no internet)
      </p>

      {p2pState === 'connected' ? (
        <>
          <div className="markr-collab-connected">
            <span className="markr-collab-live-dot" />
            <div>
              <strong>Connected · P2P live</strong>
              <small>Edits sync directly between these devices.</small>
            </div>
          </div>
          <h4 className="markr-collab-subhead">Connected devices</h4>
          <PeerList peers={peers} selfPeer={selfPeer} />
          <button type="button" className="markr-collab-btn markr-collab-btn-danger" onClick={onDisconnectP2P}>
            <Unplug size={14} /> Disconnect
          </button>
        </>
      ) : (
        <>
          <div className="markr-collab-segment" role="radiogroup" aria-label="P2P role">
            <button
              type="button"
              role="radio"
              aria-checked={role === 'host'}
              className={role === 'host' ? 'is-active' : ''}
              onClick={() => setRole('host')}
              disabled={p2pState === 'waiting-host'}
            >
              Host
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={role === 'join'}
              className={role === 'join' ? 'is-active' : ''}
              onClick={() => setRole('join')}
              disabled={p2pState === 'waiting-answer' || p2pState === 'connecting'}
            >
              Join
            </button>
          </div>

          {hostConnecting ? (
            <div className="markr-collab-connected is-pending" role="status">
              <RefreshCw size={16} className="markr-collab-spin" />
              <div>
                <strong>Reply accepted · Connecting…</strong>
                <small>Linking directly to the other device. This usually takes a few seconds.</small>
              </div>
            </div>
          ) : role === 'host' ? (
            <div className="markr-collab-steps">
              <div className="markr-collab-step">
                <span className="markr-collab-step-num">1</span>
                <div>
                  <p>Create an invite and show it to the other device.</p>
                  {hostCode ? (
                    <>
                      <QrBlock value={hostCode} caption="Invite code" />
                      <div className="markr-collab-row">
                        <CopyButton text={hostCode} label="Copy code" />
                        <button
                          type="button"
                          className="markr-collab-btn markr-collab-btn-ghost"
                          disabled={busy}
                          onClick={() => run(onCreateP2POffer, 'Could not create a P2P invite.')}
                        >
                          <RefreshCw size={14} /> New invite
                        </button>
                      </div>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="markr-collab-btn markr-collab-btn-primary markr-collab-btn-block"
                      disabled={busy}
                      onClick={() => run(onCreateP2POffer, 'Could not create a P2P invite.')}
                    >
                      {busy ? <RefreshCw size={14} className="markr-collab-spin" /> : <Radio size={14} />}
                      Create P2P invite
                    </button>
                  )}
                </div>
              </div>
              <form
                className={`markr-collab-step ${hostCode ? '' : 'is-disabled'}`}
                onSubmit={(event) => {
                  event.preventDefault()
                  void run(() => onAcceptP2PAnswer(answerInput.trim()), 'Could not connect with that reply code.')
                }}
              >
                <span className="markr-collab-step-num">2</span>
                <div>
                  <label htmlFor="markr-p2p-answer">Scan or paste the reply code from the other device.</label>
                  <button
                    type="button"
                    className="markr-collab-btn markr-collab-btn-secondary markr-collab-btn-block"
                    disabled={!hostCode || busy}
                    onClick={() => onOpenScanner('p2p-reply')}
                  >
                    <ScanQrCode size={15} /> Scan reply QR
                  </button>
                  <textarea
                    id="markr-p2p-answer"
                    className="markr-collab-input markr-collab-code-input"
                    value={answerInput}
                    onChange={(event) => setAnswerInput(event.target.value)}
                    placeholder="MARKR-P2P-…"
                    rows={3}
                    spellCheck={false}
                    autoCapitalize="off"
                    autoCorrect="off"
                    disabled={!hostCode}
                  />
                  <button
                    type="submit"
                    className="markr-collab-btn markr-collab-btn-primary markr-collab-btn-block"
                    disabled={!hostCode || busy || !answerInput.trim()}
                  >
                    Connect
                  </button>
                </div>
              </form>
            </div>
          ) : (
            <div className="markr-collab-steps">
              <form
                className="markr-collab-step"
                onSubmit={(event) => {
                  event.preventDefault()
                  void run(() => onAcceptP2POffer(offerInput.trim()), 'Could not read that invite code.')
                }}
              >
                <span className="markr-collab-step-num">1</span>
                <div>
                  <label htmlFor="markr-p2p-offer">Scan or paste the host's invite code.</label>
                  <button
                    type="button"
                    className="markr-collab-btn markr-collab-btn-secondary markr-collab-btn-block"
                    disabled={busy}
                    onClick={() => onOpenScanner('p2p-invite')}
                  >
                    <ScanQrCode size={15} /> Scan invite QR
                  </button>
                  <textarea
                    id="markr-p2p-offer"
                    className="markr-collab-input markr-collab-code-input"
                    value={offerInput}
                    onChange={(event) => setOfferInput(event.target.value)}
                    placeholder="MARKR-P2P-…"
                    rows={3}
                    spellCheck={false}
                    autoCapitalize="off"
                    autoCorrect="off"
                  />
                  <button
                    type="submit"
                    className="markr-collab-btn markr-collab-btn-primary markr-collab-btn-block"
                    disabled={busy || !offerInput.trim()}
                  >
                    {busy ? <RefreshCw size={14} className="markr-collab-spin" /> : null}
                    Generate reply
                  </button>
                </div>
              </form>
              <div className={`markr-collab-step ${guestCode ? '' : 'is-disabled'}`}>
                <span className="markr-collab-step-num">2</span>
                <div>
                  <p>Show this reply to the host. You connect as soon as they accept it.</p>
                  {guestCode && (
                    <>
                      <QrBlock value={guestCode} caption="Reply code" />
                      <CopyButton text={guestCode} label="Copy reply" />
                      <p className="markr-collab-waiting">
                        <RefreshCw size={12} className="markr-collab-spin" /> Waiting for host…
                      </p>
                    </>
                  )}
                </div>
              </div>
            </div>
          )}

          {p2pState === 'closed' && !error && (
            <p className="markr-collab-note">The direct connection ended. Create a new invite to reconnect.</p>
          )}
          {(p2pState === 'waiting-answer' || p2pState === 'connecting' || p2pState === 'waiting-host') && (
            <button type="button" className="markr-collab-btn markr-collab-btn-ghost" onClick={onDisconnectP2P}>
              <X size={14} /> Cancel
            </button>
          )}
        </>
      )}

      {error && (
        <p ref={errorRef} className="markr-collab-error" role="alert">
          {error}
        </p>
      )}

      <p className="markr-collab-note">
        No shared network at all? Use the <b>No Network</b> tab to send by camera or AirDrop / Quick Share.
      </p>
    </div>
  )
}

/* ---------------------------------------------------------------------------------------------- */

function NoNetworkTab({
  onCreateBeam,
  onShareNotebook,
  onMergeNotebookFile,
  onOpenScanner,
}: CollabPopoverProps & Pick<ScanProps, 'onOpenScanner'>) {
  const [beam, setBeam] = useState<EncodedBeam | null>(null)
  const [busy, setBusy] = useState<'beam' | 'share' | null>(null)
  const [status, setStatus] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)

  const startBeam = async () => {
    setBusy('beam')
    setStatus(null)
    try {
      setBeam(await onCreateBeam())
    } catch (err) {
      setStatus({ tone: 'error', text: errorMessage(err, 'Could not prepare the QR beam.') })
    } finally {
      setBusy(null)
    }
  }

  const share = async () => {
    setBusy('share')
    setStatus(null)
    try {
      const result = await onShareNotebook()
      if (result === 'shared') setStatus({ tone: 'ok', text: 'Sent. On the other device, open the file with "Merge a received notebook" below.' })
      else if (result === 'downloaded')
        setStatus({ tone: 'ok', text: 'Saved as a .markr.json file. Move it to the other device (USB, AirDrop, SD card) and merge it there.' })
    } catch (err) {
      setStatus({ tone: 'error', text: errorMessage(err, 'Could not share this notebook.') })
    } finally {
      setBusy(null)
    }
  }

  const onPickFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    setStatus(null)
    try {
      await onMergeNotebookFile(file)
      setStatus({ tone: 'ok', text: `Merged ${file.name}. Your own drawings were kept.` })
    } catch (err) {
      setStatus({ tone: 'error', text: errorMessage(err, 'That file could not be merged.') })
    }
  }

  return (
    <div className="markr-collab-section">
      <p className="markr-collab-badge">
        <QrCode size={13} /> No Wi-Fi, no hotspot, no internet — works in airplane mode
      </p>

      <div className="markr-collab-steps">
        <div className="markr-collab-step">
          <span className="markr-collab-step-num">
            <QrCode size={12} />
          </span>
          <div>
            <p>
              <b>Camera beam.</b> One screen plays the notebook as moving QR codes; the other device's camera reads
              them and merges. Nothing is overwritten.
            </p>
            <div className="markr-collab-row">
              <button
                type="button"
                className="markr-collab-btn markr-collab-btn-primary"
                onClick={startBeam}
                disabled={busy !== null}
              >
                {busy === 'beam' ? <RefreshCw size={14} className="markr-collab-spin" /> : <QrCode size={14} />}
                Beam this notebook
              </button>
              <button
                type="button"
                className="markr-collab-btn markr-collab-btn-secondary"
                onClick={() => onOpenScanner('beam')}
                disabled={busy !== null}
              >
                <ScanQrCode size={14} /> Receive by camera
              </button>
            </div>
            <small className="markr-collab-hint">To sync both ways, swap roles once the first beam lands.</small>
          </div>
        </div>

        <div className="markr-collab-step">
          <span className="markr-collab-step-num">
            <Share2 size={12} />
          </span>
          <div>
            <p>
              <b>AirDrop / Quick Share.</b> Sends the whole notebook (including images) phone-to-phone over the
              device's own radio link, no network needed.
            </p>
            <button
              type="button"
              className="markr-collab-btn markr-collab-btn-ghost markr-collab-btn-block"
              onClick={share}
              disabled={busy !== null}
            >
              {busy === 'share' ? <RefreshCw size={14} className="markr-collab-spin" /> : <Share2 size={14} />}
              Send with AirDrop / Quick Share
            </button>
            <input
              ref={fileRef}
              type="file"
              accept=".json,.markr.json,application/json"
              hidden
              onChange={onPickFile}
            />
            <button
              type="button"
              className="markr-collab-btn markr-collab-btn-ghost markr-collab-btn-block"
              onClick={() => fileRef.current?.click()}
            >
              <FileUp size={14} /> Merge a received notebook (.markr.json)
            </button>
          </div>
        </div>
      </div>

      {status && (
        <p className={status.tone === 'ok' ? 'markr-collab-success' : 'markr-collab-error'} role="status">
          {status.text}
        </p>
      )}

      {beam && <BeamSender beam={beam} onClose={() => setBeam(null)} />}
    </div>
  )
}

export default CollabPopover
