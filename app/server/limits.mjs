import { randomBytes } from 'node:crypto'
import {
  boundedEnv,
  HttpError,
  loopbackDevelopment,
  clientIdentity,
  withSignal,
} from './security.mjs'

const stores = new Map()
const ACQUIRE = `
local now=tonumber(ARGV[1]); local lease=ARGV[2]; local expires=tonumber(ARGV[3]); local cost=tonumber(ARGV[4])
redis.call('ZREMRANGEBYSCORE',KEYS[5],'-inf',now); redis.call('ZREMRANGEBYSCORE',KEYS[6],'-inf',now)
if tonumber(redis.call('GET',KEYS[1]) or 0)>=tonumber(ARGV[5]) or tonumber(redis.call('GET',KEYS[3]) or 0)>=tonumber(ARGV[7]) or tonumber(redis.call('GET',KEYS[2]) or 0)+cost>tonumber(ARGV[6]) or tonumber(redis.call('GET',KEYS[4]) or 0)+cost>tonumber(ARGV[8]) or redis.call('ZCARD',KEYS[5])>=tonumber(ARGV[9]) or redis.call('ZCARD',KEYS[6])>=tonumber(ARGV[10]) then return 0 end
redis.call('INCR',KEYS[1]); redis.call('EXPIRE',KEYS[1],120); redis.call('INCRBY',KEYS[2],cost); redis.call('EXPIRE',KEYS[2],172800)
redis.call('INCR',KEYS[3]); redis.call('EXPIRE',KEYS[3],120); redis.call('INCRBY',KEYS[4],cost); redis.call('EXPIRE',KEYS[4],172800)
redis.call('ZADD',KEYS[5],expires,lease); redis.call('EXPIRE',KEYS[5],120); redis.call('ZADD',KEYS[6],expires,lease); redis.call('EXPIRE',KEYS[6],120)
return 1`
const RELEASE = `redis.call('ZREM',KEYS[1],ARGV[1]); redis.call('ZREM',KEYS[2],ARGV[1]); return 1`
const redisUrl = (env) => env.UPSTASH_REDIS_REST_URL || env.KV_REST_API_URL || ''
const redisToken = (env) => env.UPSTASH_REDIS_REST_TOKEN || env.KV_REST_API_TOKEN || ''
export function limiterConfigured(req, env) {
  return (
    Boolean(redisUrl(env) && redisToken(env)) ||
    (!isServerless(env) &&
      (loopbackDevelopment(req, env) ||
        (env.CHALK_LIMIT_STORE === 'memory' && env.CHALK_SINGLE_INSTANCE === 'true')))
  )
}
const isServerless = (env) =>
  env.CHALK_SERVERLESS === 'true' || Boolean(env.VERCEL || env.AWS_LAMBDA_FUNCTION_NAME)
async function redis(env, command) {
  try {
    const endpoint = new URL(redisUrl(env))
    if (endpoint.protocol !== 'https:') throw new Error()
    const signal = AbortSignal.timeout(3000)
    const response = await withSignal(
      fetch(endpoint, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + redisToken(env),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(command),
        signal,
      }),
      signal
    )
    if (!response.ok) throw new Error()
    const body = await withSignal(response.json(), signal)
    if (body.error || typeof body.result !== 'number') throw new Error()
    return body.result
  } catch {
    throw new HttpError(503, 'The shared AI quota store is unavailable. Please retry shortly.')
  }
}
/** Atomically reserves rate, weighted daily budget and expiring concurrency leases. No provider retry is free. */
export async function reserveUsage(req, env, subject, cost = 1, scope = 'paid') {
  if (!limiterConfigured(req, env))
    throw new HttpError(503, 'A durable AI quota store is required on this deployment.')
  const auth = scope === 'login'
  const now = Date.now(),
    minute = Math.floor(now / 60000),
    day = Math.floor(now / 86400000)
  const prefix = `{${String(env.CHALK_LIMIT_NAMESPACE || 'chalk-demo')
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .slice(0, 60)}}:${scope}`
  const keys = [
    `${prefix}:${subject}:minute:${minute}`,
    `${prefix}:${subject}:day:${day}`,
    `${prefix}:minute:${minute}`,
    `${prefix}:day:${day}`,
    `${prefix}:${subject}:active`,
    `${prefix}:active`,
  ]
  const limits = auth
    ? [5, 100, 60, 2000, 2, 10]
    : scope === 'paid-ip'
      ? [
          boundedEnv(env, 'CHALK_IP_REQUESTS_PER_MINUTE', 40, 240),
          boundedEnv(env, 'CHALK_IP_DAILY_UNITS', 40000, 2000000),
          boundedEnv(env, 'CHALK_GLOBAL_REQUESTS_PER_MINUTE', 100, 1000),
          boundedEnv(env, 'CHALK_GLOBAL_DAILY_UNITS', 100000, 10000000),
          boundedEnv(env, 'CHALK_IP_CONCURRENCY', 6, 12),
          boundedEnv(env, 'CHALK_GLOBAL_CONCURRENCY', 10, 50),
        ]
      : [
          boundedEnv(env, 'CHALK_SESSION_REQUESTS_PER_MINUTE', 20, 120),
          boundedEnv(env, 'CHALK_SESSION_DAILY_UNITS', 20000, 1000000),
          boundedEnv(env, 'CHALK_GLOBAL_REQUESTS_PER_MINUTE', 100, 1000),
          boundedEnv(env, 'CHALK_GLOBAL_DAILY_UNITS', 100000, 10000000),
          boundedEnv(env, 'CHALK_SESSION_CONCURRENCY', 3, 6),
          boundedEnv(env, 'CHALK_GLOBAL_CONCURRENCY', 10, 50),
        ]
  const lease = randomBytes(12).toString('hex'),
    expires = now + 90000
  if (redisUrl(env) && redisToken(env)) {
    const admitted = await redis(env, [
      'EVAL',
      ACQUIRE,
      '6',
      ...keys,
      now,
      lease,
      expires,
      cost,
      ...limits,
    ])
    if (admitted !== 1)
      throw new HttpError(
        429,
        'This demo reached its request, daily budget or concurrency limit. Please retry later.',
        60
      )
    return async () => {
      await redis(env, ['EVAL', RELEASE, '2', keys[4], keys[5], lease])
    }
  }
  // Explicitly single-process mode only. Separate scopes/configurations do not share state accidentally.
  const namespace = prefix + ':' + (env.CHALK_SESSION_SECRET || 'local')
  if (!stores.has(namespace)) stores.set(namespace, new Map())
  const store = stores.get(namespace)
  for (const [key, item] of store) if (item.expires <= now) store.delete(key)
  const counter = (key) => store.get(key)?.value || 0
  const active = (key) => store.get(key)?.leases || new Map()
  const own = active(keys[4]),
    all = active(keys[5])
  for (const leases of [own, all])
    for (const [id, expiry] of leases) if (expiry <= now) leases.delete(id)
  if (
    counter(keys[0]) >= limits[0] ||
    counter(keys[1]) + cost > limits[1] ||
    counter(keys[2]) >= limits[2] ||
    counter(keys[3]) + cost > limits[3] ||
    own.size >= limits[4] ||
    all.size >= limits[5]
  )
    throw new HttpError(
      429,
      'This demo reached its request, daily budget or concurrency limit. Please retry later.',
      60
    )
  for (const [index, amount, ttl] of [
    [0, 1, 120000],
    [1, cost, 172800000],
    [2, 1, 120000],
    [3, cost, 172800000],
  ])
    store.set(keys[index], { value: counter(keys[index]) + amount, expires: now + ttl })
  for (const [key, leases] of [
    [keys[4], own],
    [keys[5], all],
  ]) {
    leases.set(lease, expires)
    store.set(key, { leases, expires })
  }
  return async () => {
    own.delete(lease)
    all.delete(lease)
  }
}
/** Both scopes must admit before billing. Partial reservations still count as requests. */
export async function reservePaidUsage(req, env, sessionId, cost) {
  const session = await reserveUsage(req, env, sessionId, cost)
  try {
    const ip = await reserveUsage(req, env, clientIdentity(req, env), cost, 'paid-ip')
    return async () => {
      await Promise.allSettled([session(), ip()])
    }
  } catch (error) {
    await session().catch(() => {})
    throw error
  }
}
