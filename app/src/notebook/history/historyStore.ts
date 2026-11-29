import type { TLRecord } from 'tldraw'
import { checkpointsToPrune, type CheckpointMeta } from './historyCore'

/* ------------------------------------------------------------------------------------------------
 * On-device checkpoint storage (IndexedDB). Works offline, never leaves the device.
 * - `checkpoints`: metadata + compressed page/shape records per checkpoint
 * - `assets`: image/asset records stored once per (note, asset id) and shared by every checkpoint,
 *   so a photo in the notebook is not duplicated into every version.
 * ---------------------------------------------------------------------------------------------- */

const DB_NAME = 'markr-note-history'
const DB_VERSION = 1

interface StoredCheckpoint extends CheckpointMeta {
  /** gzip-compressed JSON array of page + shape records (or plain JSON string if unsupported). */
  data: ArrayBuffer | string
  assetIds: string[]
}

let dbPromise: Promise<IDBDatabase> | null = null

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise
  dbPromise = new Promise((resolve, reject) => {
    const idb = (globalThis as { indexedDB?: IDBFactory }).indexedDB
    if (!idb) {
      reject(new Error('Version history needs IndexedDB, which this browser does not provide.'))
      return
    }
    const req = idb.open(DB_NAME, DB_VERSION)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains('checkpoints')) {
        const store = db.createObjectStore('checkpoints', { keyPath: 'id' })
        store.createIndex('byNote', ['noteKey', 'createdAt'])
      }
      if (!db.objectStoreNames.contains('assets')) db.createObjectStore('assets')
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => {
      dbPromise = null
      reject(req.error ?? new Error('Could not open version history.'))
    }
  })
  return dbPromise
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error ?? new Error('History write aborted.'))
  })
}

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

async function pipe(bytes: Uint8Array, transform: TransformStream<Uint8Array, Uint8Array>): Promise<ArrayBuffer> {
  const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(transform)
  return new Response(stream).arrayBuffer()
}

async function pack(records: TLRecord[]): Promise<ArrayBuffer | string> {
  const json = JSON.stringify(records)
  if (typeof CompressionStream === 'undefined') return json
  try {
    return await pipe(new TextEncoder().encode(json), new CompressionStream('gzip'))
  } catch {
    return json
  }
}

async function unpack(data: ArrayBuffer | string): Promise<TLRecord[]> {
  if (typeof data === 'string') return JSON.parse(data) as TLRecord[]
  const raw = await pipe(new Uint8Array(data), new DecompressionStream('gzip'))
  return JSON.parse(new TextDecoder().decode(raw)) as TLRecord[]
}

const assetKey = (noteKey: string, assetId: string) => `${noteKey}\u0000${assetId}`

/** Saves a checkpoint (records = pages + shapes + assets of the whole notebook). */
export async function saveCheckpoint(meta: CheckpointMeta, records: TLRecord[]): Promise<void> {
  const assets = records.filter((r) => r.typeName === 'asset')
  const body = records.filter((r) => r.typeName !== 'asset')
  const data = await pack(body)
  const db = await openDb()
  const tx = db.transaction(['checkpoints', 'assets'], 'readwrite')
  const assetStore = tx.objectStore('assets')
  for (const asset of assets) assetStore.put(asset, assetKey(meta.noteKey, String(asset.id)))
  tx.objectStore('checkpoints').put({ ...meta, data, assetIds: assets.map((a) => String(a.id)) } satisfies StoredCheckpoint)
  await done(tx)
  await pruneCheckpoints(meta.noteKey)
}

/** Newest first, metadata only (no record payloads). */
export async function listCheckpoints(noteKey: string): Promise<CheckpointMeta[]> {
  const db = await openDb()
  const tx = db.transaction('checkpoints', 'readonly')
  const range = IDBKeyRange.bound([noteKey, 0], [noteKey, Number.MAX_SAFE_INTEGER])
  const rows = (await request(tx.objectStore('checkpoints').index('byNote').getAll(range))) as StoredCheckpoint[]
  return rows
    .map(({ data: _data, assetIds: _assetIds, ...meta }) => meta)
    .sort((a, b) => b.createdAt - a.createdAt)
}

/** Full records for one checkpoint (assets re-attached). */
export async function loadCheckpointRecords(id: string): Promise<{ meta: CheckpointMeta; records: TLRecord[] } | null> {
  const db = await openDb()
  const tx = db.transaction(['checkpoints', 'assets'], 'readonly')
  const row = (await request(tx.objectStore('checkpoints').get(id))) as StoredCheckpoint | undefined
  if (!row) return null
  const assetStore = tx.objectStore('assets')
  const assets = (
    await Promise.all(row.assetIds.map((assetId) => request(assetStore.get(assetKey(row.noteKey, assetId)))))
  ).filter(Boolean) as TLRecord[]
  const { data, assetIds: _assetIds, ...meta } = row
  return { meta, records: [...(await unpack(data)), ...assets] }
}

async function pruneCheckpoints(noteKey: string) {
  const list = await listCheckpoints(noteKey)
  const doomed = checkpointsToPrune(list)
  if (!doomed.length) return
  const db = await openDb()
  const tx = db.transaction('checkpoints', 'readwrite')
  for (const id of doomed) tx.objectStore('checkpoints').delete(id)
  await done(tx)
}

/** Removes a note's whole history (used when a note is deleted). */
export async function deleteNoteHistory(noteKey: string): Promise<void> {
  const list = await listCheckpoints(noteKey)
  const db = await openDb()
  const tx = db.transaction(['checkpoints', 'assets'], 'readwrite')
  for (const cp of list) tx.objectStore('checkpoints').delete(cp.id)
  const assets = tx.objectStore('assets')
  const range = IDBKeyRange.bound(`${noteKey}\u0000`, `${noteKey}\u0000￿`)
  assets.delete(range)
  await done(tx)
}
