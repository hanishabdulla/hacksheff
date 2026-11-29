import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Editor, TLRecord } from 'tldraw'
import {
  ChunkAssembler,
  P2P_CHANNEL_LABEL,
  SIGNAL_PREFIX_COMPRESSED,
  SIGNAL_PREFIX_PLAIN,
  WebRtcP2PTransport,
  compactSdp,
  decodeSignal,
  encodeSignal,
  frameMessage,
  waitForIceGathering,
  type P2PState,
} from '../collab/p2pWebRtc'
import {
  applyRemoteDelta,
  mergeRemoteSnapshot,
  type CollabMessage,
  type CollabPeer,
  type DocumentSnapshot,
  type StoreDelta,
} from '../collab/protocol'

/* ------------------------------------------------------------------------------------------------
 * Fixtures
 * ---------------------------------------------------------------------------------------------- */

function sampleSdp(id: string, type: 'offer' | 'answer' = 'offer'): string {
  return [
    'v=0',
    `o=- ${id} 2 IN IP4 127.0.0.1`,
    's=-',
    't=0 0',
    'a=group:BUNDLE 0',
    'a=extmap-allow-mixed',
    'a=msid-semantic: WMS',
    'm=application 9 UDP/DTLS/SCTP webrtc-datachannel',
    'c=IN IP4 0.0.0.0',
    `a=candidate:1 1 udp 2122260223 ${id}.local 54321 typ host generation 0 network-id 1`,
    'a=candidate:2 1 tcp 1518280447 192.168.1.20 9 typ host tcptype active generation 0 network-id 1',
    `a=ice-ufrag:${id}`,
    'a=ice-pwd:abcdefghijklmnopqrstuvwx',
    'a=ice-options:trickle',
    'a=fingerprint:sha-256 AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99',
    `a=setup:${type === 'offer' ? 'actpass' : 'active'}`,
    'a=mid:0',
    'a=sctp-port:5000',
    'a=max-message-size:262144',
    '',
  ].join('\r\n')
}

const MAX_FRAME_BYTES = 64 * 1024

class MockDataChannel {
  readyState: RTCDataChannelState = 'connecting'
  bufferedAmount = 0
  bufferedAmountLowThreshold = 0
  remote: MockDataChannel | null = null
  sent: string[] = []
  onopen: ((ev: Event) => void) | null = null
  onclose: ((ev: Event) => void) | null = null
  onerror: ((ev: Event) => void) | null = null
  onmessage: ((ev: MessageEvent) => void) | null = null
  onbufferedamountlow: ((ev: Event) => void) | null = null
  constructor(readonly label: string) {}
  send(data: string) {
    if (this.readyState !== 'open') throw new Error('InvalidStateError: channel not open')
    if (Buffer.byteLength(data, 'utf8') > MAX_FRAME_BYTES) throw new Error('OperationError: message too large')
    this.sent.push(data)
    const remote = this.remote
    setTimeout(() => {
      if (remote && remote.readyState === 'open') remote.onmessage?.({ data } as MessageEvent)
    }, 0)
  }
  open() {
    this.readyState = 'open'
    this.onopen?.(new Event('open'))
  }
  close() {
    if (this.readyState === 'closed') return
    this.readyState = 'closed'
    this.onclose?.(new Event('close'))
    const remote = this.remote
    this.remote = null
    if (remote && remote.readyState !== 'closed') {
      remote.remote = null
      setTimeout(() => remote.close(), 0)
    }
  }
}

const registry = new Map<string, MockPeerConnection>()
let pcCounter = 0

class MockPeerConnection extends EventTarget {
  readonly id = `peer${++pcCounter}x`
  iceGatheringState: RTCIceGatheringState = 'new'
  connectionState: RTCPeerConnectionState = 'new'
  localDescription: RTCSessionDescriptionInit | null = null
  remoteDescription: RTCSessionDescriptionInit | null = null
  channel: MockDataChannel | null = null
  ondatachannel: ((ev: RTCDataChannelEvent) => void) | null = null
  onconnectionstatechange: ((ev: Event) => void) | null = null
  constructor(readonly config: RTCConfiguration) {
    super()
    registry.set(this.id, this)
  }
  createDataChannel(label: string) {
    this.channel = new MockDataChannel(label)
    return this.channel as unknown as RTCDataChannel
  }
  async createOffer() {
    return { type: 'offer' as const, sdp: sampleSdp(this.id, 'offer') }
  }
  async createAnswer() {
    return { type: 'answer' as const, sdp: sampleSdp(this.id, 'answer') }
  }
  async setLocalDescription(desc: RTCSessionDescriptionInit) {
    this.localDescription = desc
    this.iceGatheringState = 'gathering'
    setTimeout(() => {
      this.iceGatheringState = 'complete'
      this.dispatchEvent(new Event('icegatheringstatechange'))
    }, 5)
  }
  async setRemoteDescription(desc: RTCSessionDescriptionInit) {
    this.remoteDescription = desc
    if (desc.type !== 'answer') return
    // Host received the answer: wire the channel pair and open both ends.
    const remoteId = /o=- (\S+) /.exec(desc.sdp ?? '')?.[1]
    const guest = remoteId ? registry.get(remoteId) : undefined
    if (!guest || !this.channel) throw new Error('unknown answer')
    const hostChannel = this.channel
    const guestChannel = new MockDataChannel(hostChannel.label)
    hostChannel.remote = guestChannel
    guestChannel.remote = hostChannel
    setTimeout(() => {
      this.connectionState = guest.connectionState = 'connected'
      guest.ondatachannel?.({ channel: guestChannel as unknown as RTCDataChannel } as RTCDataChannelEvent)
      guestChannel.open()
      hostChannel.open()
    }, 0)
  }
  close() {
    this.connectionState = 'closed'
    this.channel?.close()
    registry.delete(this.id)
  }
}

const createPeerConnection = (config: RTCConfiguration) => new MockPeerConnection(config) as unknown as RTCPeerConnection

function snapshotOf(records: TLRecord[]): DocumentSnapshot {
  return { records, ts: Date.now() }
}

function shape(id: string, parentId = 'page:page', extra: Record<string, unknown> = {}): TLRecord {
  return {
    id: `shape:${id}`,
    typeName: 'shape',
    type: 'draw',
    parentId,
    x: 0,
    y: 0,
    rotation: 0,
    index: 'a1',
    props: {},
    meta: {},
    ...extra,
  } as unknown as TLRecord
}

function page(id: string): TLRecord {
  return { id, typeName: 'page', name: id, index: 'a1', meta: {} } as unknown as TLRecord
}

const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms))

async function until(check: () => boolean, label: string, timeoutMs = 1500) {
  const start = Date.now()
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error(`timed out waiting for ${label}`)
    await tick(2)
  }
}

/** Minimal in-memory stand-in for the parts of a tldraw Editor the merge helpers touch. */
function mockEditor(initial: TLRecord[], currentPageId = 'page:page') {
  const records = new Map<string, TLRecord>(initial.map((r) => [String(r.id), r]))
  let remoteDepth = 0
  const editor = {
    store: {
      put(list: TLRecord[]) {
        for (const r of list) {
          if ((r as { bad?: boolean }).bad) throw new Error('validation failed')
        }
        for (const r of list) records.set(String(r.id), r)
      },
      remove(ids: string[]) {
        for (const id of ids) records.delete(id)
      },
      has(id: string) {
        return records.has(id)
      },
      allRecords() {
        return [...records.values()]
      },
      mergeRemoteChanges(fn: () => void) {
        remoteDepth++
        try {
          fn()
        } finally {
          remoteDepth--
        }
      },
    },
    getPages() {
      return [...records.values()].filter((r) => r.typeName === 'page')
    },
    getCurrentPageId() {
      return currentPageId
    },
  }
  return { editor: editor as unknown as Editor, records, isRemote: () => remoteDepth > 0 }
}

/* ------------------------------------------------------------------------------------------------
 * Signal encoding
 * ---------------------------------------------------------------------------------------------- */

test('compactSdp drops redundant lines but keeps ICE + DTLS essentials', () => {
  const compact = compactSdp(sampleSdp('abcd1234'))
  assert.ok(!compact.includes('a=extmap-allow-mixed'))
  assert.ok(!compact.includes('a=msid-semantic'))
  assert.ok(!compact.includes('a=ice-options'))
  assert.ok(!compact.includes(' tcp '))
  for (const keep of ['a=ice-ufrag', 'a=ice-pwd', 'a=fingerprint', 'a=setup', 'a=mid:0', 'a=sctp-port', 'udp 2122260223']) {
    assert.ok(compact.includes(keep), `keeps ${keep}`)
  }
  assert.ok(compact.endsWith('\r\n'))
})

test('encodeSignal/decodeSignal round-trips with deflate-raw compression', async () => {
  assert.equal(typeof CompressionStream, 'function', 'Node provides CompressionStream')
  const sdp = sampleSdp('roundtrip1', 'offer')
  const code = await encodeSignal({ type: 'offer', sdp })
  assert.ok(code.startsWith(SIGNAL_PREFIX_COMPRESSED), code.slice(0, 20))
  assert.match(code.slice(SIGNAL_PREFIX_COMPRESSED.length), /^[A-Za-z0-9_-]+$/)
  const plain = await encodeSignal({ type: 'offer', sdp }, { compress: false })
  assert.ok(code.length < plain.length, 'compressed code is shorter')

  const decoded = await decodeSignal(code)
  assert.equal(decoded.type, 'offer')
  assert.equal(decoded.sdp, compactSdp(sdp))

  // Tolerates whitespace / line breaks and surrounding chat text.
  const wrapped = `Here you go: ${code.slice(0, 30)}\n  ${code.slice(30)} \n`
  assert.deepEqual(await decodeSignal(wrapped), decoded)
})

test('encodeSignal falls back to plain base64url JSON without CompressionStream', async () => {
  const original = globalThis.CompressionStream
  // @ts-expect-error simulate an older browser
  delete globalThis.CompressionStream
  try {
    const code = await encodeSignal({ type: 'answer', sdp: sampleSdp('fallback1', 'answer') })
    assert.ok(code.startsWith(SIGNAL_PREFIX_PLAIN))
    const decoded = await decodeSignal(code)
    assert.equal(decoded.type, 'answer')
    assert.ok(decoded.sdp?.includes('a=setup:active'))
  } finally {
    globalThis.CompressionStream = original
  }
  const forced = await encodeSignal({ type: 'offer', sdp: sampleSdp('forced1') }, { compress: false })
  assert.ok(forced.startsWith(SIGNAL_PREFIX_PLAIN))
  assert.equal((await decodeSignal(forced)).type, 'offer')
})

test('decodeSignal rejects bad prefixes and corrupt payloads with friendly errors', async () => {
  await assert.rejects(decodeSignal(''), /Paste a markr P2P code/)
  await assert.rejects(decodeSignal('hello world'), /not a markr P2P code/)
  await assert.rejects(decodeSignal('MARKR-P2P-9:abcdefghijklmnopqrstuvwxyz'), /incompatible version/)
  await assert.rejects(decodeSignal('MARKR-P2P-1:abc'), /incomplete/)
  await assert.rejects(decodeSignal('MARKR-P2P-1:' + 'A'.repeat(64)), /damaged/)
  const valid = await encodeSignal({ type: 'offer', sdp: sampleSdp('corrupt1') })
  await assert.rejects(decodeSignal(valid.slice(0, valid.length - 20)), /damaged/)
  const notJson = 'MARKR-P2P-0:' + Buffer.from('this is not json at all!').toString('base64url')
  await assert.rejects(decodeSignal(notJson), /damaged/)
  const wrongShape = 'MARKR-P2P-0:' + Buffer.from(JSON.stringify({ t: 'x', s: 'v=0' })).toString('base64url')
  await assert.rejects(decodeSignal(wrongShape), /not a connection invite or reply/)
  const badSdp = 'MARKR-P2P-0:' + Buffer.from(JSON.stringify({ t: 'o', s: 'nonsense sdp' })).toString('base64url')
  await assert.rejects(decodeSignal(badSdp), /valid connection description/)
})

test('waitForIceGathering resolves on completion and on timeout', async () => {
  const pc = new MockPeerConnection({ iceServers: [] })
  await pc.setLocalDescription({ type: 'offer', sdp: sampleSdp(pc.id) })
  await waitForIceGathering(pc as unknown as RTCPeerConnection, 1000)
  assert.equal(pc.iceGatheringState, 'complete')

  const stuck = new MockPeerConnection({ iceServers: [] })
  stuck.iceGatheringState = 'gathering'
  const start = Date.now()
  await waitForIceGathering(stuck as unknown as RTCPeerConnection, 30)
  assert.ok(Date.now() - start >= 25)
  stuck.close()
  pc.close()
})

/* ------------------------------------------------------------------------------------------------
 * Framing
 * ---------------------------------------------------------------------------------------------- */

test('frameMessage chunks large snapshots and ChunkAssembler reassembles them in any order', () => {
  const big = 'x'.repeat(50_000) + '✏️ü'.repeat(2000)
  const message: CollabMessage = {
    type: 'snapshot',
    peerId: 'host',
    snapshot: snapshotOf([shape('big', 'page:page', { props: { blob: big } })]),
  }
  const frames = frameMessage(message, 14 * 1024)
  assert.ok(frames.length > 3)
  for (const frame of frames) assert.ok(Buffer.byteLength(frame) < 64 * 1024)
  const ids = new Set(frames.map((f) => JSON.parse(f).__chunk))
  assert.equal(ids.size, 1)

  const assembler = new ChunkAssembler()
  const shuffled = [...frames].reverse()
  for (const frame of shuffled.slice(0, -1)) assert.equal(assembler.push(frame), null)
  assert.equal(assembler.pendingCount, 1)
  // Duplicate frames are ignored.
  assert.equal(assembler.push(shuffled[0]), null)
  const result = assembler.push(shuffled[shuffled.length - 1])
  assert.deepEqual(result, message)
  assert.equal(assembler.pendingCount, 0)

  // Small messages pass straight through.
  const small: CollabMessage = { type: 'leave', peerId: 'p' }
  assert.deepEqual(frameMessage(small), [JSON.stringify(small)])
  assert.deepEqual(assembler.push(JSON.stringify(small)), small)
})

test('ChunkAssembler ignores malformed frames and expires stale partials', () => {
  const assembler = new ChunkAssembler()
  assert.equal(assembler.push('not json'), null)
  assert.equal(assembler.push(JSON.stringify({ type: 'unknown' })), null)
  assert.equal(assembler.push(JSON.stringify({ __chunk: 'a', index: 5, total: 2, data: 'x' })), null)
  assert.equal(assembler.push(JSON.stringify({ __chunk: 'a', index: 0, total: 0, data: 'x' })), null)
  assert.equal(assembler.push(JSON.stringify({ __chunk: 'a', index: 0, total: 1e9, data: 'x' })), null)
  assert.equal(assembler.pendingCount, 0)
  assert.equal(assembler.push(JSON.stringify({ __chunk: 'b', index: 0, total: 2, data: '{"ty' }), 1_000), null)
  assert.equal(assembler.pendingCount, 1)
  assert.equal(assembler.push(JSON.stringify({ __chunk: 'c', index: 0, total: 2, data: '{' }), 100_000), null)
  assert.equal(assembler.pendingCount, 1, 'stale partial "b" was swept')
})

/* ------------------------------------------------------------------------------------------------
 * Transport
 * ---------------------------------------------------------------------------------------------- */

function makePair(hostSnapshot: DocumentSnapshot, guestSnapshot: DocumentSnapshot, chunkSize?: number) {
  const host = new WebRtcP2PTransport(
    { peerId: 'host-1', name: 'Ada', color: '#2563eb' },
    { createPeerConnection, iceTimeoutMs: 200, chunkSize }
  )
  const guest = new WebRtcP2PTransport(
    { peerId: 'guest-1', name: 'Grace', color: '#d97706' },
    { createPeerConnection, iceTimeoutMs: 200, chunkSize }
  )
  return { host, guest, hostSnapshot, guestSnapshot }
}

test('host/guest handshake opens a DataChannel with zero ICE servers and exchanges hello + snapshots', async () => {
  const { host, guest } = makePair(snapshotOf([shape('host-ink')]), snapshotOf([shape('guest-ink')]))
  const hostStates: P2PState[] = []
  const guestStates: P2PState[] = []
  host.onConnectionStateChange((s) => hostStates.push(s))
  guest.onConnectionStateChange((s) => guestStates.push(s))
  const hostModes: string[] = []
  host.onModeChange((m) => hostModes.push(m))
  const hostGot: DocumentSnapshot[] = []
  const guestGot: DocumentSnapshot[] = []
  host.onRemoteSnapshot((_, s) => hostGot.push(s))
  guest.onRemoteSnapshot((_, s) => guestGot.push(s))
  let hostPeers: CollabPeer[] = []
  host.onPeersChange((p) => (hostPeers = p))

  assert.equal(host.mode, 'offline-queued')
  const offer = await host.createOffer(snapshotOf([shape('host-ink')]))
  assert.ok(offer.startsWith('MARKR-P2P-'))
  assert.equal(host.state, 'waiting-answer')
  assert.equal(host.localCode, offer)

  await assert.rejects(guest.acceptOffer('garbage', snapshotOf([])), /not a markr P2P code/)
  const answer = await guest.acceptOffer(offer, snapshotOf([shape('guest-ink')]))
  assert.equal(guest.state, 'waiting-host')
  await assert.rejects(host.acceptAnswer(offer), /invite code/)
  assert.equal(host.state, 'waiting-answer', 'bad paste keeps the invite alive')

  await host.acceptAnswer(answer)
  await until(() => host.state === 'connected' && guest.state === 'connected', 'both connected')
  await until(() => hostGot.length === 1 && guestGot.length === 1, 'snapshots exchanged')

  assert.equal(host.mode, 'p2p')
  assert.equal(guest.mode, 'p2p')
  assert.deepEqual(hostModes, ['p2p'])
  assert.ok(hostStates.includes('waiting-answer') && hostStates.at(-1) === 'connected')
  assert.ok(guestStates.includes('waiting-host') && guestStates.at(-1) === 'connected')
  assert.equal(String(hostGot[0].records[0].id), 'shape:guest-ink')
  assert.equal(String(guestGot[0].records[0].id), 'shape:host-ink')
  assert.equal(hostPeers.length, 1)
  assert.equal(hostPeers[0].name, 'Grace')

  for (const pc of registry.values()) assert.deepEqual(pc.config.iceServers, [])

  // Presence + leave.
  let guestPeers: CollabPeer[] = []
  guest.onPeersChange((p) => (guestPeers = p))
  host.sendPresence({ peerId: 'host-1', name: 'Ada', color: '#2563eb', pageId: 'page:page', x: 10, y: 20, updatedAt: Date.now() })
  await until(() => guestPeers.some((p) => p.x === 10), 'presence delivered')

  host.disconnect()
  assert.equal(host.state, 'closed')
  assert.equal(host.mode, 'offline-queued')
  await until(() => guest.state === 'closed', 'guest sees leave')
  assert.equal(guest.mode, 'offline-queued')
  assert.equal(guest.getPeers().length, 0)
  guest.disconnect()
})

test('deltas sent before the channel opens are queued and flushed in order on open', async () => {
  const { host, guest } = makePair(snapshotOf([]), snapshotOf([]))
  const received: StoreDelta[] = []
  guest.onRemoteDelta((peerId, delta) => {
    assert.equal(peerId, 'host-1')
    received.push(delta)
  })
  const offer = await host.createOffer(snapshotOf([]))
  host.sendDelta({ added: [shape('a')], updated: [], removed: [] })
  host.sendDelta({ added: [], updated: [shape('a', 'page:page', { x: 5 })], removed: [] })
  host.sendDelta({ added: [], updated: [], removed: ['shape:old'] })
  host.sendPresence({ peerId: 'host-1', name: 'Ada', color: '#000', updatedAt: Date.now() }) // dropped while closed
  assert.equal(host.queuedDeltaCount, 3)

  const answer = await guest.acceptOffer(offer, snapshotOf([]))
  await host.acceptAnswer(answer)
  await until(() => received.length === 3, 'queued deltas flushed')
  assert.equal(host.queuedDeltaCount, 0)
  assert.equal(String(received[0].added[0].id), 'shape:a')
  assert.equal((received[1].updated[0] as unknown as { x: number }).x, 5)
  assert.deepEqual(received[2].removed, ['shape:old'])

  // Once open, deltas go out immediately.
  host.sendDelta({ added: [shape('live')], updated: [], removed: [] })
  await until(() => received.length === 4, 'live delta')
  host.disconnect()
  guest.disconnect()
})

test('large snapshots are chunked over the DataChannel and reassembled on the peer', async () => {
  const image = 'data:image/png;base64,' + 'iVBORw0KGgo'.repeat(30_000) // ~330 KB
  const hostSnap = snapshotOf([
    { id: 'asset:img', typeName: 'asset', type: 'image', props: { src: image }, meta: {} } as unknown as TLRecord,
    shape('drawing', 'page:page', { props: { segments: Array.from({ length: 2000 }, (_, i) => ({ x: i, y: i * 2 })) } }),
  ])
  const { host, guest } = makePair(hostSnap, snapshotOf([]))
  const got: DocumentSnapshot[] = []
  guest.onRemoteSnapshot((_, s) => got.push(s))
  const answer = await guest.acceptOffer(await host.createOffer(hostSnap), snapshotOf([]))
  await host.acceptAnswer(answer)
  await until(() => got.length === 1, 'big snapshot reassembled', 3000)
  assert.deepEqual(got[0], hostSnap)

  const hostPc = [...registry.values()].find((pc) => pc.channel?.label === P2P_CHANNEL_LABEL)
  const frames = hostPc?.channel?.sent ?? []
  assert.ok(frames.length > 20, `expected many chunk frames, got ${frames.length}`)
  for (const frame of frames) {
    // Payload is <= 14K chars; JSON-escaping quotes can at most double ASCII, so frames stay well under 64 KB.
    assert.ok(Buffer.byteLength(frame) <= 3 * 14 * 1024 + 200, 'every frame stays under the SCTP-safe size')
    const parsed = JSON.parse(frame)
    if (parsed.__chunk) assert.ok(parsed.data.length <= 14 * 1024)
  }
  host.disconnect()
  guest.disconnect()
})

test('acceptAnswer before createOffer reports a friendly error', async () => {
  const lonely = new WebRtcP2PTransport({ peerId: 'x', name: 'X', color: '#000' }, { createPeerConnection })
  await assert.rejects(lonely.acceptAnswer('MARKR-P2P-1:whatever'), /Create a P2P invite/)
  assert.equal(lonely.state, 'error')
})

/* ------------------------------------------------------------------------------------------------
 * Non-destructive merge guarantees (protocol.ts)
 * ---------------------------------------------------------------------------------------------- */

test('mergeRemoteSnapshot keeps local offline shapes and adds remote ones', () => {
  const { editor, records } = mockEditor([page('page:page'), shape('local-offline'), shape('shared', 'page:page', { x: 1 })])
  const count = mergeRemoteSnapshot(
    editor,
    snapshotOf([
      page('page:page'),
      page('page:remote'),
      shape('remote-ink', 'page:remote'),
      shape('shared', 'page:page', { x: 99 }),
      { id: 'instance:x', typeName: 'instance' } as unknown as TLRecord, // not synced
    ])
  )
  assert.equal(count, 3, 'remote page + 2 shapes; existing page untouched')
  assert.ok(records.has('shape:local-offline'), 'local offline shape preserved')
  assert.ok(records.has('shape:remote-ink'))
  assert.ok(records.has('page:remote'))
  assert.equal((records.get('shape:shared') as unknown as { x: number }).x, 99)
  assert.ok(!records.has('instance:x'))
})

test('mergeRemoteSnapshot reparents orphaned shapes and skips invalid records without aborting', () => {
  const { editor, records } = mockEditor([page('page:page')])
  mergeRemoteSnapshot(
    editor,
    snapshotOf([shape('orphan', 'page:missing'), { ...shape('broken'), bad: true } as unknown as TLRecord, shape('ok')])
  )
  assert.equal((records.get('shape:orphan') as unknown as { parentId: string }).parentId, 'page:page')
  assert.ok(records.has('shape:ok'))
  assert.ok(!records.has('shape:broken'))
  assert.equal(mergeRemoteSnapshot(editor, snapshotOf([])), 0)
})

test('applyRemoteDelta applies adds/updates/removes but never deletes pages', () => {
  const { editor, records } = mockEditor([page('page:page'), shape('keep'), shape('gone'), shape('edit', 'page:page', { x: 0 })])
  applyRemoteDelta(editor, {
    added: [shape('new')],
    updated: [shape('edit', 'page:page', { x: 42 })],
    removed: ['shape:gone', 'page:page', 'shape:never-existed'],
  })
  assert.ok(records.has('shape:new'))
  assert.ok(records.has('shape:keep'), 'untouched local shape preserved')
  assert.ok(!records.has('shape:gone'))
  assert.ok(records.has('page:page'), 'pages are never removed remotely')
  assert.equal((records.get('shape:edit') as unknown as { x: number }).x, 42)
  // Malformed delta is ignored.
  applyRemoteDelta(editor, { added: 'nope', updated: null, removed: 5 } as unknown as StoreDelta)
  assert.equal(records.size, 4)
})

test('applying the same reply twice (double scan / Connect pressed while connecting) is harmless', async () => {
  const { host, guest } = makePair(snapshotOf([]), snapshotOf([]))
  const hostStates: P2PState[] = []
  host.onConnectionStateChange((s) => hostStates.push(s))
  const offer = await host.createOffer(snapshotOf([]))
  const answer = await guest.acceptOffer(offer, snapshotOf([]))
  await host.acceptAnswer(answer)
  assert.equal(host.state, 'connecting', 'host shows a connecting state instead of re-offering Connect')
  await host.acceptAnswer(answer) // second apply must be a no-op, not an error
  await until(() => host.state === 'connected' && guest.state === 'connected', 'both connected')
  assert.ok(!hostStates.includes('error'))
  assert.ok(hostStates.includes('connecting'))
  await host.acceptAnswer(answer) // even after connecting
  assert.equal(host.state, 'connected')
  host.disconnect()
  guest.disconnect()
})

test('a reply generated for an older invite is rejected clearly and keeps the new invite alive', async () => {
  const { host, guest } = makePair(snapshotOf([]), snapshotOf([]))
  const firstOffer = await host.createOffer(snapshotOf([]))
  const staleAnswer = await guest.acceptOffer(firstOffer, snapshotOf([]))
  const secondOffer = await host.createOffer(snapshotOf([])) // host pressed "New invite"
  assert.notEqual(firstOffer, secondOffer)
  await assert.rejects(host.acceptAnswer(staleAnswer), /older invite/)
  assert.equal(host.state, 'waiting-answer')
  const freshAnswer = await guest.acceptOffer(secondOffer, snapshotOf([]))
  await host.acceptAnswer(freshAnswer)
  await until(() => host.state === 'connected' && guest.state === 'connected', 'connected with fresh reply')
  host.disconnect()
  guest.disconnect()
})
