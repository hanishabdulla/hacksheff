import type { Alignment } from './voice'

export const AUDIO_CACHE_DB = 'chalk-audio-cache-v1'
export const AUDIO_CACHE_STORE = 'clips'
export const AUDIO_CACHE_CHANGE_EVENT = 'chalk-audio-cache-change'
export const MAX_AUDIO_CACHE_ENTRIES = 40
export const MAX_AUDIO_CLIP_BYTES = 2_000_000
export const MAX_AUDIO_CACHE_TOTAL_BYTES = 16_000_000

export interface CachedAudioEntry {
  key: string
  text: string
  audioBase64: string
  alignment?: Alignment | null
  savedAt: number
}

const memoryCache = new Map<string, CachedAudioEntry>()
let hydrated = false
let dbPromise: Promise<IDBDatabase | null> | null = null

export function normalizeAudioText(text: string): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, 1600)
}

/** Deterministic FNV-1a fingerprint keyed on normalized explanation text. */
export function audioCacheKey(text: string): string {
  const clean = normalizeAudioText(text)
  let h1 = 0x811c9dc5
  let h2 = 0x9e3779b9
  for (let i = 0; i < clean.length; i++) {
    const code = clean.charCodeAt(i)
    h1 ^= code
    h1 = Math.imul(h1, 0x01000193)
    h2 ^= code + i
    h2 = Math.imul(h2, 0x85ebca6b)
  }
  return `tts-${(h1 >>> 0).toString(36)}-${(h2 >>> 0).toString(36)}-${clean.length}`
}

function notify() {
  try {
    if (typeof window !== 'undefined') window.dispatchEvent(new Event(AUDIO_CACHE_CHANGE_EVENT))
  } catch {
    /* Non-DOM environments. */
  }
}

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null)
  if (!dbPromise) {
    dbPromise = new Promise((resolve) => {
      try {
        const request = indexedDB.open(AUDIO_CACHE_DB, 1)
        request.onupgradeneeded = () => {
          const db = request.result
          if (!db.objectStoreNames.contains(AUDIO_CACHE_STORE)) {
            db.createObjectStore(AUDIO_CACHE_STORE, { keyPath: 'key' })
          }
        }
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => resolve(null)
      } catch {
        resolve(null)
      }
    })
  }
  return dbPromise
}

function validateAlignment(value: unknown): Alignment | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const a = value as Record<string, unknown>
  if (
    !Array.isArray(a.characters) ||
    !Array.isArray(a.character_start_times_seconds) ||
    !Array.isArray(a.character_end_times_seconds)
  ) {
    return null
  }
  const len = a.characters.length
  if (
    len > 4000 ||
    a.character_start_times_seconds.length !== len ||
    a.character_end_times_seconds.length !== len
  ) {
    return null
  }
  const characters: string[] = []
  const starts: number[] = []
  const ends: number[] = []
  for (let i = 0; i < len; i++) {
    const ch = a.characters[i]
    const s = a.character_start_times_seconds[i]
    const e = a.character_end_times_seconds[i]
    if (
      typeof ch !== 'string' ||
      typeof s !== 'number' ||
      !Number.isFinite(s) ||
      typeof e !== 'number' ||
      !Number.isFinite(e)
    ) {
      return null
    }
    characters.push(ch)
    starts.push(s)
    ends.push(e)
  }
  return {
    characters,
    character_start_times_seconds: starts,
    character_end_times_seconds: ends,
  }
}

export function validateCachedAudioEntry(value: unknown): CachedAudioEntry | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const raw = value as Record<string, unknown>
  if (typeof raw.text !== 'string' || typeof raw.audioBase64 !== 'string') return null
  const text = normalizeAudioText(raw.text)
  const audioBase64 = raw.audioBase64.trim()
  if (!text || !audioBase64 || audioBase64.length > MAX_AUDIO_CLIP_BYTES) return null
  if (!/^[A-Za-z0-9+/=\s]+$/.test(audioBase64)) return null
  const savedAt =
    typeof raw.savedAt === 'number' && Number.isFinite(raw.savedAt) ? raw.savedAt : Date.now()
  return {
    key: audioCacheKey(text),
    text,
    audioBase64,
    alignment: validateAlignment(raw.alignment),
    savedAt,
  }
}

async function hydrateFromDb(): Promise<void> {
  if (hydrated) return
  hydrated = true
  const db = await openDb()
  if (!db) return
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(AUDIO_CACHE_STORE, 'readonly')
      const req = tx.objectStore(AUDIO_CACHE_STORE).getAll()
      req.onsuccess = () => {
        const rows = Array.isArray(req.result) ? req.result : []
        for (const row of rows) {
          const valid = validateCachedAudioEntry(row)
          if (valid && !memoryCache.has(valid.key)) {
            memoryCache.set(valid.key, valid)
          }
        }
        resolve()
      }
      req.onerror = () => resolve()
    } catch {
      resolve()
    }
  })
}

async function persistEntry(entry: CachedAudioEntry): Promise<void> {
  const db = await openDb()
  if (!db) return
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(AUDIO_CACHE_STORE, 'readwrite')
      tx.objectStore(AUDIO_CACHE_STORE).put(entry)
      tx.oncomplete = () => resolve()
      tx.onerror = () => resolve()
    } catch {
      resolve()
    }
  })
}

async function deleteKeysFromDb(keys: string[]): Promise<void> {
  if (!keys.length) return
  const db = await openDb()
  if (!db) return
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(AUDIO_CACHE_STORE, 'readwrite')
      const store = tx.objectStore(AUDIO_CACHE_STORE)
      for (const key of keys) store.delete(key)
      tx.oncomplete = () => resolve()
      tx.onerror = () => resolve()
    } catch {
      resolve()
    }
  })
}

async function enforceBounds(): Promise<void> {
  const sorted = [...memoryCache.values()].sort((a, b) => b.savedAt - a.savedAt)
  let totalBytes = 0
  const evicted: string[] = []
  for (let i = 0; i < sorted.length; i++) {
    const item = sorted[i]
    const size = item.audioBase64.length
    if (i >= MAX_AUDIO_CACHE_ENTRIES || totalBytes + size > MAX_AUDIO_CACHE_TOTAL_BYTES) {
      memoryCache.delete(item.key)
      evicted.push(item.key)
    } else {
      totalBytes += size
    }
  }
  if (evicted.length) await deleteKeysFromDb(evicted)
}

export async function cacheAudioExplanation(
  text: string,
  audioBase64: string,
  alignment?: Alignment | null,
  savedAt = Date.now()
): Promise<CachedAudioEntry | null> {
  await hydrateFromDb()
  const entry = validateCachedAudioEntry({ text, audioBase64, alignment, savedAt })
  if (!entry) return null
  memoryCache.set(entry.key, entry)
  await persistEntry(entry)
  await enforceBounds()
  notify()
  return entry
}

export async function getCachedAudioExplanation(text: string): Promise<CachedAudioEntry | null> {
  const clean = normalizeAudioText(text)
  if (!clean) return null
  await hydrateFromDb()
  const key = audioCacheKey(clean)
  const hit = memoryCache.get(key)
  if (hit) return hit
  const db = await openDb()
  if (!db) return null
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(AUDIO_CACHE_STORE, 'readonly')
      const req = tx.objectStore(AUDIO_CACHE_STORE).get(key)
      req.onsuccess = () => {
        const valid = validateCachedAudioEntry(req.result)
        if (valid) memoryCache.set(valid.key, valid)
        resolve(valid)
      }
      req.onerror = () => resolve(null)
    } catch {
      resolve(null)
    }
  })
}

export async function listCachedAudioExplanations(): Promise<CachedAudioEntry[]> {
  await hydrateFromDb()
  return [...memoryCache.values()].sort((a, b) => b.savedAt - a.savedAt)
}

export async function importCachedAudioExplanations(entries: unknown): Promise<number> {
  if (!Array.isArray(entries)) return 0
  await hydrateFromDb()
  let imported = 0
  for (const raw of entries.slice(0, MAX_AUDIO_CACHE_ENTRIES)) {
    const valid = validateCachedAudioEntry(raw)
    if (!valid) continue
    memoryCache.set(valid.key, valid)
    await persistEntry(valid)
    imported++
  }
  if (imported > 0) {
    await enforceBounds()
    notify()
  }
  return imported
}

export async function clearAudioCache(): Promise<void> {
  memoryCache.clear()
  hydrated = true
  const db = await openDb()
  if (db) {
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(AUDIO_CACHE_STORE, 'readwrite')
        tx.objectStore(AUDIO_CACHE_STORE).clear()
        tx.oncomplete = () => resolve()
        tx.onerror = () => resolve()
      } catch {
        resolve()
      }
    })
  }
  notify()
}

export function getAudioCacheCount(): number {
  return memoryCache.size
}
