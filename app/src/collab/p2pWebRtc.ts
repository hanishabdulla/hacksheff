/**
 * Off-Grid direct device-to-device collaboration over WebRTC DataChannels.
 *
 * No STUN/TURN and no signalling server: the host's offer and the guest's answer
 * (with every local ICE candidate already embedded) travel as short copy/paste or
 * QR codes. Works on a shared Wi-Fi, an ad-hoc network, or a phone hotspot with
 * mobile data switched off.
 */
import type {
  CollabMessage,
  CollabMode,
  CollabPeer,
  CollabTransport,
  DocumentSnapshot,
  StoreDelta,
} from './protocol'

export type P2PState =
  | 'idle'
  | 'waiting-answer'
  | 'connecting'
  | 'waiting-host'
  | 'connected'
  | 'closed'
  | 'error'

/** How long the host waits for the direct link to open after accepting a reply. */
export const P2P_CONNECT_TIMEOUT_MS = 20_000

/** Decoded P2P code. `replyTo` (replies only) identifies the invite the reply was generated for. */
export type DecodedSignal = RTCSessionDescriptionInit & { replyTo?: string }

/** Stable per-invite identifier: the offer's ICE username fragment. */
export function inviteIdFromSdp(sdp: string | undefined | null): string {
  const match = /^a=ice-ufrag:(\S+)/m.exec(sdp || '')
  return match ? match[1] : ''
}

export const SIGNAL_PREFIX_COMPRESSED = 'MARKR-P2P-1:'
export const SIGNAL_PREFIX_PLAIN = 'MARKR-P2P-0:'
export const P2P_CHANNEL_LABEL = 'markr-collab'
/**
 * Max payload characters per DataChannel chunk frame. Worst case (3-byte UTF-8, or escaped quotes doubling ASCII)
 * keeps each frame around 42 KB, under the 64 KB cross-browser SCTP message limit.
 */
export const P2P_CHUNK_SIZE = 14 * 1024
const MAX_QUEUED_DELTAS = 500
const MAX_CHUNK_TOTAL = 20_000
const PARTIAL_CHUNK_TTL_MS = 60_000
const SEND_HIGH_WATER = 1024 * 1024
const SEND_LOW_WATER = 256 * 1024

/* ------------------------------------------------------------------------------------------------
 * Signal encoding
 * ---------------------------------------------------------------------------------------------- */

export class P2PSignalError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'P2PSignalError'
  }
}

/** Drops SDP lines that a data-channel-only, LAN-only connection never needs. */
export function compactSdp(sdp: string): string {
  const lines = sdp.split(/\r?\n/).filter((line) => line.length > 0)
  const kept = lines.filter((line) => {
    if (line.startsWith('a=extmap-allow-mixed')) return false
    if (line.startsWith('a=msid-semantic')) return false
    if (line.startsWith('a=ice-options')) return false
    // TCP host candidates are redundant next to UDP ones on a local network.
    if (line.startsWith('a=candidate:') && / tcp /i.test(line)) return false
    return true
  })
  return kept.join('\r\n') + '\r\n'
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = ''
  const step = 0x8000
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step))
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function base64UrlToBytes(text: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]+$/.test(text)) throw new Error('bad base64url')
  const b64 = text.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((text.length + 3) % 4)
  const binary = atob(b64)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
  return out
}

async function pipeBytes(bytes: Uint8Array, transform: TransformStream<Uint8Array, Uint8Array>) {
  const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(transform)
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

function canCompress(): boolean {
  if (typeof CompressionStream === 'undefined') return false
  try {
    new CompressionStream('deflate-raw')
    return true
  } catch {
    return false
  }
}

/**
 * Encodes an offer/answer as a compact `MARKR-P2P-…` code suitable for copy/paste or a QR code.
 * Uses deflate-raw when the browser supports it, else plain base64url JSON.
 */
export async function encodeSignal(
  sdp: RTCSessionDescriptionInit,
  options: { compress?: boolean; replyTo?: string } = {}
): Promise<string> {
  if (!sdp || (sdp.type !== 'offer' && sdp.type !== 'answer') || typeof sdp.sdp !== 'string') {
    throw new P2PSignalError('Cannot encode an empty connection description.')
  }
  const json = JSON.stringify({
    t: sdp.type === 'offer' ? 'o' : 'a',
    s: compactSdp(sdp.sdp),
    ...(sdp.type === 'answer' && options.replyTo ? { r: options.replyTo } : {}),
  })
  const raw = new TextEncoder().encode(json)
  if (options.compress !== false && canCompress()) {
    try {
      const deflated = await pipeBytes(raw, new CompressionStream('deflate-raw'))
      return SIGNAL_PREFIX_COMPRESSED + bytesToBase64Url(deflated)
    } catch {
      /* Fall through to the uncompressed format. */
    }
  }
  return SIGNAL_PREFIX_PLAIN + bytesToBase64Url(raw)
}

/** Decodes a `MARKR-P2P-…` code. Tolerates surrounding text and line breaks from copy/paste. */
export async function decodeSignal(code: string): Promise<DecodedSignal> {
  if (typeof code !== 'string' || !code.trim()) {
    throw new P2PSignalError('Paste a markr P2P code first.')
  }
  const cleaned = code.replace(/\s+/g, '')
  const start = cleaned.indexOf('MARKR-P2P-')
  if (start < 0) {
    throw new P2PSignalError('That is not a markr P2P code. It should start with "MARKR-P2P-".')
  }
  const body = cleaned.slice(start)
  let compressed: boolean
  let payload: string
  if (body.startsWith(SIGNAL_PREFIX_COMPRESSED)) {
    compressed = true
    payload = body.slice(SIGNAL_PREFIX_COMPRESSED.length)
  } else if (body.startsWith(SIGNAL_PREFIX_PLAIN)) {
    compressed = false
    payload = body.slice(SIGNAL_PREFIX_PLAIN.length)
  } else {
    throw new P2PSignalError('This P2P code comes from an incompatible version of markr.')
  }
  payload = payload.replace(/[^A-Za-z0-9_-].*$/, '')
  if (payload.length < 16) throw new P2PSignalError('This P2P code is incomplete. Copy the whole code and try again.')

  let bytes: Uint8Array
  try {
    bytes = base64UrlToBytes(payload)
  } catch {
    throw new P2PSignalError('This P2P code is damaged. Copy the whole code and try again.')
  }
  if (compressed) {
    if (typeof DecompressionStream === 'undefined') {
      throw new P2PSignalError('This browser cannot read compressed P2P codes. Update it, or use a newer device.')
    }
    try {
      bytes = await pipeBytes(bytes, new DecompressionStream('deflate-raw'))
    } catch {
      throw new P2PSignalError('This P2P code is damaged. Copy the whole code and try again.')
    }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    throw new P2PSignalError('This P2P code is damaged. Copy the whole code and try again.')
  }
  const record = parsed as { t?: unknown; s?: unknown; r?: unknown }
  if (!record || typeof record !== 'object' || (record.t !== 'o' && record.t !== 'a')) {
    throw new P2PSignalError('This P2P code is not a connection invite or reply.')
  }
  if (typeof record.s !== 'string' || !record.s.startsWith('v=0') || !record.s.includes('m=application')) {
    throw new P2PSignalError('This P2P code does not contain a valid connection description.')
  }
  return {
    type: record.t === 'o' ? 'offer' : 'answer',
    sdp: record.s,
    ...(record.t === 'a' && typeof record.r === 'string' && record.r ? { replyTo: record.r } : {}),
  }
}

/** Resolves once ICE gathering finishes (or after `timeoutMs`), so candidates are inlined in the SDP. */
export function waitForIceGathering(pc: RTCPeerConnection, timeoutMs = 2500): Promise<void> {
  if (pc.iceGatheringState === 'complete') return Promise.resolve()
  return new Promise<void>((resolve) => {
    let done = false
    const finish = () => {
      if (done) return
      done = true
      clearTimeout(timer)
      pc.removeEventListener('icegatheringstatechange', onState)
      pc.removeEventListener('icecandidate', onCandidate)
      resolve()
    }
    const onState = () => {
      if (pc.iceGatheringState === 'complete') finish()
    }
    const onCandidate = (event: Event) => {
      if (!(event as RTCPeerConnectionIceEvent).candidate) finish()
    }
    const timer = setTimeout(finish, timeoutMs)
    pc.addEventListener('icegatheringstatechange', onState)
    pc.addEventListener('icecandidate', onCandidate)
  })
}

/* ------------------------------------------------------------------------------------------------
 * Framing (chunking + reassembly)
 * ---------------------------------------------------------------------------------------------- */

export interface ChunkFrame {
  __chunk: string
  index: number
  total: number
  data: string
}

let chunkCounter = 0
function nextChunkId(): string {
  chunkCounter = (chunkCounter + 1) % 1_000_000
  return `${Date.now().toString(36)}-${chunkCounter.toString(36)}-${Math.random().toString(36).slice(2, 7)}`
}

/** Serializes a message into one or more DataChannel frames, each at most ~`chunkSize` chars of payload. */
export function frameMessage(message: CollabMessage, chunkSize = P2P_CHUNK_SIZE): string[] {
  const json = JSON.stringify(message)
  if (json.length <= chunkSize) return [json]
  const id = nextChunkId()
  const total = Math.ceil(json.length / chunkSize)
  const frames: string[] = []
  for (let index = 0; index < total; index++) {
    const frame: ChunkFrame = { __chunk: id, index, total, data: json.slice(index * chunkSize, (index + 1) * chunkSize) }
    frames.push(JSON.stringify(frame))
  }
  return frames
}

/** Reassembles chunk frames back into complete messages. */
export class ChunkAssembler {
  private partials = new Map<string, { parts: (string | undefined)[]; received: number; at: number }>()

  /** Returns the complete parsed message, or null while waiting for more chunks / on malformed input. */
  push(raw: string, now = Date.now()): CollabMessage | null {
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      return null
    }
    if (!parsed || typeof parsed !== 'object') return null
    const frame = parsed as Partial<ChunkFrame>
    if (typeof frame.__chunk !== 'string') {
      return isCollabMessage(parsed) ? parsed : null
    }
    this.sweep(now)
    const { __chunk: id, index, total, data } = frame
    if (
      typeof index !== 'number' ||
      typeof total !== 'number' ||
      typeof data !== 'string' ||
      !Number.isInteger(index) ||
      !Number.isInteger(total) ||
      total < 1 ||
      total > MAX_CHUNK_TOTAL ||
      index < 0 ||
      index >= total
    ) {
      return null
    }
    let entry = this.partials.get(id)
    if (!entry) {
      entry = { parts: new Array(total), received: 0, at: now }
      this.partials.set(id, entry)
    }
    if (entry.parts.length !== total) return null
    if (entry.parts[index] === undefined) {
      entry.parts[index] = data
      entry.received++
    }
    entry.at = now
    if (entry.received < total) return null
    this.partials.delete(id)
    try {
      const message = JSON.parse(entry.parts.join(''))
      return isCollabMessage(message) ? message : null
    } catch {
      return null
    }
  }

  get pendingCount(): number {
    return this.partials.size
  }

  private sweep(now: number) {
    for (const [id, entry] of this.partials) {
      if (now - entry.at > PARTIAL_CHUNK_TTL_MS) this.partials.delete(id)
    }
  }
}

function isCollabMessage(value: unknown): value is CollabMessage {
  if (!value || typeof value !== 'object') return false
  const msg = value as { type?: unknown; peer?: unknown; peerId?: unknown }
  switch (msg.type) {
    case 'hello':
    case 'presence':
      return isPeer(msg.peer)
    case 'snapshot':
    case 'delta':
    case 'leave':
      return typeof msg.peerId === 'string'
    default:
      return false
  }
}

function isPeer(value: unknown): value is CollabPeer {
  if (!value || typeof value !== 'object') return false
  const peer = value as Partial<CollabPeer>
  return typeof peer.peerId === 'string' && typeof peer.name === 'string' && typeof peer.color === 'string'
}

/* ------------------------------------------------------------------------------------------------
 * Transport
 * ---------------------------------------------------------------------------------------------- */

export interface P2PSelf {
  peerId: string
  name: string
  color: string
}

export interface WebRtcP2PTransportOptions {
  /** Inject a peer connection factory (tests). Defaults to `new RTCPeerConnection(config)`. */
  createPeerConnection?: (config: RTCConfiguration) => RTCPeerConnection
  /** Called when the channel opens to capture the freshest snapshot; falls back to the initial one. */
  getSnapshot?: () => DocumentSnapshot
  chunkSize?: number
  iceTimeoutMs?: number
}

type Listener<T extends unknown[]> = (...args: T) => void

class Emitter<T extends unknown[]> {
  private handlers = new Set<Listener<T>>()
  on(handler: Listener<T>): () => void {
    this.handlers.add(handler)
    return () => {
      this.handlers.delete(handler)
    }
  }
  emit(...args: T) {
    for (const handler of [...this.handlers]) {
      try {
        handler(...args)
      } catch (error) {
        console.error('[markr p2p] listener failed', error)
      }
    }
  }
  clear() {
    this.handlers.clear()
  }
}

export class WebRtcP2PTransport implements CollabTransport {
  private _mode: CollabMode = 'offline-queued'
  private _state: P2PState = 'idle'
  private _detail = ''
  private _localCode = ''
  private connectTimer: ReturnType<typeof setTimeout> | null = null
  private pc: RTCPeerConnection | null = null
  private channel: RTCDataChannel | null = null
  private role: 'host' | 'guest' | null = null
  private initialSnapshot: DocumentSnapshot | null = null
  private latestSnapshot: DocumentSnapshot | null = null
  private queuedDeltas: CollabMessage[] = []
  /** True once offline deltas overflowed and were folded into `latestSnapshot`. */
  private overflowed = false
  private outbox: string[] = []
  private assembler = new ChunkAssembler()
  private peers = new Map<string, CollabPeer>()
  private readonly chunkSize: number
  private readonly iceTimeoutMs: number

  private deltaEvents = new Emitter<[string, StoreDelta]>()
  private snapshotEvents = new Emitter<[string, DocumentSnapshot]>()
  private peersEvents = new Emitter<[CollabPeer[]]>()
  private modeEvents = new Emitter<[CollabMode]>()
  private stateEvents = new Emitter<[P2PState, string | undefined]>()

  constructor(
    readonly self: P2PSelf,
    private readonly options: WebRtcP2PTransportOptions = {}
  ) {
    this.chunkSize = Math.max(256, options.chunkSize ?? P2P_CHUNK_SIZE)
    this.iceTimeoutMs = options.iceTimeoutMs ?? 2500
  }

  get mode(): CollabMode {
    return this._mode
  }
  get state(): P2PState {
    return this._state
  }
  get stateDetail(): string {
    return this._detail
  }
  /** The most recent invite (host) or reply (guest) code generated on this device. */
  get localCode(): string {
    return this._localCode
  }
  get queuedDeltaCount(): number {
    return this.queuedDeltas.length
  }
  get isOpen(): boolean {
    return this.channel?.readyState === 'open'
  }

  /* ----- Host ----- */

  async createOffer(initialSnapshot: DocumentSnapshot): Promise<string> {
    try {
      this.resetConnection()
      this.role = 'host'
      this.initialSnapshot = initialSnapshot
      const pc = this.openPeerConnection()
      this.attachChannel(pc.createDataChannel(P2P_CHANNEL_LABEL, { ordered: true }))
      const offer = await pc.createOffer()
      await pc.setLocalDescription(offer)
      await waitForIceGathering(pc, this.iceTimeoutMs)
      const code = await encodeSignal(pc.localDescription ?? offer)
      this._localCode = code
      this.setState('waiting-answer')
      return code
    } catch (error) {
      throw this.fail(error, 'Could not create a P2P invite on this device.')
    }
  }

  async acceptAnswer(answerCode: string): Promise<void> {
    const pc = this.pc
    if (!pc || this.role !== 'host') {
      throw this.fail(null, 'Create a P2P invite before pasting a reply code.')
    }
    let answer: DecodedSignal
    try {
      answer = await decodeSignal(answerCode)
    } catch (error) {
      // Bad paste: surface the message but keep the invite usable.
      throw this.softError(error)
    }
    if (answer.type !== 'answer') {
      throw this.softError(new P2PSignalError('That is an invite code. Paste the reply code from the other device.'))
    }
    // Reply generated for an older invite (e.g. "New invite" was pressed after the guest scanned):
    // browsers accept it silently and then never connect, so catch it here with a clear message.
    const inviteId = inviteIdFromSdp(pc.localDescription?.sdp)
    if (answer.replyTo && inviteId && answer.replyTo !== inviteId) {
      throw this.softError(
        new P2PSignalError(
          'This reply is for an older invite. On the other device, scan the invite shown here now to get a fresh reply.'
        )
      )
    }
    // A reply is already applied (scanned twice, or Connect pressed while connecting).
    if (pc.remoteDescription?.type === 'answer') {
      // Same reply again (browsers re-serialize SDP, so compare its ICE identity, not raw text).
      if (inviteIdFromSdp(pc.remoteDescription.sdp) === inviteIdFromSdp(answer.sdp)) return
      throw this.softError(
        new P2PSignalError('Already connecting to a device with this invite. Create a new invite to pair another device.')
      )
    }
    if (pc.signalingState && pc.signalingState !== 'have-local-offer') {
      throw this.fail(null, 'This invite is no longer active. Create a new invite and try again.')
    }
    try {
      await pc.setRemoteDescription({ type: 'answer', sdp: answer.sdp })
    } catch (error) {
      throw this.fail(error, 'This reply code could not be used. Create a new invite and try again.')
    }
    if (this.pc === pc && !this.isOpen) {
      this.setState('connecting')
      this.startConnectTimer(pc)
    }
  }

  private startConnectTimer(pc: RTCPeerConnection) {
    this.clearConnectTimer()
    this.connectTimer = setTimeout(() => {
      this.connectTimer = null
      if (this.pc !== pc || this.isOpen) return
      this.fail(
        null,
        "Couldn't reach the other device: a live link needs both on one network or hotspot. With no network at all, use the No Network tab to send by camera or AirDrop / Quick Share."
      )
    }, P2P_CONNECT_TIMEOUT_MS)
  }

  private clearConnectTimer() {
    if (this.connectTimer) {
      clearTimeout(this.connectTimer)
      this.connectTimer = null
    }
  }

  /* ----- Guest ----- */

  async acceptOffer(offerCode: string, initialSnapshot: DocumentSnapshot): Promise<string> {
    let offer: DecodedSignal
    try {
      offer = await decodeSignal(offerCode)
    } catch (error) {
      throw this.softError(error)
    }
    if (offer.type !== 'offer') {
      throw this.softError(new P2PSignalError('That is a reply code. Paste the invite code from the host device.'))
    }
    try {
      this.resetConnection()
      this.role = 'guest'
      this.initialSnapshot = initialSnapshot
      const pc = this.openPeerConnection()
      pc.ondatachannel = (event) => {
        if (this.pc !== pc) return
        if (event.channel.label !== P2P_CHANNEL_LABEL) return
        this.attachChannel(event.channel)
      }
      await pc.setRemoteDescription({ type: 'offer', sdp: offer.sdp })
      const answer = await pc.createAnswer()
      await pc.setLocalDescription(answer)
      await waitForIceGathering(pc, this.iceTimeoutMs)
      const code = await encodeSignal(pc.localDescription ?? answer, { replyTo: inviteIdFromSdp(offer.sdp) })
      this._localCode = code
      if (!this.isOpen) this.setState('waiting-host')
      return code
    } catch (error) {
      throw this.fail(error, 'Could not read this invite. Ask the host to create a new one.')
    }
  }

  /* ----- CollabTransport ----- */

  sendDelta(delta: StoreDelta, snapshot?: DocumentSnapshot): void {
    if (snapshot) this.latestSnapshot = snapshot
    const message: CollabMessage = { type: 'delta', peerId: this.self.peerId, delta, ts: Date.now() }
    if (this.isOpen) {
      this.send(message)
      return
    }
    this.queuedDeltas.push(message)
    if (this.queuedDeltas.length > MAX_QUEUED_DELTAS) {
      // Too many offline edits to replay one by one: rely on the latest snapshot instead.
      // Snapshot merges are additive, so removals are kept as a compact tombstone delta.
      const removed = new Set<string>()
      for (const queued of this.queuedDeltas) {
        if (queued.type === 'delta') for (const id of queued.delta.removed) removed.add(id)
      }
      this.queuedDeltas = removed.size
        ? [{ type: 'delta', peerId: this.self.peerId, delta: { added: [], updated: [], removed: [...removed] }, ts: Date.now() }]
        : []
      this.overflowed = true
    }
  }

  sendPresence(peer: CollabPeer): void {
    if (!this.isOpen) return
    this.send({ type: 'presence', peer })
  }

  onRemoteDelta(handler: (peerId: string, delta: StoreDelta) => void): () => void {
    return this.deltaEvents.on(handler)
  }
  onRemoteSnapshot(handler: (peerId: string, snapshot: DocumentSnapshot) => void): () => void {
    return this.snapshotEvents.on(handler)
  }
  onPeersChange(handler: (peers: CollabPeer[]) => void): () => void {
    return this.peersEvents.on(handler)
  }
  onModeChange(handler: (mode: CollabMode) => void): () => void {
    return this.modeEvents.on(handler)
  }
  onConnectionStateChange(handler: (state: P2PState, detail?: string) => void): () => void {
    return this.stateEvents.on(handler)
  }

  getPeers(): CollabPeer[] {
    return [...this.peers.values()]
  }

  disconnect(): void {
    if (this.isOpen) {
      try {
        this.channel?.send(JSON.stringify({ type: 'leave', peerId: this.self.peerId } satisfies CollabMessage))
      } catch {
        /* Channel may already be closing. */
      }
    }
    this.resetConnection()
    this.queuedDeltas = []
    this.overflowed = false
    this._localCode = ''
    this.setState('closed')
  }

  /* ----- Internals ----- */

  private openPeerConnection(): RTCPeerConnection {
    const config: RTCConfiguration = { iceServers: [] }
    let pc: RTCPeerConnection
    if (this.options.createPeerConnection) {
      pc = this.options.createPeerConnection(config)
    } else {
      if (typeof RTCPeerConnection === 'undefined') {
        throw new P2PSignalError('This browser does not support direct device-to-device connections (WebRTC).')
      }
      pc = new RTCPeerConnection(config)
    }
    this.pc = pc
    pc.onconnectionstatechange = () => {
      if (this.pc !== pc) return
      const state = pc.connectionState
      if (state === 'failed') {
        this.setMode('offline-queued')
        this.fail(null, 'Direct connection failed. Make sure both devices are on the same Wi-Fi or hotspot.')
      } else if (state === 'closed' && this._state === 'connected') {
        this.setMode('offline-queued')
        this.setState('closed', 'The other device disconnected.')
      }
    }
    return pc
  }

  private attachChannel(channel: RTCDataChannel) {
    this.channel = channel
    try {
      channel.bufferedAmountLowThreshold = SEND_LOW_WATER
    } catch {
      /* Not supported everywhere. */
    }
    channel.onopen = () => {
      if (this.channel !== channel) return
      this.handleOpen()
    }
    channel.onclose = () => {
      if (this.channel !== channel) return
      this.handleClose()
    }
    channel.onerror = () => {
      if (this.channel !== channel) return
      if (this._state !== 'connected') this.fail(null, 'The direct connection could not be opened.')
    }
    channel.onmessage = (event: MessageEvent) => {
      if (this.channel !== channel) return
      if (typeof event.data !== 'string') return
      const message = this.assembler.push(event.data)
      if (message) this.dispatch(message)
    }
    channel.onbufferedamountlow = () => {
      if (this.channel === channel) this.pump()
    }
    if (channel.readyState === 'open') this.handleOpen()
  }

  private handleOpen() {
    this.clearConnectTimer()
    this.setMode('p2p')
    this.setState('connected')
    this.send({
      type: 'hello',
      peer: { peerId: this.self.peerId, name: this.self.name, color: this.self.color, updatedAt: Date.now() },
    })
    let snapshot: DocumentSnapshot | null = null
    try {
      snapshot = this.options.getSnapshot?.() ?? null
    } catch {
      snapshot = null
    }
    if (!snapshot) snapshot = this.overflowed ? (this.latestSnapshot ?? this.initialSnapshot) : this.initialSnapshot
    if (snapshot) this.send({ type: 'snapshot', peerId: this.self.peerId, snapshot })
    const queued = this.queuedDeltas
    this.queuedDeltas = []
    this.overflowed = false
    for (const message of queued) this.send(message)
  }

  private handleClose() {
    this.channel = null
    this.outbox = []
    this.setMode('offline-queued')
    if (this.peers.size) {
      this.peers.clear()
      this.peersEvents.emit([])
    }
    if (this._state === 'connected' || this._state === 'waiting-answer' || this._state === 'waiting-host') {
      this.setState('closed', 'The direct connection closed.')
    }
  }

  private dispatch(message: CollabMessage) {
    switch (message.type) {
      case 'hello':
      case 'presence': {
        if (message.peer.peerId === this.self.peerId) return
        const existing = this.peers.get(message.peer.peerId)
        this.peers.set(message.peer.peerId, {
          ...existing,
          ...message.peer,
          updatedAt: typeof message.peer.updatedAt === 'number' ? message.peer.updatedAt : Date.now(),
        })
        this.peersEvents.emit(this.getPeers())
        return
      }
      case 'snapshot':
        if (message.peerId === this.self.peerId || !message.snapshot) return
        this.snapshotEvents.emit(message.peerId, message.snapshot)
        return
      case 'delta':
        if (message.peerId === this.self.peerId || !message.delta) return
        this.deltaEvents.emit(message.peerId, message.delta)
        return
      case 'leave':
        if (this.peers.delete(message.peerId)) this.peersEvents.emit(this.getPeers())
        this.setMode('offline-queued')
        this.setState('closed', 'The other device left the session.')
        return
    }
  }

  private send(message: CollabMessage) {
    this.outbox.push(...frameMessage(message, this.chunkSize))
    this.pump()
  }

  /** Writes queued frames while respecting the channel's send buffer (prevents send() throwing on big snapshots). */
  private pump() {
    const channel = this.channel
    if (!channel || channel.readyState !== 'open') return
    while (this.outbox.length) {
      if (channel.bufferedAmount > SEND_HIGH_WATER) return
      const frame = this.outbox[0]
      try {
        channel.send(frame)
      } catch (error) {
        console.warn('[markr p2p] send failed', error)
        return
      }
      this.outbox.shift()
    }
  }

  private resetConnection() {
    this.clearConnectTimer()
    const channel = this.channel
    const pc = this.pc
    this.channel = null
    this.pc = null
    this.role = null
    this.outbox = []
    this.assembler = new ChunkAssembler()
    if (channel) {
      channel.onopen = channel.onclose = channel.onerror = channel.onmessage = channel.onbufferedamountlow = null
      try {
        channel.close()
      } catch {
        /* ignore */
      }
    }
    if (pc) {
      pc.onconnectionstatechange = null
      pc.ondatachannel = null
      try {
        pc.close()
      } catch {
        /* ignore */
      }
    }
    if (this.peers.size) {
      this.peers.clear()
      this.peersEvents.emit([])
    }
    this.setMode('offline-queued')
  }

  private setMode(mode: CollabMode) {
    if (this._mode === mode) return
    this._mode = mode
    this.modeEvents.emit(mode)
  }

  private setState(state: P2PState, detail?: string) {
    if (this._state === state && this._detail === (detail ?? '')) return
    this._state = state
    this._detail = detail ?? ''
    this.stateEvents.emit(state, detail)
  }

  /** Puts the transport in the error state and returns an Error carrying a user-friendly message. */
  private fail(error: unknown, fallback: string): Error {
    const message = error instanceof P2PSignalError ? error.message : fallback
    if (error && !(error instanceof P2PSignalError)) console.warn('[markr p2p]', error)
    this.setState('error', message)
    return error instanceof P2PSignalError ? error : new Error(message)
  }

  /** Reports a bad pasted code without tearing down the pending connection. */
  private softError(error: unknown): Error {
    const message = error instanceof Error ? error.message : 'That code could not be read.'
    this.stateEvents.emit(this._state, message)
    return error instanceof Error ? error : new Error(message)
  }
}
