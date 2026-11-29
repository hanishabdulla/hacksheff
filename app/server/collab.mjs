import { createDatabasePool, databaseConfig } from './database.mjs'
import { HttpError, failure, json, readJson, requestDeadline, sameOrigin } from './security.mjs'

const ROOM_ID_RE = /^[A-Z0-9-]{4,24}$/
const PEER_ID_RE = /^[a-zA-Z0-9_-]{4,64}$/
const MAX_BODY_BYTES = 2 * 1024 * 1024 // 2 MiB for snapshots containing embedded drawings
const PRESENCE_TTL_MS = 20_000
const MAX_OPS_PER_ROOM = 400

// In-memory LAN fallback hub (used automatically when TIGER_DATABASE_URL is unavailable or offline!).
const memoryRooms = new Map()
const sseSubscribers = new Map() // roomId -> Set<{ peerId, res }>

let sharedPool = null
let schemaReadyPromise = null

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS collab_rooms (
  room_id text PRIMARY KEY,
  title text NOT NULL DEFAULT 'Shared notebook',
  snapshot jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS collab_ops (
  seq bigserial PRIMARY KEY,
  room_id text NOT NULL REFERENCES collab_rooms(room_id) ON DELETE CASCADE,
  peer_id text NOT NULL,
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS collab_ops_room_seq_idx ON collab_ops (room_id, seq);
CREATE TABLE IF NOT EXISTS collab_presence (
  room_id text NOT NULL REFERENCES collab_rooms(room_id) ON DELETE CASCADE,
  peer_id text NOT NULL,
  name text NOT NULL,
  color text NOT NULL,
  page_id text,
  x double precision,
  y double precision,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (room_id, peer_id)
);
`

export function normalizeRoomId(raw) {
  const value = String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9-]/g, '')
  return ROOM_ID_RE.test(value) ? value : ''
}

function normalizePeerId(raw) {
  const value = String(raw || '').trim()
  return PEER_ID_RE.test(value) ? value : ''
}

function normalizeName(raw) {
  const value = String(raw || 'Guest')
    .trim()
    .slice(0, 40)
  return value || 'Guest'
}

function normalizeColor(raw) {
  const value = String(raw || '#465675').trim()
  return /^#[0-9a-fA-F]{6}$/.test(value) ? value : '#465675'
}

function getMemoryRoom(roomId) {
  let room = memoryRooms.get(roomId)
  if (!room) {
    room = {
      roomId,
      title: 'Shared notebook',
      snapshot: null,
      seq: 0,
      ops: [],
      peers: new Map(),
      updatedAt: Date.now(),
    }
    memoryRooms.set(roomId, room)
  }
  return room
}

function activeMemoryPeers(room) {
  const cutoff = Date.now() - PRESENCE_TTL_MS
  const result = []
  for (const [peerId, peer] of room.peers) {
    if (peer.updatedAt < cutoff) {
      room.peers.delete(peerId)
    } else {
      result.push(peer)
    }
  }
  return result
}

function broadcastSse(roomId, eventName, payload, excludePeerId = '') {
  const listeners = sseSubscribers.get(roomId)
  if (!listeners || listeners.size === 0) return
  const frame = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`
  for (const sub of listeners) {
    if (excludePeerId && sub.peerId === excludePeerId) continue
    try {
      if (!sub.res.writableEnded && !sub.res.destroyed) sub.res.write(frame)
    } catch {
      listeners.delete(sub)
    }
  }
}

async function getReadyPool(env) {
  if (env.CHALK_COLLAB_MODE === 'memory') return null
  const cfg = databaseConfig(env.TIGER_DATABASE_URL)
  if (typeof cfg === 'string') return null
  try {
    if (!sharedPool) sharedPool = createDatabasePool(env)
    if (!schemaReadyPromise) {
      schemaReadyPromise = sharedPool.query(SCHEMA_SQL).catch((err) => {
        schemaReadyPromise = null
        throw err
      })
    }
    await schemaReadyPromise
    return sharedPool
  } catch {
    // Off-grid or DB unreachable -> gracefully fall back to local LAN memory hub!
    return null
  }
}

async function handlePostgresAction(pool, action, body) {
  const { roomId, peerId } = body
  if (action === 'join') {
    const title = String(body.title || 'Shared notebook').slice(0, 80)
    const name = normalizeName(body.name)
    const color = normalizeColor(body.color)
    await pool.query(
      `INSERT INTO collab_rooms (room_id, title, snapshot, updated_at)
       VALUES ($1, $2, $3::jsonb, now())
       ON CONFLICT (room_id) DO UPDATE
       SET snapshot = COALESCE(collab_rooms.snapshot, EXCLUDED.snapshot),
           updated_at = now()`,
      [roomId, title, body.snapshot ? JSON.stringify(body.snapshot) : null]
    )
    await pool.query(
      `INSERT INTO collab_presence (room_id, peer_id, name, color, updated_at)
       VALUES ($1, $2, $3, $4, now())
       ON CONFLICT (room_id, peer_id) DO UPDATE
       SET name = EXCLUDED.name, color = EXCLUDED.color, updated_at = now()`,
      [roomId, peerId, name, color]
    )
    const roomRes = await pool.query(
      `SELECT title, snapshot FROM collab_rooms WHERE room_id = $1`,
      [roomId]
    )
    const seqRes = await pool.query(
      `SELECT COALESCE(MAX(seq), 0)::bigint AS seq FROM collab_ops WHERE room_id = $1`,
      [roomId]
    )
    const peersRes = await pool.query(
      `SELECT peer_id AS "peerId", name, color, page_id AS "pageId", x, y,
              (EXTRACT(EPOCH FROM updated_at) * 1000)::bigint AS "updatedAt"
       FROM collab_presence
       WHERE room_id = $1 AND updated_at > now() - interval '20 seconds'`,
      [roomId]
    )
    const peers = peersRes.rows.map((p) => ({ ...p, updatedAt: Number(p.updatedAt) }))
    broadcastSse(roomId, 'peers', { peers }, peerId)
    return {
      roomId,
      mode: 'cloud',
      title: roomRes.rows[0]?.title || title,
      snapshot: roomRes.rows[0]?.snapshot || null,
      seq: Number(seqRes.rows[0]?.seq || 0),
      peers,
    }
  }

  if (action === 'push') {
    const delta = body.delta
    if (!delta || typeof delta !== 'object') throw new HttpError(400, 'Missing delta payload.')
    await pool.query(
      `INSERT INTO collab_rooms (room_id, snapshot, updated_at)
       VALUES ($1, $2::jsonb, now())
       ON CONFLICT (room_id) DO UPDATE
       SET snapshot = COALESCE($2::jsonb, collab_rooms.snapshot),
           updated_at = now()`,
      [roomId, body.snapshot ? JSON.stringify(body.snapshot) : null]
    )
    const inserted = await pool.query(
      `INSERT INTO collab_ops (room_id, peer_id, payload)
       VALUES ($1, $2, $3::jsonb)
       RETURNING seq`,
      [roomId, peerId, JSON.stringify(delta)]
    )
    const seq = Number(inserted.rows[0].seq)
    // Trim very old ops in background so rooms stay fast.
    void pool
      .query(
        `DELETE FROM collab_ops WHERE room_id = $1 AND seq <= $2`,
        [roomId, Math.max(0, seq - MAX_OPS_PER_ROOM)]
      )
      .catch(() => {})
    broadcastSse(roomId, 'delta', { seq, peerId, delta }, peerId)
    return { roomId, mode: 'cloud', seq }
  }

  if (action === 'presence') {
    const name = normalizeName(body.name)
    const color = normalizeColor(body.color)
    const pageId = typeof body.pageId === 'string' ? body.pageId.slice(0, 80) : null
    const x = typeof body.x === 'number' && Number.isFinite(body.x) ? body.x : null
    const y = typeof body.y === 'number' && Number.isFinite(body.y) ? body.y : null
    await pool.query(
      `INSERT INTO collab_rooms (room_id, updated_at) VALUES ($1, now()) ON CONFLICT (room_id) DO NOTHING`,
      [roomId]
    )
    await pool.query(
      `INSERT INTO collab_presence (room_id, peer_id, name, color, page_id, x, y, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, now())
       ON CONFLICT (room_id, peer_id) DO UPDATE
       SET name = EXCLUDED.name, color = EXCLUDED.color, page_id = EXCLUDED.page_id,
           x = EXCLUDED.x, y = EXCLUDED.y, updated_at = now()`,
      [roomId, peerId, name, color, pageId, x, y]
    )
    const peersRes = await pool.query(
      `SELECT peer_id AS "peerId", name, color, page_id AS "pageId", x, y,
              (EXTRACT(EPOCH FROM updated_at) * 1000)::bigint AS "updatedAt"
       FROM collab_presence
       WHERE room_id = $1 AND updated_at > now() - interval '20 seconds'`,
      [roomId]
    )
    const peers = peersRes.rows.map((p) => ({ ...p, updatedAt: Number(p.updatedAt) }))
    broadcastSse(roomId, 'peers', { peers }, peerId)
    return { roomId, mode: 'cloud', peers }
  }

  if (action === 'leave') {
    await pool.query(`DELETE FROM collab_presence WHERE room_id = $1 AND peer_id = $2`, [
      roomId,
      peerId,
    ])
    const peersRes = await pool.query(
      `SELECT peer_id AS "peerId", name, color, page_id AS "pageId", x, y,
              (EXTRACT(EPOCH FROM updated_at) * 1000)::bigint AS "updatedAt"
       FROM collab_presence
       WHERE room_id = $1 AND updated_at > now() - interval '20 seconds'`,
      [roomId]
    )
    const peers = peersRes.rows.map((p) => ({ ...p, updatedAt: Number(p.updatedAt) }))
    broadcastSse(roomId, 'peers', { peers }, peerId)
    return { ok: true, mode: 'cloud', peers }
  }

  throw new HttpError(400, 'Unknown collaboration action.')
}

function handleMemoryAction(action, body) {
  const { roomId, peerId } = body
  const room = getMemoryRoom(roomId)

  if (action === 'join') {
    if (body.title) room.title = String(body.title).slice(0, 80)
    if (!room.snapshot && body.snapshot) room.snapshot = body.snapshot
    room.peers.set(peerId, {
      peerId,
      name: normalizeName(body.name),
      color: normalizeColor(body.color),
      pageId: null,
      x: null,
      y: null,
      updatedAt: Date.now(),
    })
    room.updatedAt = Date.now()
    const peers = activeMemoryPeers(room)
    broadcastSse(roomId, 'peers', { peers }, peerId)
    return {
      roomId,
      mode: 'lan',
      title: room.title,
      snapshot: room.snapshot,
      seq: room.seq,
      peers,
    }
  }

  if (action === 'push') {
    const delta = body.delta
    if (!delta || typeof delta !== 'object') throw new HttpError(400, 'Missing delta payload.')
    room.seq += 1
    if (body.snapshot) room.snapshot = body.snapshot
    room.ops.push({ seq: room.seq, peerId, delta })
    if (room.ops.length > MAX_OPS_PER_ROOM) {
      room.ops.splice(0, room.ops.length - MAX_OPS_PER_ROOM)
    }
    room.updatedAt = Date.now()
    broadcastSse(roomId, 'delta', { seq: room.seq, peerId, delta }, peerId)
    return { roomId, mode: 'lan', seq: room.seq }
  }

  if (action === 'presence') {
    room.peers.set(peerId, {
      peerId,
      name: normalizeName(body.name),
      color: normalizeColor(body.color),
      pageId: typeof body.pageId === 'string' ? body.pageId.slice(0, 80) : null,
      x: typeof body.x === 'number' && Number.isFinite(body.x) ? body.x : null,
      y: typeof body.y === 'number' && Number.isFinite(body.y) ? body.y : null,
      updatedAt: Date.now(),
    })
    const peers = activeMemoryPeers(room)
    broadcastSse(roomId, 'peers', { peers }, peerId)
    return { roomId, mode: 'lan', peers }
  }

  if (action === 'leave') {
    room.peers.delete(peerId)
    const peers = activeMemoryPeers(room)
    broadcastSse(roomId, 'peers', { peers }, peerId)
    return { ok: true, mode: 'lan', peers }
  }

  throw new HttpError(400, 'Unknown collaboration action.')
}

export function clearMemoryCollabRooms() {
  memoryRooms.clear()
  sseSubscribers.clear()
}

export async function handleCollab(req, res, env = process.env) {
  res.setHeader('Cache-Control', 'no-store')
  let deadline
  try {
    sameOrigin(req, env)
    const url = new URL(req.url, 'http://localhost')

    if (req.method === 'GET') {
      const roomId = normalizeRoomId(url.searchParams.get('room'))
      const peerId = normalizePeerId(url.searchParams.get('peer'))
      if (!roomId) throw new HttpError(400, 'Invalid room code.')

      // Instant SSE push on long-lived local Node / LAN servers!
      if (url.searchParams.get('stream') === '1' && !env.VERCEL && !env.AWS_LAMBDA_FUNCTION_NAME) {
        res.statusCode = 200
        res.setHeader('Content-Type', 'text/event-stream')
        res.setHeader('Cache-Control', 'no-cache, no-transform')
        res.setHeader('Connection', 'keep-alive')
        res.write(`event: ready\ndata: ${JSON.stringify({ roomId })}\n\n`)
        let set = sseSubscribers.get(roomId)
        if (!set) {
          set = new Set()
          sseSubscribers.set(roomId, set)
        }
        const entry = { peerId, res }
        set.add(entry)
        const keepalive = setInterval(() => {
          if (!res.writableEnded && !res.destroyed) res.write(': ping\n\n')
        }, 15000)
        const cleanup = () => {
          clearInterval(keepalive)
          set.delete(entry)
          if (set.size === 0) sseSubscribers.delete(roomId)
        }
        req.on('close', cleanup)
        res.on('close', cleanup)
        return
      }

      const since = Math.max(0, Number(url.searchParams.get('since') || 0) || 0)
      const pool = await getReadyPool(env)
      if (pool) {
        const opsRes = await pool.query(
          `SELECT seq, peer_id AS "peerId", payload AS delta
           FROM collab_ops
           WHERE room_id = $1 AND seq > $2
           ORDER BY seq ASC
           LIMIT 100`,
          [roomId, since]
        )
        const peersRes = await pool.query(
          `SELECT peer_id AS "peerId", name, color, page_id AS "pageId", x, y,
                  (EXTRACT(EPOCH FROM updated_at) * 1000)::bigint AS "updatedAt"
           FROM collab_presence
           WHERE room_id = $1 AND updated_at > now() - interval '20 seconds'`,
          [roomId]
        )
        const ops = opsRes.rows
          .map((row) => ({ seq: Number(row.seq), peerId: row.peerId, delta: row.delta }))
          .filter((row) => !peerId || row.peerId !== peerId)
        const latestSeq = opsRes.rows.length
          ? Number(opsRes.rows[opsRes.rows.length - 1].seq)
          : since
        json(res, 200, {
          roomId,
          mode: 'cloud',
          seq: latestSeq,
          ops,
          peers: peersRes.rows.map((p) => ({ ...p, updatedAt: Number(p.updatedAt) })),
        })
        return
      }

      const room = getMemoryRoom(roomId)
      const ops = room.ops.filter((op) => op.seq > since && (!peerId || op.peerId !== peerId))
      json(res, 200, {
        roomId,
        mode: 'lan',
        seq: room.seq,
        ops,
        peers: activeMemoryPeers(room),
      })
      return
    }

    if (req.method === 'POST') {
      deadline = requestDeadline(req, res, 15000)
      const body = await readJson(req, MAX_BODY_BYTES, deadline.signal)
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        throw new HttpError(400, 'Invalid collaboration payload.')
      }
      const roomId = normalizeRoomId(body.roomId)
      const peerId = normalizePeerId(body.peerId)
      const action = String(body.action || '')
      if (!roomId) throw new HttpError(400, 'Room code must be 4–24 letters, numbers, or dashes.')
      if (!peerId) throw new HttpError(400, 'Invalid peer identifier.')

      const normalized = { ...body, roomId, peerId }
      const pool = await getReadyPool(env)
      const result = pool
        ? await handlePostgresAction(pool, action, normalized)
        : handleMemoryAction(action, normalized)
      json(res, 200, result)
      return
    }

    throw new HttpError(405, 'Use GET or POST.')
  } catch (error) {
    failure(res, error)
  } finally {
    deadline?.dispose()
  }
}
