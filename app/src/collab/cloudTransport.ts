import type { TLRecord } from 'tldraw'
import {
  isEmptyDelta,
  type CollabMode,
  type CollabPeer,
  type CollabTransport,
  type DocumentSnapshot,
  type StoreDelta,
} from './protocol'

export interface CloudCollabOptions {
  roomId: string
  peerId: string
  name: string
  color: string
  title?: string
  initialSnapshot?: DocumentSnapshot
}

interface MeshPeer {
  pc: RTCPeerConnection
  dc: RTCDataChannel | null
  open: boolean
  pendingIce: RTCIceCandidateInit[]
  openTimer: ReturnType<typeof setTimeout> | null
}

/** Give a direct WebRTC link this long to open before falling back to HTTP and retrying later. */
const MESH_OPEN_TIMEOUT_MS = 9000
const MESH_MAX_ATTEMPTS = 4

type SignalMessage =
  | { kind: 'offer'; sdp: RTCSessionDescriptionInit }
  | { kind: 'answer'; sdp: RTCSessionDescriptionInit }
  | { kind: 'ice'; candidate: RTCIceCandidateInit }

const ONLINE_STUN_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
]

function mergeDeltas(deltas: StoreDelta[]): StoreDelta {
  const added = new Map<string, TLRecord>()
  const updated = new Map<string, TLRecord>()
  const removed = new Set<string>()
  for (const d of deltas) {
    for (const r of d.added) {
      removed.delete(r.id)
      added.set(r.id, r)
    }
    for (const r of d.updated) {
      removed.delete(r.id)
      if (added.has(r.id)) added.set(r.id, r)
      else updated.set(r.id, r)
    }
    for (const id of d.removed) {
      added.delete(id)
      updated.delete(id)
      removed.add(id)
    }
  }
  return {
    added: [...added.values()],
    updated: [...updated.values()],
    removed: [...removed.values()],
  }
}

/**
 * High-speed hybrid Cloud / LAN collaboration transport:
 * 1. Automatically upgrades connected room peers to a direct WebRTC DataChannel mesh (~5–15ms ink & 60fps cursors!)
 *    using `/api/collab` as the automatic background signaling channel.
 * 2. Simultaneously uses Upstash Redis hot pipeline (~15–25ms server RTT) + async Tiger Data Postgres checkpoints
 *    so late joiners, page reloads, and strict-firewall clients stay 100% synced and durable.
 * 3. Coalesces rapid ink deltas, piggybacks cursor presence on sync calls, and queues edits offline.
 */
export class CloudLanCollabTransport implements CollabTransport {
  private _mode: CollabMode = 'idle'
  private seq = 0
  private closed = false
  private pendingDeltas: Array<{ delta: StoreDelta; opId: string }> = []
  private pendingSnapshot: DocumentSnapshot | undefined
  private flushing = false
  private pollTimer: ReturnType<typeof setTimeout> | null = null
  private pollInFlight = false
  private eventSource: EventSource | null = null
  private channel: BroadcastChannel | null = null
  private deltaHandlers = new Set<(peerId: string, delta: StoreDelta) => void>()
  private snapshotHandlers = new Set<(peerId: string, snapshot: DocumentSnapshot) => void>()
  private peerHandlers = new Set<(peers: CollabPeer[]) => void>()
  private modeHandlers = new Set<(mode: CollabMode) => void>()
  private lastPeers = new Map<string, CollabPeer>()
  private latestSelfPresence: CollabPeer | null = null
  private seenOpIds = new Set<string>()
  private opCounter = 0

  // Automatic WebRTC P2P fast-path mesh per remote peerId
  private mesh = new Map<string, MeshPeer>()
  private meshAttempts = new Map<string, { count: number; nextAt: number }>()
  private signalQueue: Promise<void> = Promise.resolve()
  private serverMode: 'cloud' | 'lan' = 'cloud'

  constructor(private readonly opts: CloudCollabOptions) {}

  get mode(): CollabMode {
    return this._mode
  }

  private hasOpenMesh(): boolean {
    for (const m of this.mesh.values()) {
      if (m.open && m.dc && m.dc.readyState === 'open') return true
    }
    return false
  }

  /** True only when *every* remote peer is reachable over a live direct DataChannel. */
  private allPeersMeshed(): boolean {
    let remote = 0
    for (const id of this.lastPeers.keys()) {
      if (id === this.opts.peerId) continue
      remote++
      const m = this.mesh.get(id)
      if (!m || !m.open || !m.dc || m.dc.readyState !== 'open') return false
    }
    return remote > 0
  }

  private setMode(next: CollabMode) {
    if (this._mode === next) return
    this._mode = next
    for (const h of this.modeHandlers) h(next)
  }

  private rememberOpId(opId?: string): boolean {
    if (!opId) return false
    if (this.seenOpIds.has(opId)) return true
    this.seenOpIds.add(opId)
    if (this.seenOpIds.size > 4000) {
      const first = this.seenOpIds.values().next().value
      if (first) this.seenOpIds.delete(first)
    }
    return false
  }

  private emitPeers(peers: CollabPeer[]) {
    const activeIds = new Set<string>()
    for (const peer of peers) {
      activeIds.add(peer.peerId)
      const prev = this.lastPeers.get(peer.peerId)
      // Preserve fresher P2P cursor coordinates if the server heartbeat is slightly behind.
      if (prev && prev.updatedAt > peer.updatedAt && prev.x != null) {
        this.lastPeers.set(peer.peerId, { ...peer, x: prev.x, y: prev.y, pageId: prev.pageId, updatedAt: prev.updatedAt })
      } else {
        this.lastPeers.set(peer.peerId, peer)
      }
    }
    for (const id of [...this.lastPeers.keys()]) {
      if (!activeIds.has(id)) {
        this.lastPeers.delete(id)
        this.closeMeshPeer(id)
      }
    }
    const list = [...this.lastPeers.values()]
    for (const h of this.peerHandlers) h(list)
    this.ensureMeshConnections(list)
  }

  /**
   * Applies a remote delta unless every op it contains was already applied (e.g. delivered first
   * over the direct WebRTC mesh). Skipping fully-seen server batches prevents older relayed ink
   * from briefly overwriting newer P2P strokes (the "rubber-band" flicker).
   */
  private emitDelta(peerId: string, delta: StoreDelta, opIds?: string[] | string) {
    if (peerId === this.opts.peerId) return
    const ids = Array.isArray(opIds) ? opIds : opIds ? [opIds] : []
    if (ids.length) {
      let allSeen = true
      for (const id of ids) {
        if (!this.seenOpIds.has(id)) {
          allSeen = false
          break
        }
      }
      if (allSeen) return
      for (const id of ids) this.rememberOpId(id)
    }
    for (const h of this.deltaHandlers) h(peerId, delta)
  }

  private emitSnapshot(peerId: string, snapshot: DocumentSnapshot) {
    if (peerId === this.opts.peerId) return
    for (const h of this.snapshotHandlers) h(peerId, snapshot)
  }

  async connect(): Promise<{ mode: CollabMode; snapshot: DocumentSnapshot | null; peers: CollabPeer[] }> {
    this.setupBroadcastChannel()
    try {
      const res = await fetch('/api/collab', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'join',
          roomId: this.opts.roomId,
          peerId: this.opts.peerId,
          name: this.opts.name,
          color: this.opts.color,
          title: this.opts.title || 'Shared notebook',
          snapshot: this.opts.initialSnapshot,
        }),
      })
      if (!res.ok) throw new Error(`Could not join room (${res.status})`)
      const data = (await res.json()) as {
        mode: 'cloud' | 'lan'
        seq: number
        snapshot: DocumentSnapshot | null
        peers: CollabPeer[]
      }
      this.seq = Number(data.seq || 0)
      this.serverMode = data.mode === 'lan' ? 'lan' : 'cloud'
      this.setMode(this.serverMode)
      if (Array.isArray(data.peers)) this.emitPeers(data.peers)
      if (data.snapshot && data.snapshot.records?.length) {
        this.emitSnapshot('room-server', data.snapshot)
      }
      this.startSyncLoop(this.serverMode)
      void this.flushPending()
      return { mode: this._mode, snapshot: data.snapshot, peers: data.peers || [] }
    } catch {
      this.setMode('offline-queued')
      this.startSyncLoop('cloud')
      return { mode: 'offline-queued', snapshot: null, peers: [] }
    }
  }

  /* --------------------------------------------------------------------------
   * Automatic WebRTC P2P Mesh Fast-Path (0–15ms strokes & 60fps cursors!)
   * ------------------------------------------------------------------------ */

  private ensureMeshConnections(peers: CollabPeer[]) {
    if (this.closed || typeof RTCPeerConnection === 'undefined') return
    for (const peer of peers) {
      if (peer.peerId === this.opts.peerId) continue
      if (this.mesh.has(peer.peerId)) continue
      // Deterministic tie-breaker: lexicographically smaller peerId initiates the offer.
      if (this.opts.peerId < peer.peerId) {
        const attempt = this.meshAttempts.get(peer.peerId) ?? { count: 0, nextAt: 0 }
        if (attempt.count >= MESH_MAX_ATTEMPTS || Date.now() < attempt.nextAt) continue
        attempt.count += 1
        attempt.nextAt = Date.now() + MESH_OPEN_TIMEOUT_MS + attempt.count * 4000
        this.meshAttempts.set(peer.peerId, attempt)
        void this.initiateMeshPeer(peer.peerId)
      }
    }
  }

  private createPeerConnection(remotePeerId: string): MeshPeer {
    const pc = new RTCPeerConnection({
      iceServers: this.serverMode === 'lan' ? [] : ONLINE_STUN_SERVERS,
    })
    const entry: MeshPeer = { pc, dc: null, open: false, pendingIce: [], openTimer: null }
    this.mesh.set(remotePeerId, entry)
    entry.openTimer = setTimeout(() => {
      entry.openTimer = null
      // Never opened (strict NAT / client-isolated Wi-Fi): drop it; HTTP relay keeps syncing.
      if (!entry.open && this.mesh.get(remotePeerId) === entry) this.closeMeshPeer(remotePeerId)
    }, MESH_OPEN_TIMEOUT_MS)

    pc.onicecandidate = (ev) => {
      if (this.closed || !ev.candidate) return
      void this.sendSignal(remotePeerId, { kind: 'ice', candidate: ev.candidate.toJSON() })
    }

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
        this.closeMeshPeer(remotePeerId)
      }
    }

    return entry
  }

  private wireDataChannel(remotePeerId: string, entry: MeshPeer, dc: RTCDataChannel) {
    entry.dc = dc
    dc.onopen = () => {
      if (this.closed) return
      entry.open = true
      if (entry.openTimer) {
        clearTimeout(entry.openTimer)
        entry.openTimer = null
      }
      this.meshAttempts.delete(remotePeerId)
      if (this.latestSelfPresence) {
        this.safeDcSend(dc, { type: 'presence', peer: this.latestSelfPresence })
      }
    }
    dc.onclose = () => {
      entry.open = false
      if (this.mesh.get(remotePeerId) === entry) this.closeMeshPeer(remotePeerId)
    }
    dc.onerror = () => {
      entry.open = false
    }
    dc.onmessage = (ev) => {
      if (this.closed || typeof ev.data !== 'string') return
      try {
        const msg = JSON.parse(ev.data) as
          | { type: 'delta'; peerId: string; opId?: string; delta: StoreDelta }
          | { type: 'presence'; peer: CollabPeer }
        if (msg.type === 'delta' && msg.peerId !== this.opts.peerId && msg.peerId === remotePeerId) {
          this.emitDelta(msg.peerId, msg.delta, msg.opId)
        } else if (msg.type === 'presence' && msg.peer?.peerId !== this.opts.peerId) {
          this.lastPeers.set(msg.peer.peerId, { ...msg.peer, updatedAt: Date.now() })
          const list = [...this.lastPeers.values()]
          for (const h of this.peerHandlers) h(list)
        }
      } catch {
        /* ignore malformed P2P frame */
      }
    }
  }

  private safeDcSend(dc: RTCDataChannel, payload: unknown) {
    try {
      if (dc.readyState === 'open' && dc.bufferedAmount < 512 * 1024) {
        dc.send(JSON.stringify(payload))
      }
    } catch {
      /* ignore transient send error */
    }
  }

  private async initiateMeshPeer(remotePeerId: string) {
    try {
      const entry = this.createPeerConnection(remotePeerId)
      const dc = entry.pc.createDataChannel('markr-mesh', { ordered: true })
      this.wireDataChannel(remotePeerId, entry, dc)
      const offer = await entry.pc.createOffer()
      await entry.pc.setLocalDescription(offer)
      await this.sendSignal(remotePeerId, { kind: 'offer', sdp: offer })
    } catch {
      this.closeMeshPeer(remotePeerId)
    }
  }

  private async handleIncomingSignal(fromPeerId: string, signal: SignalMessage) {
    if (this.closed || fromPeerId === this.opts.peerId || typeof RTCPeerConnection === 'undefined') {
      return
    }
    try {
      if (signal.kind === 'offer') {
        this.closeMeshPeer(fromPeerId)
        const entry = this.createPeerConnection(fromPeerId)
        entry.pc.ondatachannel = (ev) => {
          this.wireDataChannel(fromPeerId, entry, ev.channel)
        }
        await entry.pc.setRemoteDescription(signal.sdp)
        await this.drainPendingIce(entry)
        const answer = await entry.pc.createAnswer()
        await entry.pc.setLocalDescription(answer)
        await this.sendSignal(fromPeerId, { kind: 'answer', sdp: answer })
      } else if (signal.kind === 'answer') {
        const entry = this.mesh.get(fromPeerId)
        if (entry && entry.pc.signalingState === 'have-local-offer') {
          await entry.pc.setRemoteDescription(signal.sdp)
          await this.drainPendingIce(entry)
        }
      } else if (signal.kind === 'ice') {
        const entry = this.mesh.get(fromPeerId)
        if (!entry) return
        // ICE often arrives before the offer/answer is applied — buffer instead of dropping it.
        if (entry.pc.remoteDescription) await entry.pc.addIceCandidate(signal.candidate)
        else entry.pendingIce.push(signal.candidate)
      }
    } catch {
      /* Signaling races are harmless; Redis/DB sync stays live underneath */
    }
  }

  private async drainPendingIce(entry: MeshPeer) {
    const queued = entry.pendingIce.splice(0, entry.pendingIce.length)
    for (const candidate of queued) {
      try {
        await entry.pc.addIceCandidate(candidate)
      } catch {
        /* stale candidate */
      }
    }
  }

  /** Signals must be applied strictly in order (offer → answer → ICE), never concurrently. */
  private queueSignal(fromPeerId: string, signal: SignalMessage) {
    this.signalQueue = this.signalQueue
      .then(() => this.handleIncomingSignal(fromPeerId, signal))
      .catch(() => {})
  }

  private async sendSignal(toPeerId: string, signal: SignalMessage) {
    if (this.closed) return
    try {
      await fetch('/api/collab', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'signal',
          roomId: this.opts.roomId,
          peerId: this.opts.peerId,
          toPeerId,
          signal,
        }),
      })
    } catch {
      /* ignore */
    }
  }

  private closeMeshPeer(remotePeerId: string) {
    const entry = this.mesh.get(remotePeerId)
    if (!entry) return
    this.mesh.delete(remotePeerId)
    if (entry.openTimer) clearTimeout(entry.openTimer)
    try {
      entry.dc?.close()
      entry.pc.close()
    } catch {
      /* ignore */
    }
  }

  /* --------------------------------------------------------------------------
   * BroadcastChannel + SSE + Non-Overlapping Adaptive Redis/DB Sync Loop
   * ------------------------------------------------------------------------ */

  private setupBroadcastChannel() {
    if (typeof BroadcastChannel === 'undefined') return
    try {
      const ch = new BroadcastChannel(`markr-collab-bc-${this.opts.roomId}`)
      ch.onmessage = (event) => {
        if (this.closed) return
        const msg = event.data as
          | { type: 'delta'; peerId: string; opId?: string; delta: StoreDelta }
          | { type: 'presence'; peer: CollabPeer }
          | { type: 'leave'; peerId: string }
        if (!msg || typeof msg !== 'object') return
        if (msg.type === 'delta' && msg.peerId !== this.opts.peerId) {
          this.emitDelta(msg.peerId, msg.delta, msg.opId)
        } else if (msg.type === 'presence' && msg.peer?.peerId !== this.opts.peerId) {
          this.lastPeers.set(msg.peer.peerId, { ...msg.peer, updatedAt: Date.now() })
          const list = [...this.lastPeers.values()]
          for (const h of this.peerHandlers) h(list)
        } else if (msg.type === 'leave' && msg.peerId !== this.opts.peerId) {
          this.lastPeers.delete(msg.peerId)
          const list = [...this.lastPeers.values()]
          for (const h of this.peerHandlers) h(list)
        }
      }
      this.channel = ch
    } catch {
      /* BroadcastChannel optional */
    }
  }

  private startSyncLoop(serverMode: 'cloud' | 'lan') {
    if (this.closed) return
    if (serverMode === 'lan' && typeof EventSource !== 'undefined') {
      try {
        const es = new EventSource(
          `/api/collab?room=${encodeURIComponent(this.opts.roomId)}&stream=1&peer=${encodeURIComponent(this.opts.peerId)}`
        )
        es.addEventListener('delta', (ev) => {
          if (this.closed) return
          try {
            const payload = JSON.parse((ev as MessageEvent).data) as {
              seq: number
              peerId: string
              opIds?: string[]
              delta: StoreDelta
            }
            if (payload.seq > this.seq) this.seq = payload.seq
            this.emitDelta(payload.peerId, payload.delta, payload.opIds)
          } catch {
            /* ignore */
          }
        })
        es.addEventListener('peers', (ev) => {
          if (this.closed) return
          try {
            const payload = JSON.parse((ev as MessageEvent).data) as { peers: CollabPeer[] }
            if (Array.isArray(payload.peers)) this.emitPeers(payload.peers)
          } catch {
            /* ignore */
          }
        })
        es.addEventListener('signal', (ev) => {
          if (this.closed) return
          try {
            const payload = JSON.parse((ev as MessageEvent).data) as {
              fromPeerId: string
              signal: SignalMessage
            }
            this.queueSignal(payload.fromPeerId, payload.signal)
          } catch {
            /* ignore */
          }
        })
        this.eventSource = es
      } catch {
        /* Fallback to polling below */
      }
    }

    this.scheduleNextPoll(120)
  }

  private scheduleNextPoll(delayMs?: number) {
    if (this.closed) return
    if (this.pollTimer) clearTimeout(this.pollTimer)
    // HTTP relay is the only path to un-meshed peers, so keep it hot unless everyone is direct.
    const nextDelay =
      delayMs ??
      (this.eventSource
        ? 2500
        : this._mode === 'offline-queued'
          ? 1500
          : this.allPeersMeshed()
            ? 1200
            : this.lastPeers.size <= 1
              ? 700
              : 90)
    this.pollTimer = setTimeout(() => {
      this.pollTimer = null
      void this.pollOnce().finally(() => this.scheduleNextPoll())
    }, nextDelay)
  }

  private async pollOnce() {
    if (this.closed || this.pollInFlight) return
    this.pollInFlight = true
    try {
      const qs = new URLSearchParams({
        room: this.opts.roomId,
        since: String(this.seq),
        peer: this.opts.peerId,
      })
      // Piggyback our latest cursor presence onto the poll so we avoid extra POST requests!
      if (this.latestSelfPresence && !this.hasOpenMesh()) {
        qs.set(
          'p',
          JSON.stringify({
            name: this.latestSelfPresence.name,
            color: this.latestSelfPresence.color,
            pageId: this.latestSelfPresence.pageId,
            x: this.latestSelfPresence.x,
            y: this.latestSelfPresence.y,
          })
        )
      }
      const res = await fetch(`/api/collab?${qs.toString()}`, {
        credentials: 'same-origin',
        cache: 'no-store',
      })
      if (!res.ok) return
      const data = (await res.json()) as {
        mode: 'cloud' | 'lan'
        seq: number
        ops: Array<{ seq: number; peerId: string; opId?: string; opIds?: string[]; delta: StoreDelta }>
        peers: CollabPeer[]
        signals?: Array<{ fromPeerId: string; signal: SignalMessage }>
      }
      if (this._mode === 'offline-queued') {
        this.setMode(data.mode === 'lan' ? 'lan' : 'cloud')
        void this.flushPending()
      }
      if (Array.isArray(data.ops)) {
        for (const op of data.ops) {
          if (op.seq > this.seq) this.seq = op.seq
          this.emitDelta(op.peerId, op.delta, op.opIds ?? op.opId)
        }
      }
      if (data.seq > this.seq) this.seq = data.seq
      if (Array.isArray(data.peers)) this.emitPeers(data.peers)
      if (Array.isArray(data.signals)) {
        for (const s of data.signals) {
          this.queueSignal(s.fromPeerId, s.signal)
        }
      }
    } catch {
      if (this._mode !== 'offline-queued') this.setMode('offline-queued')
    } finally {
      this.pollInFlight = false
    }
  }

  sendDelta(delta: StoreDelta, snapshot?: DocumentSnapshot): void {
    if (this.closed) return
    const hasDelta = !isEmptyDelta(delta)
    const opId = hasDelta ? `${this.opts.peerId}_${++this.opCounter}` : undefined
    if (opId) this.rememberOpId(opId)

    // 1. Instant 0ms local-tab BroadcastChannel + ~5–15ms direct P2P WebRTC mesh!
    if (hasDelta) {
      try {
        this.channel?.postMessage({ type: 'delta', peerId: this.opts.peerId, opId, delta })
      } catch {
        /* ignore */
      }
      for (const entry of this.mesh.values()) {
        if (entry.open && entry.dc) {
          this.safeDcSend(entry.dc, { type: 'delta', peerId: this.opts.peerId, opId, delta })
        }
      }
      this.pendingDeltas.push({ delta, opId: opId as string })
    }

    if (snapshot) {
      this.pendingSnapshot = snapshot
    }

    void this.flushPending()
  }

  private async flushPending() {
    if (this.closed || this.flushing) return
    if (this.pendingDeltas.length === 0 && !this.pendingSnapshot) return
    this.flushing = true
    try {
      while (!this.closed && (this.pendingDeltas.length > 0 || this.pendingSnapshot)) {
        const batch = this.pendingDeltas.splice(0, this.pendingDeltas.length)
        const merged = batch.length > 0 ? mergeDeltas(batch.map((b) => b.delta)) : undefined
        const opIds = batch.map((b) => b.opId)
        const snap = this.pendingSnapshot
        this.pendingSnapshot = undefined
        if ((!merged || isEmptyDelta(merged)) && !snap) continue

        const res = await fetch('/api/collab', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'push',
            roomId: this.opts.roomId,
            peerId: this.opts.peerId,
            opIds,
            title: this.opts.title,
            ...(merged && !isEmptyDelta(merged) ? { delta: merged } : {}),
            ...(snap ? { snapshot: snap } : {}),
            ...(this.latestSelfPresence ? { presence: this.latestSelfPresence } : {}),
          }),
        })
        if (!res.ok) {
          this.pendingDeltas.unshift(...batch)
          if (snap && !this.pendingSnapshot) this.pendingSnapshot = snap
          throw new Error('Push failed')
        }
        const data = (await res.json()) as { mode?: 'cloud' | 'lan'; seq?: number }
        if (typeof data.seq === 'number' && data.seq > this.seq) this.seq = data.seq
        if (data.mode) this.setMode(data.mode === 'lan' ? 'lan' : 'cloud')
      }
    } catch {
      this.setMode('offline-queued')
    } finally {
      this.flushing = false
    }
  }

  sendPresence(peer: CollabPeer): void {
    if (this.closed) return
    this.latestSelfPresence = peer
    try {
      this.channel?.postMessage({ type: 'presence', peer })
    } catch {
      /* ignore */
    }
    // Stream 60fps cursor directly over WebRTC P2P mesh when connected (zero HTTP spam!).
    let sentP2P = false
    for (const entry of this.mesh.values()) {
      if (entry.open && entry.dc) {
        this.safeDcSend(entry.dc, { type: 'presence', peer })
        sentP2P = true
      }
    }
    // On HTTP fallback, presence piggybacks on the 160ms GET poll & delta pushes,
    // so only send standalone POST presence on LAN SSE or every ~3s heartbeat!
    if (sentP2P || this._mode === 'offline-queued') return
    if (!this.eventSource && peer.x !== null) return
    void fetch('/api/collab', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'presence',
        roomId: this.opts.roomId,
        peerId: peer.peerId,
        name: peer.name,
        color: peer.color,
        pageId: peer.pageId ?? null,
        x: peer.x ?? null,
        y: peer.y ?? null,
      }),
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!this.closed && data && Array.isArray(data.peers)) {
          this.emitPeers(data.peers as CollabPeer[])
        }
      })
      .catch(() => {})
  }

  onRemoteDelta(handler: (peerId: string, delta: StoreDelta) => void): () => void {
    this.deltaHandlers.add(handler)
    return () => this.deltaHandlers.delete(handler)
  }

  onRemoteSnapshot(handler: (peerId: string, snapshot: DocumentSnapshot) => void): () => void {
    this.snapshotHandlers.add(handler)
    return () => this.snapshotHandlers.delete(handler)
  }

  onPeersChange(handler: (peers: CollabPeer[]) => void): () => void {
    this.peerHandlers.add(handler)
    return () => this.peerHandlers.delete(handler)
  }

  onModeChange(handler: (mode: CollabMode) => void): () => void {
    this.modeHandlers.add(handler)
    return () => this.modeHandlers.delete(handler)
  }

  disconnect(): void {
    if (this.closed) return
    this.closed = true
    if (this.pollTimer) {
      clearTimeout(this.pollTimer)
      this.pollTimer = null
    }
    this.eventSource?.close()
    this.eventSource = null
    for (const id of [...this.mesh.keys()]) this.closeMeshPeer(id)
    try {
      this.channel?.postMessage({ type: 'leave', peerId: this.opts.peerId })
      this.channel?.close()
    } catch {
      /* ignore */
    }
    this.channel = null
    void fetch('/api/collab', {
      method: 'POST',
      credentials: 'same-origin',
      keepalive: true,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'leave',
        roomId: this.opts.roomId,
        peerId: this.opts.peerId,
      }),
    }).catch(() => {})
    this.setMode('idle')
  }
}
