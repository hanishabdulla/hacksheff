import { createDatabasePool, databaseConfig } from './database.mjs'
import { HttpError, failure, json, readJson, requestDeadline, sameOrigin } from './security.mjs'

const ROOM_ID_RE = /^[A-Z0-9-]{4,24}$/
const PEER_ID_RE = /^[a-zA-Z0-9_-]{4,64}$/
const MAX_BODY_BYTES = 2 * 1024 * 1024 // 2 MiB max snapshot
const PRESENCE_TTL_MS = 20_000
const MAX_OPS_PER_ROOM = 300
const REDIS_ROOM_TTL_SEC = 60 * 60 * 6 // 6 hours in hot Redis cache

// In-memory LAN hub (zero-internet local Node / test fallback).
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

function getRedisConfig(env) {
  if (env.CHALK_COLLAB_MODE === 'memory') return null
  const url = (env.UPSTASH_REDIS_REST_URL || env.KV_REST_API_URL || '').trim().replace(/\/+$/, '')
  const token = (env.UPSTASH_REDIS_REST_TOKEN || env.KV_REST_API_TOKEN || '').trim()
  if (!url || !token) return null
  return { url, token }
}

async function redisPipeline(cfg, commands, signal) {
  const res = await fetch(`${cfg.url}/pipeline`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cfg.token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(commands),
    signal,
  })
  if (!res.ok) throw new Error(`Redis pipeline failed (${res.status})`)
  const results = await res.json()
  if (!Array.isArray(results)) throw new Error('Invalid Redis pipeline response')
  return results.map((item) => (item && typeof item === 'object' ? item.result : null))
}

function parsePeersFromRedisHash(rawHash) {
  const now = Date.now()
  const cutoff = now - PRESENCE_TTL_MS
  const peers = []
  const staleIds = []
  if (!rawHash) return { peers, staleIds }
  const entries = Array.isArray(rawHash)
    ? (() => {
        const out = []
        for (let i = 0; i < rawHash.length; i += 2) out.push([rawHash[i], rawHash[i + 1]])
        return out
      })()
    : Object.entries(rawHash)
  for (const [peerId, rawVal] of entries) {
    try {
      const peer = typeof rawVal === 'string' ? JSON.parse(rawVal) : rawVal
      if (!peer || typeof peer !== 'object' || Number(peer.updatedAt || 0) < cutoff) {
        staleIds.push(peerId)
      } else {
        peers.push(peer)
      }
    } catch {
      staleIds.push(peerId)
    }
  }
  return { peers, staleIds }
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
      signals: new Map(), // toPeerId -> Array<{ fromPeerId, signal }>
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

function broadcastSse(roomId, eventName, payload, excludePeerId = '', onlyPeerId = '') {
  const listeners = sseSubscribers.get(roomId)
  if (!listeners || listeners.size === 0) return
  const frame = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`
  for (const sub of listeners) {
    if (excludePeerId && sub.peerId === excludePeerId) continue
    if (onlyPeerId && sub.peerId !== onlyPeerId) continue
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
    return null
  }
}

/** Fire-and-forget durable snapshot checkpoint into Tiger Data PostgreSQL. */
function checkpointSnapshotToPostgres(env, roomId, title, snapshot) {
  if (!snapshot) return
  void getReadyPool(env)
    .then((pool) => {
      if (!pool) return
      return pool.query(
        `INSERT INTO collab_rooms (room_id, title, snapshot, updated_at)
         VALUES ($1, $2, $3::jsonb, now())
         ON CONFLICT (room_id) DO UPDATE
         SET title = COALESCE(NULLIF($2, ''), collab_rooms.title),
             snapshot = $3::jsonb,
             updated_at = now()`,
        [roomId, String(title || 'Shared notebook').slice(0, 80), JSON.stringify(snapshot)]
      )
    })
    .catch(() => {})
}

// Single-roundtrip atomic op append: INCR seq, ZADD op (score = seq), trim, expire.
// ARGV[1] = op JSON body *without* the leading '{' so Lua can prepend the seq field.
const PUSH_OP_LUA = `
local s = redis.call('INCR', KEYS[1])
redis.call('EXPIRE', KEYS[1], tonumber(ARGV[2]))
redis.call('ZADD', KEYS[2], s, '{"seq":' .. s .. ',' .. ARGV[1])
redis.call('ZREMRANGEBYRANK', KEYS[2], 0, -(tonumber(ARGV[3]) + 1))
redis.call('EXPIRE', KEYS[2], tonumber(ARGV[2]))
return s
`

function normalizeOpIds(body) {
  const ids = []
  if (Array.isArray(body.opIds)) {
    for (const id of body.opIds.slice(0, 200)) {
      if (typeof id === 'string' && id.length <= 80) ids.push(id)
    }
  }
  if (typeof body.opId === 'string' && body.opId.length <= 80 && !ids.includes(body.opId)) {
    ids.push(body.opId)
  }
  return ids
}

function rKey(roomId, suffix) {
  return `markr:collab:${roomId}:${suffix}`
}

async function handleRedisPost(redis, env, action, body, signal) {
  const { roomId, peerId } = body
  const opsKey = rKey(roomId, 'zops')
  const seqKey = rKey(roomId, 'seq')
  const snapKey = rKey(roomId, 'snap')
  const snapSeqKey = rKey(roomId, 'snapseq')
  const peersKey = rKey(roomId, 'peers')
  const titleKey = rKey(roomId, 'title')

  if (action === 'join') {
    const title = String(body.title || 'Shared notebook').slice(0, 80)
    const peerObj = {
      peerId,
      name: normalizeName(body.name),
      color: normalizeColor(body.color),
      pageId: null,
      x: null,
      y: null,
      updatedAt: Date.now(),
    }
    const cmds = [
      ['SETNX', titleKey, title],
      ['EXPIRE', titleKey, REDIS_ROOM_TTL_SEC],
      ['HSET', peersKey, peerId, JSON.stringify(peerObj)],
      ['EXPIRE', peersKey, REDIS_ROOM_TTL_SEC],
      ['GET', snapKey],
      ['GET', seqKey],
      ['HGETALL', peersKey],
      ['GET', titleKey],
      ['GET', snapSeqKey],
    ]
    const results = await redisPipeline(redis, cmds, signal)
    let snapshot = null
    let fromRedisSnapshot = false
    if (typeof results[4] === 'string' && results[4]) {
      try {
        snapshot = JSON.parse(results[4])
        fromRedisSnapshot = true
      } catch {
        snapshot = null
      }
    }
    // Cold Redis room? Hydrate from durable Tiger Data Postgres if present!
    if (!snapshot) {
      const pool = await getReadyPool(env)
      if (pool) {
        try {
          const pgRes = await pool.query(
            `SELECT title, snapshot FROM collab_rooms WHERE room_id = $1`,
            [roomId]
          )
          if (pgRes.rows[0]?.snapshot) {
            snapshot = pgRes.rows[0].snapshot
            void redisPipeline(
              redis,
              [
                ['SET', snapKey, JSON.stringify(snapshot), 'EX', REDIS_ROOM_TTL_SEC],
              ],
              AbortSignal.timeout(3000)
            ).catch(() => {})
          }
        } catch {
          /* Non-fatal if Postgres is unreachable */
        }
      }
    }
    if (!snapshot && body.snapshot) {
      snapshot = body.snapshot
      void redisPipeline(
        redis,
        [['SET', snapKey, JSON.stringify(snapshot), 'EX', REDIS_ROOM_TTL_SEC]],
        AbortSignal.timeout(3000)
      ).catch(() => {})
      checkpointSnapshotToPostgres(env, roomId, title, snapshot)
    }

    const latestSeq = Number(results[5] || 0)
    // Late joiners replay every op since the snapshot checkpoint (in-order puts are idempotent),
    // with a small safety margin for ops that raced the snapshot write.
    const seq = fromRedisSnapshot
      ? Math.max(0, Math.min(latestSeq, Number(results[8] || 0) - 40))
      : latestSeq
    const { peers, staleIds } = parsePeersFromRedisHash(results[6])
    if (staleIds.length) {
      void redisPipeline(redis, [['HDEL', peersKey, ...staleIds]], AbortSignal.timeout(2000)).catch(
        () => {}
      )
    }
    return {
      roomId,
      mode: 'cloud',
      title: String(results[7] || title),
      snapshot,
      seq,
      peers,
    }
  }

  if (action === 'push') {
    const delta = body.delta
    const hasDelta = delta && typeof delta === 'object'
    const hasSnap = body.snapshot && typeof body.snapshot === 'object'
    if (!hasDelta && !hasSnap) throw new HttpError(400, 'Missing delta or snapshot payload.')

    const presenceObj =
      body.presence && typeof body.presence === 'object'
        ? {
            peerId,
            name: normalizeName(body.presence.name),
            color: normalizeColor(body.presence.color),
            pageId:
              typeof body.presence.pageId === 'string' ? body.presence.pageId.slice(0, 80) : null,
            x:
              typeof body.presence.x === 'number' && Number.isFinite(body.presence.x)
                ? body.presence.x
                : null,
            y:
              typeof body.presence.y === 'number' && Number.isFinite(body.presence.y)
                ? body.presence.y
                : null,
            updatedAt: Date.now(),
          }
        : null

    if (hasDelta) {
      // One Redis roundtrip: atomic INCR + ZADD + trim (+ presence) in a single pipeline.
      const opBody = JSON.stringify({ peerId, opIds: normalizeOpIds(body), delta }).slice(1)
      const cmds = [
        [
          'EVAL',
          PUSH_OP_LUA,
          '2',
          seqKey,
          opsKey,
          opBody,
          String(REDIS_ROOM_TTL_SEC),
          String(MAX_OPS_PER_ROOM),
        ],
      ]
      if (presenceObj) cmds.push(['HSET', peersKey, peerId, JSON.stringify(presenceObj)])
      const [nextSeq] = await redisPipeline(redis, cmds, signal)
      const seq = Number(nextSeq || 0)
      if (!seq) throw new Error('Redis op append failed')
      if (hasSnap) {
        void redisPipeline(
          redis,
          [
            ['SET', snapKey, JSON.stringify(body.snapshot), 'EX', REDIS_ROOM_TTL_SEC],
            ['SET', snapSeqKey, String(seq), 'EX', REDIS_ROOM_TTL_SEC],
          ],
          AbortSignal.timeout(4000)
        ).catch(() => {})
        checkpointSnapshotToPostgres(env, roomId, body.title, body.snapshot)
      }
      return { roomId, mode: 'cloud', seq }
    }

    // Snapshot checkpoint only (debounced idle checkpoint): record which seq it covers.
    const results = await redisPipeline(
      redis,
      [
        ['GET', seqKey],
        ['SET', snapKey, JSON.stringify(body.snapshot), 'EX', REDIS_ROOM_TTL_SEC],
        ...(presenceObj ? [['HSET', peersKey, peerId, JSON.stringify(presenceObj)]] : []),
      ],
      signal
    )
    const seq = Number(results[0] || 0)
    void redisPipeline(
      redis,
      [['SET', snapSeqKey, String(seq), 'EX', REDIS_ROOM_TTL_SEC]],
      AbortSignal.timeout(3000)
    ).catch(() => {})
    checkpointSnapshotToPostgres(env, roomId, body.title, body.snapshot)
    return { roomId, mode: 'cloud', seq }
  }

  if (action === 'presence') {
    const peerObj = {
      peerId,
      name: normalizeName(body.name),
      color: normalizeColor(body.color),
      pageId: typeof body.pageId === 'string' ? body.pageId.slice(0, 80) : null,
      x: typeof body.x === 'number' && Number.isFinite(body.x) ? body.x : null,
      y: typeof body.y === 'number' && Number.isFinite(body.y) ? body.y : null,
      updatedAt: Date.now(),
    }
    const results = await redisPipeline(
      redis,
      [
        ['HSET', peersKey, peerId, JSON.stringify(peerObj)],
        ['EXPIRE', peersKey, REDIS_ROOM_TTL_SEC],
        ['HGETALL', peersKey],
      ],
      signal
    )
    const { peers } = parsePeersFromRedisHash(results[2])
    return { roomId, mode: 'cloud', peers }
  }

  if (action === 'signal') {
    const toPeerId = normalizePeerId(body.toPeerId)
    if (!toPeerId || !body.signal || typeof body.signal !== 'object') {
      throw new HttpError(400, 'Invalid signaling payload.')
    }
    const sigKey = rKey(roomId, `sig:${toPeerId}`)
    await redisPipeline(
      redis,
      [
        ['RPUSH', sigKey, JSON.stringify({ fromPeerId: peerId, signal: body.signal })],
        ['LTRIM', sigKey, -40, -1],
        ['EXPIRE', sigKey, 120],
      ],
      signal
    )
    return { ok: true, mode: 'cloud' }
  }

  if (action === 'leave') {
    const results = await redisPipeline(
      redis,
      [
        ['HDEL', peersKey, peerId],
        ['DEL', rKey(roomId, `sig:${peerId}`)],
        ['HGETALL', peersKey],
      ],
      signal
    )
    const { peers } = parsePeersFromRedisHash(results[2])
    return { ok: true, mode: 'cloud', peers }
  }

  throw new HttpError(400, 'Unknown collaboration action.')
}

async function handleRedisGet(redis, roomId, since, peerId, presenceUpdate, signal) {
  const opsKey = rKey(roomId, 'zops')
  const seqKey = rKey(roomId, 'seq')
  const peersKey = rKey(roomId, 'peers')
  const sigKey = peerId ? rKey(roomId, `sig:${peerId}`) : null

  const cmds = [
    ['GET', seqKey],
    // Only fetch ops newer than what this client has (no re-downloading old ink every poll).
    ['ZRANGEBYSCORE', opsKey, `(${since}`, '+inf', 'LIMIT', '0', '150'],
    ['HGETALL', peersKey],
  ]
  if (sigKey) {
    cmds.push(['LRANGE', sigKey, 0, -1])
    cmds.push(['DEL', sigKey])
  }
  if (presenceUpdate && peerId) {
    cmds.push(['HSET', peersKey, peerId, JSON.stringify(presenceUpdate)])
    cmds.push(['EXPIRE', peersKey, REDIS_ROOM_TTL_SEC])
  }

  const results = await redisPipeline(redis, cmds, signal)
  const latestSeq = Number(results[0] || 0)
  const rawOps = Array.isArray(results[1]) ? results[1] : []
  const ops = []
  let maxRawSeq = since
  for (const raw of rawOps) {
    try {
      const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw
      if (parsed && Number(parsed.seq) > maxRawSeq) maxRawSeq = Number(parsed.seq)
      if (parsed && parsed.seq > since && (!peerId || parsed.peerId !== peerId)) {
        ops.push(parsed)
      }
    } catch {
      /* ignore malformed entry */
    }
  }
  const { peers } = parsePeersFromRedisHash(results[2])
  const signals = []
  if (sigKey && Array.isArray(results[3])) {
    for (const raw of results[3]) {
      try {
        const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw
        if (parsed && parsed.fromPeerId && parsed.signal) signals.push(parsed)
      } catch {
        /* ignore */
      }
    }
  }
  // If we hit the page limit, only advance to the last op we returned so the next poll continues.
  const lastReturned = rawOps.length >= 150 ? maxRawSeq : latestSeq
  return {
    roomId,
    mode: 'cloud',
    seq: Math.max(since, lastReturned),
    ops,
    peers,
    ...(signals.length ? { signals } : {}),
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
    const [roomRes, seqRes, peersRes] = await Promise.all([
      pool.query(`SELECT title, snapshot FROM collab_rooms WHERE room_id = $1`, [roomId]),
      pool.query(`SELECT COALESCE(MAX(seq), 0)::bigint AS seq FROM collab_ops WHERE room_id = $1`, [
        roomId,
      ]),
      pool.query(
        `SELECT peer_id AS "peerId", name, color, page_id AS "pageId", x, y,
                (EXTRACT(EPOCH FROM updated_at) * 1000)::bigint AS "updatedAt"
         FROM collab_presence
         WHERE room_id = $1 AND updated_at > now() - interval '20 seconds'`,
        [roomId]
      ),
    ])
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
    const hasDelta = delta && typeof delta === 'object'
    const hasSnap = body.snapshot && typeof body.snapshot === 'object'
    if (!hasDelta && !hasSnap) throw new HttpError(400, 'Missing delta payload.')
    if (hasSnap) {
      await pool.query(
        `INSERT INTO collab_rooms (room_id, snapshot, updated_at)
         VALUES ($1, $2::jsonb, now())
         ON CONFLICT (room_id) DO UPDATE
         SET snapshot = $2::jsonb, updated_at = now()`,
        [roomId, JSON.stringify(body.snapshot)]
      )
    }
    let seq = 0
    if (hasDelta) {
      const inserted = await pool.query(
        `WITH r AS (
           INSERT INTO collab_rooms (room_id, updated_at) VALUES ($1, now())
           ON CONFLICT (room_id) DO NOTHING
         )
         INSERT INTO collab_ops (room_id, peer_id, payload)
         VALUES ($1, $2, $3::jsonb)
         RETURNING seq`,
        [roomId, peerId, JSON.stringify(delta)]
      )
      seq = Number(inserted.rows[0].seq)
      if (seq % 25 === 0) {
        void pool
          .query(`DELETE FROM collab_ops WHERE room_id = $1 AND seq <= $2`, [
            roomId,
            Math.max(0, seq - MAX_OPS_PER_ROOM),
          ])
          .catch(() => {})
      }
      broadcastSse(roomId, 'delta', { seq, peerId, opIds: normalizeOpIds(body), delta }, peerId)
    }
    return { roomId, mode: 'cloud', seq }
  }

  if (action === 'presence') {
    const name = normalizeName(body.name)
    const color = normalizeColor(body.color)
    const pageId = typeof body.pageId === 'string' ? body.pageId.slice(0, 80) : null
    const x = typeof body.x === 'number' && Number.isFinite(body.x) ? body.x : null
    const y = typeof body.y === 'number' && Number.isFinite(body.y) ? body.y : null
    const peersRes = await pool.query(
      `WITH r AS (
         INSERT INTO collab_rooms (room_id, updated_at) VALUES ($1, now())
         ON CONFLICT (room_id) DO NOTHING
       ),
       u AS (
         INSERT INTO collab_presence (room_id, peer_id, name, color, page_id, x, y, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, now())
         ON CONFLICT (room_id, peer_id) DO UPDATE
         SET name = EXCLUDED.name, color = EXCLUDED.color, page_id = EXCLUDED.page_id,
             x = EXCLUDED.x, y = EXCLUDED.y, updated_at = now()
       )
       SELECT peer_id AS "peerId", name, color, page_id AS "pageId", x, y,
              (EXTRACT(EPOCH FROM updated_at) * 1000)::bigint AS "updatedAt"
       FROM collab_presence
       WHERE room_id = $1 AND updated_at > now() - interval '20 seconds'`,
      [roomId, peerId, name, color, pageId, x, y]
    )
    const peers = peersRes.rows.map((p) => ({ ...p, updatedAt: Number(p.updatedAt) }))
    broadcastSse(roomId, 'peers', { peers }, peerId)
    return { roomId, mode: 'cloud', peers }
  }

  if (action === 'signal') {
    // Store ephemeral WebRTC signals in memory on single-node servers.
    const toPeerId = normalizePeerId(body.toPeerId)
    if (!toPeerId || !body.signal || typeof body.signal !== 'object') {
      throw new HttpError(400, 'Invalid signaling payload.')
    }
    const room = getMemoryRoom(roomId)
    let list = room.signals.get(toPeerId)
    if (!list) {
      list = []
      room.signals.set(toPeerId, list)
    }
    list.push({ fromPeerId: peerId, signal: body.signal })
    if (list.length > 40) list.splice(0, list.length - 40)
    broadcastSse(roomId, 'signal', { fromPeerId: peerId, signal: body.signal }, '', toPeerId)
    return { ok: true, mode: 'cloud' }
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
    const hasDelta = delta && typeof delta === 'object'
    const hasSnap = body.snapshot && typeof body.snapshot === 'object'
    if (!hasDelta && !hasSnap) throw new HttpError(400, 'Missing delta payload.')
    if (hasSnap) room.snapshot = body.snapshot
    if (hasDelta) {
      room.seq += 1
      room.ops.push({ seq: room.seq, peerId, opIds: normalizeOpIds(body), delta })
      if (room.ops.length > MAX_OPS_PER_ROOM) {
        room.ops.splice(0, room.ops.length - MAX_OPS_PER_ROOM)
      }
      broadcastSse(
        roomId,
        'delta',
        { seq: room.seq, peerId, opIds: normalizeOpIds(body), delta },
        peerId
      )
    }
    room.updatedAt = Date.now()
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

  if (action === 'signal') {
    const toPeerId = normalizePeerId(body.toPeerId)
    if (!toPeerId || !body.signal || typeof body.signal !== 'object') {
      throw new HttpError(400, 'Invalid signaling payload.')
    }
    let list = room.signals.get(toPeerId)
    if (!list) {
      list = []
      room.signals.set(toPeerId, list)
    }
    list.push({ fromPeerId: peerId, signal: body.signal })
    if (list.length > 40) list.splice(0, list.length - 40)
    broadcastSse(roomId, 'signal', { fromPeerId: peerId, signal: body.signal }, '', toPeerId)
    return { ok: true, mode: 'lan' }
  }

  if (action === 'leave') {
    room.peers.delete(peerId)
    room.signals.delete(peerId)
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
      const presenceParam = url.searchParams.get('p')
      let presenceUpdate = null
      if (presenceParam && peerId) {
        try {
          const parsed = JSON.parse(presenceParam)
          if (parsed && typeof parsed === 'object') {
            presenceUpdate = {
              peerId,
              name: normalizeName(parsed.name),
              color: normalizeColor(parsed.color),
              pageId: typeof parsed.pageId === 'string' ? parsed.pageId.slice(0, 80) : null,
              x: typeof parsed.x === 'number' && Number.isFinite(parsed.x) ? parsed.x : null,
              y: typeof parsed.y === 'number' && Number.isFinite(parsed.y) ? parsed.y : null,
              updatedAt: Date.now(),
            }
          }
        } catch {
          /* ignore bad presence param */
        }
      }

      const redis = getRedisConfig(env)
      if (redis) {
        try {
          deadline = requestDeadline(req, res, 8000)
          const payload = await handleRedisGet(
            redis,
            roomId,
            since,
            peerId,
            presenceUpdate,
            deadline.signal
          )
          json(res, 200, payload)
          return
        } catch {
          /* Fall through to Postgres / LAN memory */
        }
      }

      const pool = await getReadyPool(env)
      if (pool) {
        const [opsRes, peersRes] = await Promise.all([
          pool.query(
            `SELECT seq, peer_id AS "peerId", payload AS delta
             FROM collab_ops
             WHERE room_id = $1 AND seq > $2
             ORDER BY seq ASC
             LIMIT 100`,
            [roomId, since]
          ),
          pool.query(
            `SELECT peer_id AS "peerId", name, color, page_id AS "pageId", x, y,
                    (EXTRACT(EPOCH FROM updated_at) * 1000)::bigint AS "updatedAt"
             FROM collab_presence
             WHERE room_id = $1 AND updated_at > now() - interval '20 seconds'`,
            [roomId]
          ),
        ])
        const ops = opsRes.rows
          .map((row) => ({ seq: Number(row.seq), peerId: row.peerId, delta: row.delta }))
          .filter((row) => !peerId || row.peerId !== peerId)
        const latestSeq = opsRes.rows.length
          ? Number(opsRes.rows[opsRes.rows.length - 1].seq)
          : since
        const mem = memoryRooms.get(roomId)
        const signals = mem && peerId ? mem.signals.get(peerId) || [] : []
        if (mem && peerId) mem.signals.delete(peerId)
        json(res, 200, {
          roomId,
          mode: 'cloud',
          seq: latestSeq,
          ops,
          peers: peersRes.rows.map((p) => ({ ...p, updatedAt: Number(p.updatedAt) })),
          ...(signals.length ? { signals } : {}),
        })
        return
      }

      const room = getMemoryRoom(roomId)
      if (presenceUpdate && peerId) room.peers.set(peerId, presenceUpdate)
      const ops = room.ops.filter((op) => op.seq > since && (!peerId || op.peerId !== peerId))
      const signals = peerId ? room.signals.get(peerId) || [] : []
      if (peerId) room.signals.delete(peerId)
      json(res, 200, {
        roomId,
        mode: 'lan',
        seq: room.seq,
        ops,
        peers: activeMemoryPeers(room),
        ...(signals.length ? { signals } : {}),
      })
      return
    }

    if (req.method === 'POST') {
      deadline = requestDeadline(req, res, 12000)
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
      const redis = getRedisConfig(env)
      if (redis) {
        try {
          const result = await handleRedisPost(redis, env, action, normalized, deadline.signal)
          json(res, 200, result)
          return
        } catch (err) {
          if (err instanceof HttpError) throw err
          /* Fall through to Postgres / LAN memory */
        }
      }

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
