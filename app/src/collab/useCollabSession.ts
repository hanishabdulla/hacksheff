import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Editor, TLRecord } from 'tldraw'
import {
  downloadPortableNotebook,
  exportPortableNotebook,
  parsePortableNotebook,
} from '../notebook/portableNotebook'
import { encodeBeam, type EncodedBeam } from './qrBeam'
import {
  bindEditorCollab,
  captureDocumentSnapshot,
  generateRoomCode,
  isSyncedRecord,
  mergeRemoteSnapshot,
  normalizeRoomCode,
  pickPeerColor,
  type CollabMode,
  type CollabPeer,
  type CollabTransport,
  type DocumentSnapshot,
} from './protocol'
import { CloudLanCollabTransport } from './cloudTransport'
import { WebRtcP2PTransport, type P2PState } from './p2pWebRtc'

function stablePeerId(): string {
  const key = 'markr-collab-peer-id-v1'
  try {
    const existing = sessionStorage.getItem(key)
    if (existing && /^[a-zA-Z0-9_-]{8,64}$/.test(existing)) return existing
    const id =
      'peer_' +
      (typeof crypto !== 'undefined' && crypto.randomUUID
        ? crypto.randomUUID().replace(/-/g, '').slice(0, 16)
        : Math.random().toString(36).slice(2) + Date.now().toString(36))
    sessionStorage.setItem(key, id)
    return id
  } catch {
    return 'peer_' + Math.random().toString(36).slice(2, 14)
  }
}

export interface UseCollabSessionOptions {
  editor: Editor | null
  noteTitle: string
  userName?: string
  onNotice?: (message: string) => void
}

export function useCollabSession({
  editor,
  noteTitle,
  userName,
  onNotice,
}: UseCollabSessionOptions) {
  const peerId = useMemo(() => stablePeerId(), [])
  const selfPeer = useMemo(
    () => ({
      peerId,
      name: (userName || 'You').trim().slice(0, 40) || 'You',
      color: pickPeerColor(peerId),
    }),
    [peerId, userName]
  )

  const [roomCode, setRoomCode] = useState<string | null>(null)
  const [mode, setMode] = useState<CollabMode>('idle')
  const [peers, setPeers] = useState<CollabPeer[]>([])
  const [p2pState, setP2PState] = useState<P2PState>('idle')
  const [p2pError, setP2PError] = useState('')
  const [p2pLocalCode, setP2PLocalCode] = useState('')

  const transportRef = useRef<CollabTransport | null>(null)
  const p2pRef = useRef<WebRtcP2PTransport | null>(null)
  const unbindRef = useRef<(() => void) | null>(null)
  const subsRef = useRef<Array<() => void>>([])

  const teardownAll = useCallback(() => {
    for (const off of subsRef.current) off()
    subsRef.current = []
    unbindRef.current?.()
    unbindRef.current = null
    transportRef.current?.disconnect()
    transportRef.current = null
    p2pRef.current = null
    setRoomCode(null)
    setMode('idle')
    setPeers([])
    setP2PState('idle')
    setP2PError('')
    setP2PLocalCode('')
  }, [])

  useEffect(() => teardownAll, [teardownAll])

  const attachTransport = useCallback(
    (transport: CollabTransport) => {
      if (!editor) return
      transportRef.current = transport
      unbindRef.current = bindEditorCollab(editor, selfPeer, transport)
      subsRef.current = [
        transport.onModeChange((next) => setMode(next)),
        transport.onPeersChange((next) => setPeers(next)),
      ]
    },
    [editor, selfPeer]
  )

  const connectRoom = useCallback(
    async (rawCode?: string) => {
      if (!editor) throw new Error('Notebook is still loading.')
      const code = rawCode ? normalizeRoomCode(rawCode) : generateRoomCode()
      if (!code) throw new Error('Enter a valid room code (4–24 letters, numbers, or dashes).')
      teardownAll()
      const snapshot = captureDocumentSnapshot(editor)
      const transport = new CloudLanCollabTransport({
        roomId: code,
        peerId: selfPeer.peerId,
        name: selfPeer.name,
        color: selfPeer.color,
        title: noteTitle,
        initialSnapshot: snapshot,
      })
      setRoomCode(code)
      attachTransport(transport)
      const joined = await transport.connect()
      setMode(joined.mode)
      setPeers(joined.peers)
      try {
        const url = new URL(window.location.href)
        url.searchParams.set('room', code)
        window.history.replaceState({}, document.title, url.pathname + url.search)
      } catch {
        /* ignore */
      }
      onNotice?.(
        joined.mode === 'lan'
          ? `Live LAN room ${code} active (zero internet needed).`
          : joined.mode === 'cloud'
            ? `Shared room ${code} synced via Tiger Data Cloud DB.`
            : `Room ${code} queued offline — changes will sync automatically when reconnected.`
      )
    },
    [editor, teardownAll, selfPeer, noteTitle, attachTransport, onNotice]
  )

  const leaveRoom = useCallback(() => {
    teardownAll()
    try {
      const url = new URL(window.location.href)
      if (url.searchParams.has('room')) {
        url.searchParams.delete('room')
        window.history.replaceState({}, document.title, url.pathname + url.search)
      }
    } catch {
      /* ignore */
    }
  }, [teardownAll])

  const createP2POffer = useCallback(async () => {
    if (!editor) throw new Error('Notebook is still loading.')
    teardownAll()
    setP2PError('')
    const p2p = new WebRtcP2PTransport(selfPeer, {
      getSnapshot: () => captureDocumentSnapshot(editor),
    })
    p2pRef.current = p2p
    attachTransport(p2p)
    const offState = p2p.onConnectionStateChange((next, detail) => {
      setP2PState(next)
      if (next === 'error' && detail) setP2PError(detail)
      else if (next === 'connected') {
        setP2PError('')
        onNotice?.('Direct Off-Grid P2P connection established — zero internet.')
      }
    })
    subsRef.current.push(offState)
    try {
      const code = await p2p.createOffer(captureDocumentSnapshot(editor))
      setP2PLocalCode(code)
      // Read the transport's state: it may already have moved on (never force it backwards).
      setP2PState(p2p.state)
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not create P2P offer.'
      setP2PError(msg)
      setP2PState('error')
      throw err
    }
  }, [editor, teardownAll, selfPeer, attachTransport, onNotice])

  const acceptP2PAnswer = useCallback(async (answerCode: string) => {
    const p2p = p2pRef.current
    if (!p2p) throw new Error('Create a P2P invite first before pasting a reply.')
    setP2PError('')
    try {
      await p2p.acceptAnswer(answerCode)
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Invalid reply code.'
      setP2PError(msg)
      throw err
    }
  }, [])

  const acceptP2POffer = useCallback(
    async (offerCode: string) => {
      if (!editor) throw new Error('Notebook is still loading.')
      teardownAll()
      setP2PError('')
      const p2p = new WebRtcP2PTransport(selfPeer, {
        getSnapshot: () => captureDocumentSnapshot(editor),
      })
      p2pRef.current = p2p
      attachTransport(p2p)
      const offState = p2p.onConnectionStateChange((next, detail) => {
        setP2PState(next)
        if (next === 'error' && detail) setP2PError(detail)
        else if (next === 'connected') {
          setP2PError('')
          onNotice?.('Direct Off-Grid P2P connection established — zero internet.')
        }
      })
      subsRef.current.push(offState)
      try {
        const answer = await p2p.acceptOffer(offerCode, captureDocumentSnapshot(editor))
        setP2PLocalCode(answer)
        setP2PState(p2p.state)
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Invalid invite code.'
        setP2PError(msg)
        setP2PState('error')
        throw err
      }
    },
    [editor, teardownAll, selfPeer, attachTransport, onNotice]
  )

  const mergeNotebookFile = useCallback(
    async (file: File) => {
      if (!editor) throw new Error('Notebook is still loading.')
      const raw = await file.text()
      const bundle = parsePortableNotebook(raw)
      const storeMap = (bundle.document as { document?: { store?: Record<string, unknown> } })
        ?.document?.store
      if (!storeMap || typeof storeMap !== 'object') {
        throw new Error('This notebook file contains no pages or ink to merge.')
      }
      const records = Object.values(storeMap).filter(isSyncedRecord) as TLRecord[]
      const merged = mergeRemoteSnapshot(editor, { records, ts: Date.now() })
      onNotice?.(`Merged ${merged} items from "${bundle.title}" without overwriting your work.`)
    },
    [editor, onNotice]
  )

  /** Packs this notebook into looping QR frames for camera-only transfer (no network at all). */
  const createBeam = useCallback(async (): Promise<EncodedBeam> => {
    if (!editor) throw new Error('Notebook is still loading.')
    return encodeBeam(captureDocumentSnapshot(editor))
  }, [editor])

  /** Non-destructively merges a notebook received over a QR beam. */
  const mergeBeamSnapshot = useCallback(
    (snapshot: DocumentSnapshot): number => {
      if (!editor) throw new Error('Notebook is still loading.')
      const merged = mergeRemoteSnapshot(editor, snapshot)
      onNotice?.(`Received ${merged} items by camera — your own work was kept. No network used.`)
      return merged
    },
    [editor, onNotice]
  )

  /**
   * Sends this notebook through the OS share sheet (AirDrop, Quick Share / Nearby Share), which
   * work device-to-device with no Wi-Fi network. Falls back to a file download.
   */
  const shareNotebook = useCallback(async (): Promise<'shared' | 'downloaded' | 'cancelled'> => {
    if (!editor) throw new Error('Notebook is still loading.')
    // No IndexedDB/vault reads here: the share sheet must open within the tap's user activation.
    const bundle = await exportPortableNotebook(editor, {
      title: noteTitle,
      vaultStorage: null,
      audioEntries: [],
    })
    const slug =
      (noteTitle || 'markr-notebook')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '') || 'markr-notebook'
    const file = new File([JSON.stringify(bundle)], `${slug}.markr.json`, { type: 'application/json' })
    const nav = navigator as Navigator & { canShare?: (data: ShareData) => boolean }
    if (typeof nav.share === 'function' && nav.canShare?.({ files: [file] })) {
      try {
        await nav.share({ files: [file], title: bundle.title })
        return 'shared'
      } catch (err) {
        if ((err as DOMException)?.name === 'AbortError') return 'cancelled'
        /* Fall through to download if the share sheet itself failed. */
      }
    }
    downloadPortableNotebook(bundle, noteTitle)
    return 'downloaded'
  }, [editor, noteTitle])

  const remotePeerCount = useMemo(
    () => peers.filter((p) => p.peerId !== selfPeer.peerId).length,
    [peers, selfPeer.peerId]
  )

  return {
    selfPeer,
    roomCode,
    mode,
    peers,
    remotePeerCount,
    p2pState,
    p2pError,
    p2pLocalCode,
    startRoom: connectRoom,
    joinRoom: connectRoom,
    leaveRoom,
    createP2POffer,
    acceptP2PAnswer,
    acceptP2POffer,
    disconnectP2P: teardownAll,
    mergeNotebookFile,
    createBeam,
    mergeBeamSnapshot,
    shareNotebook,
  }
}
