import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createServer } from 'node:http'
import { clearMemoryCollabRooms, handleCollab, normalizeRoomId } from './collab.mjs'

test('normalizeRoomId cleans room codes and rejects invalid inputs', () => {
  assert.equal(normalizeRoomId(' phys-42 '), 'PHYS-42')
  assert.equal(normalizeRoomId('ab'), '')
  assert.equal(normalizeRoomId('../../../etc'), '')
})

test('LAN memory hub syncs joins, deltas, presence, and leave across two peers', async () => {
  clearMemoryCollabRooms()
  const env = { CHALK_DEV: 'true', CHALK_COLLAB_MODE: 'memory' }
  const server = createServer((req, res) => handleCollab(req, res, env))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}/api/collab`

  const post = async (body) => {
    const res = await fetch(base, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    return { status: res.status, body: await res.json() }
  }

  try {
    // Peer A creates/joins room with initial snapshot
    const joinA = await post({
      action: 'join',
      roomId: 'PHYS-99',
      peerId: 'peer_alpha',
      name: 'Ada',
      color: '#2563eb',
      snapshot: { records: [{ id: 'shape:1', typeName: 'shape' }], ts: 1000 },
    })
    assert.equal(joinA.status, 200)
    assert.equal(joinA.body.mode, 'lan')
    assert.equal(joinA.body.peers.length, 1)

    // Peer B joins same room and receives Peer A's snapshot
    const joinB = await post({
      action: 'join',
      roomId: 'PHYS-99',
      peerId: 'peer_beta',
      name: 'Alan',
      color: '#d97706',
    })
    assert.equal(joinB.status, 200)
    assert.equal(joinB.body.snapshot.records.length, 1)
    assert.equal(joinB.body.peers.length, 2)

    // Peer A pushes a delta stroke
    const pushA = await post({
      action: 'push',
      roomId: 'PHYS-99',
      peerId: 'peer_alpha',
      opIds: ['peer_alpha_1', 'peer_alpha_2'],
      delta: { added: [{ id: 'shape:2', typeName: 'shape' }], updated: [], removed: [] },
    })
    assert.equal(pushA.status, 200)
    assert.equal(pushA.body.seq, 1)

    // Peer A updates cursor presence
    const presA = await post({
      action: 'presence',
      roomId: 'PHYS-99',
      peerId: 'peer_alpha',
      name: 'Ada',
      color: '#2563eb',
      pageId: 'page:page',
      x: 420,
      y: 310,
    })
    assert.equal(presA.status, 200)

    // Peer B polls since=0 -> receives Peer A's delta (excluding its own) and cursor presence
    const pollB = await (await fetch(`${base}?room=PHYS-99&since=0&peer=peer_beta`)).json()
    assert.equal(pollB.ops.length, 1)
    assert.equal(pollB.ops[0].peerId, 'peer_alpha')
    // Batched relay ops carry every coalesced op id so P2P-delivered ink is never re-applied stale.
    assert.deepEqual(pollB.ops[0].opIds, ['peer_alpha_1', 'peer_alpha_2'])
    assert.equal(pollB.ops[0].delta.added[0].id, 'shape:2')
    const peerAState = pollB.peers.find((p) => p.peerId === 'peer_alpha')
    assert.equal(peerAState.x, 420)
    assert.equal(peerAState.y, 310)

    // Peer A polls since=0 -> does not echo its own op back
    const pollA = await (await fetch(`${base}?room=PHYS-99&since=0&peer=peer_alpha`)).json()
    assert.equal(pollA.ops.length, 0)

    // Peer B leaves -> only Peer A remains
    const leaveB = await post({ action: 'leave', roomId: 'PHYS-99', peerId: 'peer_beta' })
    assert.equal(leaveB.status, 200)
    assert.equal(leaveB.body.peers.length, 1)

    // Rejects invalid room code cleanly
    const bad = await post({ action: 'join', roomId: 'x', peerId: 'peer_alpha' })
    assert.equal(bad.status, 400)
  } finally {
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
  }
})
