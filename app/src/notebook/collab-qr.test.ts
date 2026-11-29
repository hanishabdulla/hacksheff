import assert from 'node:assert/strict'
import { test } from 'node:test'
import { encodeSignal } from '../collab/p2pWebRtc'
import { classifyScannedText } from '../collab/QrScanner'

const SDP = [
  'v=0',
  'o=- 4611 2 IN IP4 127.0.0.1',
  's=-',
  't=0 0',
  'a=group:BUNDLE 0',
  'm=application 9 UDP/DTLS/SCTP webrtc-datachannel',
  'c=IN IP4 0.0.0.0',
  'a=ice-ufrag:abcd',
  'a=ice-pwd:abcdefghijklmnopqrstuvwx',
  'a=fingerprint:sha-256 AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99',
  'a=setup:actpass',
  'a=mid:0',
  'a=sctp-port:5000',
  '',
].join('\r\n')

test('scanned room invite links and bare codes route to the live room', async () => {
  assert.deepEqual(await classifyScannedText('https://markr.cydev.cfd/?room=ABC-123'), { kind: 'room', code: 'ABC-123' })
  assert.deepEqual(await classifyScannedText('http://192.168.1.20:4173/?room=xyz-987'), { kind: 'room', code: 'XYZ-987' })
  assert.deepEqual(await classifyScannedText('  qrt-4k2 '), { kind: 'room', code: 'QRT-4K2' })
})

test('scanned P2P codes are told apart as invite (offer) or reply (answer)', async () => {
  const offer = await encodeSignal({ type: 'offer', sdp: SDP })
  const answer = await encodeSignal({ type: 'answer', sdp: SDP })
  assert.equal((await classifyScannedText(offer))?.kind, 'p2p-offer')
  assert.equal((await classifyScannedText(answer))?.kind, 'p2p-answer')
  // Line breaks from long QR payloads are tolerated.
  assert.equal((await classifyScannedText(offer.slice(0, 40) + '\n' + offer.slice(40)))?.code, offer)
})

test('foreign QR codes are rejected instead of joining a random room', async () => {
  assert.equal(await classifyScannedText('https://example.com/menu'), null)
  assert.equal(await classifyScannedText('WIFI:S:Venue;T:WPA;P:secret;;'), null)
  assert.equal(await classifyScannedText('hello'), null)
  assert.equal(await classifyScannedText('MARKR-P2P-1:not-valid'), null)
  assert.equal(await classifyScannedText(''), null)
})

/* ---------------- QR beam (camera-only transfer, no network) ---------------- */

import { BeamAssembler, decodeBeamPayload, encodeBeam, BEAM_MAX_ASSET_SRC_CHARS } from '../collab/qrBeam'
import type { TLRecord } from 'tldraw'

function drawShape(i: number): TLRecord {
  const points = Array.from({ length: 60 }, (_, k) => ({ x: i * 10 + k * 1.7, y: Math.sin(k / 5) * 40 + i, z: 0.5 }))
  return {
    id: `shape:s${i}`,
    typeName: 'shape',
    type: 'draw',
    parentId: 'page:page',
    x: i * 3,
    y: i * 5,
    rotation: 0,
    index: `a${i}`,
    props: { segments: [{ type: 'free', points }], color: 'black', size: 'm', isComplete: true },
    meta: {},
  } as unknown as TLRecord
}

test('a notebook beams across shuffled, duplicated QR frames and decodes intact', async () => {
  const records = [
    { id: 'page:page', typeName: 'page', name: 'Page 1', index: 'a1', meta: {} } as unknown as TLRecord,
    ...Array.from({ length: 40 }, (_, i) => drawShape(i)),
  ]
  const beam = await encodeBeam({ records, ts: 123 }, 300)
  assert.ok(beam.frames.length > 3, 'multi-frame beam')
  assert.ok(beam.frames.every((f) => f.length < 340))

  // Camera sees frames out of order, with repeats (the sender loops).
  const order = [...beam.frames.keys()].reverse()
  const seen = [...order.slice(0, 2), ...order, ...order.slice(0, 3)]
  const assembler = new BeamAssembler()
  let done: string | null = null
  for (const i of seen) {
    const step = assembler.push(beam.frames[i])
    if (step?.status === 'complete') {
      done = step.payload
      break
    }
  }
  assert.ok(done, 'beam completes')
  const decoded = await decodeBeamPayload(done!)
  assert.equal(decoded.ts, 123)
  assert.deepEqual(decoded.records, records)
})

test('a restarted beam resets collection; oversized images are left out', async () => {
  const big = {
    id: 'asset:big',
    typeName: 'asset',
    type: 'image',
    props: { src: 'data:image/png;base64,' + 'A'.repeat(BEAM_MAX_ASSET_SRC_CHARS + 10) },
    meta: {},
  } as unknown as TLRecord
  const beamA = await encodeBeam({ records: [drawShape(1), big], ts: 1 }, 50)
  assert.equal(beamA.skippedAssets, 1)
  const beamB = await encodeBeam({ records: [drawShape(2)], ts: 2 }, 50)
  const assembler = new BeamAssembler()
  assembler.push(beamA.frames[0])
  const step = assembler.push(beamB.frames[0])
  assert.equal(step?.status === 'progress' && step.received, 1, 'switching beams starts over')
  assert.equal(assembler.push('MKB1:bad'), null)
  assert.equal(assembler.push('https://example.com'), null)
  await assert.rejects(encodeBeam({ records: [], ts: 0 }), /nothing on this notebook/)
})
