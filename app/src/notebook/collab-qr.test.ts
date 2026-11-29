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
