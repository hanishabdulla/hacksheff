import { isNetworkBlocked, OFF_GRID_CHANGE_EVENT } from '../notebook/offGrid'

export type RunParams = {
  model: 'pendulum1' | 'pendulum2'
  gravity: number
  length_m: number
  length2_m?: number
  mass_kg: number
  initial_angle_deg: number
}
type Run = RunParams & {
  run_id: string; device_id: string; started_at: string; ended_at?: string
  is_simulated_class: false
}
type State = {
  t_sim: number; theta1: number; omega1: number; theta2?: number; omega2?: number
  energy?: number
}
type Sample = State & { time: string; run_id: string }
type LabEvent = {
  kind: 'question' | 'explore' | 'sim_open' | 'model_open'
  topic?: 'pendulum-period' | 'pendulum' | 'gears' | 'springs'
  page?: number
  latency_ms?: number
}
type StoredEvent = LabEvent & { event_id: string; time: string; device_id: string }
type Item = (
  { kind: 'runs'; value: Run } | { kind: 'samples'; value: Sample } |
  { kind: 'events'; value: StoredEvent }
) & { id?: number }
export type Batch = { runs: Run[]; samples: Sample[]; events: StoredEvent[] }

function committed(tx: IDBTransaction) {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onabort = () => reject(tx.error)
    tx.onerror = () => reject(tx.error)
  })
}

export function openOutbox(factory: IDBFactory = indexedDB, name = 'chalk-lab-outbox') {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = factory.open(name, 1)
    request.onupgradeneeded = () => {
      const store = request.result.createObjectStore('queue', { keyPath: 'id', autoIncrement: true })
      store.createIndex('kind', 'kind')
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

export async function append(db: IDBDatabase, item: Item) {
  const tx = db.transaction('queue', 'readwrite')
  tx.objectStore('queue').add(item)
  await committed(tx)
}

export async function flushBatch(
  db: IDBDatabase,
  upload: (batch: Batch) => Promise<boolean>
) {
  const read = db.transaction('queue')
  const request = read.objectStore('queue').getAll(undefined, 1000)
  await committed(read)
  const items = request.result as Item[]
  if (!items.length) return 0
  const batch: Batch = { runs: [], samples: [], events: [] }
  for (const item of items) {
    if (item.kind === 'runs') batch.runs.push(item.value)
    else if (item.kind === 'samples') batch.samples.push(item.value)
    else batch.events.push(item.value)
  }
  if (!await upload(batch)) throw new Error('Batch was not acknowledged.')
  const write = db.transaction('queue', 'readwrite')
  for (const item of items) write.objectStore('queue').delete(item.id!)
  await committed(write)
  return items.length
}

const preference = 'chalk-lab-sharing'
const deviceKey = 'chalk-lab-device'
let device: string | null = null
let allowed = true
export function getDeviceId() {
  if (device) return device
  const prior = localStorage.getItem(deviceKey)
  device = prior && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(prior) ? prior : crypto.randomUUID()
  localStorage.setItem(deviceKey, device)
  return device
}

type Status = { enabled: boolean; queued: number; syncedAt: number | null; unavailable: boolean }
let status: Status = { enabled: true, queued: 0, syncedAt: null, unavailable: false }
const listeners = new Set<() => void>()
export const subscribeLab = (listener: () => void) => {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
export const labStatus = () => status
export const labSharingEnabled = () => allowed
function publish(update: Partial<Status>) {
  status = { ...status, ...update }
  for (const listener of listeners) listener()
}

let database: Promise<IDBDatabase> | undefined
function storage() {
  database ??= openOutbox().catch(error => {
    database = undefined
    throw error
  })
  return database
}
async function updateCount(db: IDBDatabase) {
  const tx = db.transaction('queue')
  const request = tx.objectStore('queue').index('kind').count('samples')
  await committed(tx)
  publish({ queued: request.result })
}

let writes = Promise.resolve()
let consent = 0
function record(item: Item) {
  if (!allowed) return
  const generation = consent
  writes = writes.then(async () => {
    if (!allowed || generation !== consent) return
    await append(await storage(), item)
  }).catch(() => publish({ unavailable: true }))
}

export function recordRunStart(params: RunParams): Run | null {
  if (!allowed) return null
  try {
    const run: Run = {
      ...params, device_id: getDeviceId(), run_id: crypto.randomUUID(),
      started_at: new Date().toISOString(), is_simulated_class: false,
    }
    record({ kind: 'runs', value: run })
    return run
  } catch {
    return null
  }
}

export function recordSample(run: Run, state: State) {
  const energy = state.energy ?? (run.model === 'pendulum1'
    ? run.mass_kg * run.gravity * run.length_m * (1 - Math.cos(state.theta1)) +
      0.5 * run.mass_kg * run.length_m ** 2 * state.omega1 ** 2
    : undefined)
  record({ kind: 'samples', value: { ...state, energy, run_id: run.run_id, time: new Date().toISOString() } })
}

export function recordRunEnd(run: Run) {
  record({ kind: 'runs', value: { ...run, ended_at: new Date().toISOString() } })
}

export function recordEvent(event: LabEvent) {
  if (!allowed) return
  try {
    // Project the known fields so a caller cannot attach text or notebook data.
    const { kind, topic, page, latency_ms } = event
    record({ kind: 'events', value: {
      kind, topic, page, latency_ms, device_id: getDeviceId(),
      event_id: crypto.randomUUID(), time: new Date().toISOString(),
    } })
  } catch { /* Telemetry must not interrupt the notebook. */ }
}

let retryAt = 0
let failures = 0
let inFlight: AbortController | null = null
async function sync() {
  if (!allowed || inFlight) return
  const controller = new AbortController()
  const generation = consent
  inFlight = controller
  try {
    await writes
    if (controller.signal.aborted) return
    const db = await storage()
    if (controller.signal.aborted) return
    await updateCount(db)
    if (controller.signal.aborted) return
    if (isNetworkBlocked()) {
      publish({ unavailable: true })
      return
    }
    if (Date.now() < retryAt) return
    const count = await flushBatch(db, async batch => {
      const response = await fetch('/api/telemetry/batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(batch),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)]),
      })
      if (!response.ok) return false
      const ack = await response.json()
      return ['runs', 'samples', 'events', 'ms'].every(key => Number.isFinite(ack?.[key]))
    })
    failures = 0
    if (count && generation === consent) publish({ syncedAt: Date.now() })
    if (generation === consent) {
      await updateCount(db)
      publish({ unavailable: false })
    }
  } catch {
    if (!controller.signal.aborted) {
      retryAt = Date.now() + Math.min(60_000, 5000 * 2 ** failures++)
      publish({ unavailable: true })
    }
  } finally {
    inFlight = null
  }
}

function applyPreference(enabled: boolean) {
  consent++
  allowed = enabled
  publish({ enabled, queued: 0, syncedAt: null, unavailable: false })
  if (!enabled) {
    inFlight?.abort()
    writes = writes.then(async () => {
      const db = await storage()
      const tx = db.transaction('queue', 'readwrite')
      tx.objectStore('queue').clear()
      await committed(tx)
    }).catch(() => {})
  } else {
    retryAt = 0
    void sync()
  }
}

export function setLabSharing(enabled: boolean) {
  try { localStorage.setItem(preference, enabled ? 'on' : 'off') } catch { /* In-memory preference. */ }
  applyPreference(enabled)
}

export function startLabSync() {
  try { applyPreference(localStorage.getItem(preference) !== 'off') } catch { /* In-memory preference. */ }
  const preferenceChanged = (event: StorageEvent) => {
    if (event.key === preference) applyPreference(event.newValue !== 'off')
  }
  const online = () => { retryAt = 0; void sync() }
  const offline = () => { publish({ unavailable: true }); void sync() }
  const onOffGrid = () => {
    if (isNetworkBlocked()) offline()
    else online()
  }
  const timer = window.setInterval(() => void sync(), 5000)
  window.addEventListener('online', online)
  window.addEventListener('offline', offline)
  window.addEventListener(OFF_GRID_CHANGE_EVENT, onOffGrid)
  window.addEventListener('storage', preferenceChanged)
  void sync()
  return () => {
    clearInterval(timer)
    window.removeEventListener('online', online)
    window.removeEventListener('offline', offline)
    window.removeEventListener(OFF_GRID_CHANGE_EVENT, onOffGrid)
    window.removeEventListener('storage', preferenceChanged)
  }
}
