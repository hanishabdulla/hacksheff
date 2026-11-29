import { performance } from 'node:perf_hooks'
import { createDatabasePool } from './database.mjs'

const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value)
const timestamp = value => typeof value === 'string' &&
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) &&
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value
const between = (min, max) => value => Number.isFinite(value) && value >= min && value <= max
const oneOf = (...values) => value => values.includes(value)
const optional = check => value => value == null || check(value)
const positive = between(Number.MIN_VALUE, Number.MAX_VALUE)
const topics = oneOf('pendulum-period', 'pendulum', 'gears', 'springs')
const page = value => Number.isInteger(value) && value >= 1 && value <= 10_000

const tables = {
  runs: {
    table: 'sim_runs', limit: 1000,
    fields: {
      run_id: ['uuid', uuid],
      device_id: ['text', uuid],
      model: ['text', oneOf('pendulum1', 'pendulum2')],
      gravity: ['float8', between(0, 100)],
      length_m: ['float8', positive],
      length2_m: ['float8', optional(positive)],
      mass_kg: ['float8', positive],
      initial_angle_deg: ['float8', optional(between(-180, 180))],
      started_at: ['timestamptz', timestamp],
      ended_at: ['timestamptz', optional(timestamp)],
      is_simulated_class: ['boolean', value => typeof value === 'boolean'],
    },
    conflict: 'ON CONFLICT (run_id) DO UPDATE SET ended_at = greatest(sim_runs.ended_at, EXCLUDED.ended_at)',
  },
  samples: {
    table: 'sim_samples', limit: 20_000,
    fields: {
      time: ['timestamptz', timestamp],
      run_id: ['uuid', uuid],
      t_sim: ['float8', between(0, Number.MAX_VALUE)],
      theta1: ['float8', Number.isFinite],
      omega1: ['float8', Number.isFinite],
      theta2: ['float8', optional(Number.isFinite)],
      omega2: ['float8', optional(Number.isFinite)],
      energy: ['float8', optional(Number.isFinite)],
    },
    conflict: 'ON CONFLICT DO NOTHING',
  },
  events: {
    table: 'learning_events', limit: 1000,
    fields: {
      event_id: ['uuid', uuid],
      time: ['timestamptz', timestamp],
      device_id: ['text', uuid],
      kind: ['text', oneOf('question', 'explore', 'sim_open', 'model_open')],
      topic: ['text', optional(topics)],
      page: ['text', optional(page)],
      latency_ms: ['integer', optional(value => Number.isInteger(value) && value >= 0 && value <= 2147483647)],
    },
    conflict: 'ON CONFLICT DO NOTHING',
  },
}

export function validateBatch(batch) {
  if (!batch || typeof batch !== 'object' || Array.isArray(batch) ||
      Object.keys(batch).some(key => !Object.hasOwn(tables, key))) return false
  for (const [key, { fields, limit }] of Object.entries(tables)) {
    const rows = batch[key]
    if (!Array.isArray(rows) || rows.length > limit) return false
    for (const row of rows) {
      if (!row || typeof row !== 'object' || Array.isArray(row) ||
          Object.keys(row).some(field => !Object.hasOwn(fields, field)) ||
          !Object.entries(fields).every(([field, [, check]]) => check(row[field]))) return false
    }
  }
  return true
}

export async function insertBatch(pool, batch) {
  if (!validateBatch(batch)) throw new Error('Invalid telemetry batch.')
  const start = performance.now()
  const client = await pool.connect()
  const counts = { runs: 0, samples: 0, events: 0 }
  try {
    await client.query('BEGIN')
    for (const [key, { table, fields, conflict }] of Object.entries(tables)) {
      let rows = batch[key]
      if (!rows.length) continue
      if (key === 'runs') {
        const unique = new Map()
        for (const row of rows) {
          const id = row.run_id.toLowerCase()
          const prior = unique.get(id)
          if (!prior || (row.ended_at ?? '') >= (prior.ended_at ?? '')) unique.set(id, row)
        }
        rows = [...unique.values()].sort((a, b) => a.run_id.localeCompare(b.run_id))
      }
      const columns = Object.keys(fields)
      const arrays = columns.map(column => rows.map(row => row[column] ?? null))
      const casts = Object.values(fields).map(([type], i) => `$${i + 1}::${type}[]`)
      const result = await client.query(
        `INSERT INTO ${table} (${columns.join(', ')})
         SELECT * FROM unnest(${casts.join(', ')}) ${conflict}`,
        arrays
      )
      counts[key] = result.rowCount
    }
    await client.query('COMMIT')
    // All submitted rows are acknowledged, including conflicts already stored by an earlier attempt.
    return { ...counts, ms: Math.round(performance.now() - start) }
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {})
    throw error
  } finally {
    client.release()
  }
}

export async function databaseStats(pool) {
  const { rows: [size] } = await pool.query(
    "SELECT count(*) AS sample_rows, hypertable_size('sim_samples') AS hypertable_bytes FROM sim_samples"
  )
  const statsQuery = name => pool.query(`
    SELECT coalesce(sum(before_compression_total_bytes), 0) AS uncompressed_bytes,
           coalesce(sum(after_compression_total_bytes), 0) AS compressed_bytes
    FROM ${name}('sim_samples')`)
  const { rows: [stats] } = await statsQuery('hypertable_columnstore_stats').catch(error => {
    if (error.code !== '42883') throw error
    return statsQuery('hypertable_compression_stats')
  })
  const compressed = Number(stats.compressed_bytes)
  return { ...size, ...stats, compression_ratio: compressed ? Number(stats.uncompressed_bytes) / compressed : null }
}

const batchPath = '/api/telemetry/batch'
const paths = new Set([batchPath, '/api/class/law', '/api/class/runs', '/api/class/questions', '/api/db/stats'])
export const isTelemetryRoute = path => paths.has(path)
let pool

export async function handleTelemetry(req, res, url, env = process.env) {
  const send = (status, body) => {
    if (res.destroyed) return
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
    res.end(JSON.stringify(body))
  }
  const path = url.pathname
  const isBatch = path === batchPath
  if (req.method !== (isBatch ? 'POST' : 'GET')) return send(405, { error: 'Method not allowed.' })
  if (req.headers.origin) {
    try {
      if (new URL(req.headers.origin).host !== req.headers.host)
        return send(403, { error: 'Same-origin requests only.' })
    } catch {
      return send(403, { error: 'Same-origin requests only.' })
    }
  }
  let batch
  if (isBatch) {
    if (req.body !== undefined && req.body !== null && typeof req.body === 'object') {
      batch = req.body
    } else {
      const chunks = []
      let bytes = 0
      try {
        for await (const chunk of req.iterator({ destroyOnReturn: false })) {
          bytes += chunk.length
          if (bytes > 8_000_000) {
            req.resume()
            return send(413, { error: 'Batch too large.' })
          }
          chunks.push(chunk)
        }
        batch = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      } catch {
        return send(400, { error: 'Invalid JSON.' })
      }
    }
    if (!validateBatch(batch)) return send(400, { error: 'Invalid telemetry batch.' })
  }
  const minutes = Number(url.searchParams.get('minutes') ?? 60)
  if (path === '/api/class/questions' && (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440))
    return send(400, { error: 'minutes must be an integer from 1 to 1440.' })
  try {
    pool ??= createDatabasePool(env)
    if (isBatch) return send(200, await insertBatch(pool, batch))
    if (path === '/api/db/stats') return send(200, await databaseStats(pool))
    if (path === '/api/class/law') {
      const { rows: [law] } = await pool.query('SELECT * FROM class_pendulum_law')
      return send(200, law)
    }
    if (path === '/api/class/runs') {
      const { rows } = await pool.query(`
        SELECT r.run_id, r.length_m, p.period_s, r.is_simulated_class, r.device_id
        FROM run_periods p JOIN sim_runs r USING (run_id)
        WHERE r.model = 'pendulum1' AND p.period_s > 0
        ORDER BY r.started_at DESC`)
      return send(200, rows)
    }
    const { rows } = await pool.query(`
      SELECT bucket, topic, n FROM questions_5m
      WHERE bucket >= time_bucket('5 minutes', now() - make_interval(mins => $1))
      ORDER BY bucket DESC, topic`, [minutes])
    return send(200, rows)
  } catch {
    return send(503, { error: 'Class Lab data is unavailable. The notebook still works locally.' })
  }
}
