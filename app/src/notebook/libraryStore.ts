import { LESSON_IDS, type LessonId } from '../lessons/catalog'
/**
 * markr library: folders + notes metadata, stored in localStorage.
 *
 * Each note's ink/pages live in their own tldraw IndexedDB document keyed by
 * `persistenceKey`. The very first note reuses the legacy `chalk-tutor-v1` key, so
 * existing notebooks appear in the library with zero data copying.
 */

export const LIBRARY_KEY = 'markr-library-v1'
export const LIBRARY_CHANGE_EVENT = 'markr-library-change'
export const LEGACY_PERSISTENCE_KEY = 'chalk-tutor-v1'
export const SMOKE_NOTE_ID = 'smoke-notebook'
export const SMOKE_PERSISTENCE_KEY = 'markr-smoke-notebook-v1'
export const NOTE_PERSISTENCE_PREFIX = 'markr-note-'
/** tldraw's IndexedDB database prefix (see @tldraw/editor LocalIndexedDb). */
export const TLDRAW_DB_PREFIX = 'TLDRAW_DOCUMENT_v2'
const TLDRAW_DB_INDEX_KEY = 'TLDRAW_DB_NAME_INDEX_v2'

export const MAX_TITLE_LENGTH = 80
export const MAX_FOLDER_NAME_LENGTH = 48
/** Thumbnails are data URLs; anything bigger is dropped so localStorage never overflows. */
export const MAX_THUMBNAIL_CHARS = 180_000
export const DEFAULT_NOTE_TITLE = 'Untitled note'

export type FolderColor = 'blue' | 'amber' | 'green' | 'violet' | 'red' | 'pink' | 'teal' | 'slate'

export interface FolderColorInfo {
  id: FolderColor
  label: string
  hex: string
  softBg: string
}

export const FOLDER_COLORS: readonly FolderColorInfo[] = [
  { id: 'blue', label: 'Blue', hex: '#3b82f6', softBg: '#eff6ff' },
  { id: 'amber', label: 'Amber', hex: '#f59e0b', softBg: '#fffbeb' },
  { id: 'green', label: 'Green', hex: '#10b981', softBg: '#ecfdf5' },
  { id: 'violet', label: 'Violet', hex: '#8b5cf6', softBg: '#f5f3ff' },
  { id: 'red', label: 'Red', hex: '#ef4444', softBg: '#fef2f2' },
  { id: 'pink', label: 'Pink', hex: '#ec4899', softBg: '#fdf2f8' },
  { id: 'teal', label: 'Teal', hex: '#14b8a6', softBg: '#f0fdfa' },
  { id: 'slate', label: 'Slate', hex: '#64748b', softBg: '#f1f5f9' },
]

export const FOLDER_COLOR_MAP: Readonly<Record<FolderColor, FolderColorInfo>> = Object.fromEntries(
  FOLDER_COLORS.map((color) => [color.id, color])
) as Record<FolderColor, FolderColorInfo>

export function folderColor(color: FolderColor | undefined | null): FolderColorInfo {
  return (color && FOLDER_COLOR_MAP[color]) || FOLDER_COLOR_MAP.slate
}

export interface NotebookFolder {
  id: string
  name: string
  color: FolderColor
  createdAt: number
}

export interface NotebookNote {
  id: string
  title: string
  folderId: string | null
  persistenceKey: string
  pageCount: number
  updatedAt: number
  createdAt: number
  thumbnail?: string
  initialLessons?: LessonId[]
}

export interface LibraryState {
  version: 1
  folders: NotebookFolder[]
  notes: NotebookNote[]
  guidedNotebookSeeded?: boolean
  smokeNotebookAdded?: boolean
  lastOpenedNoteId?: string | null
}

export type LibraryStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

// ---------------------------------------------------------------------------
// Storage plumbing

let storageOverride: LibraryStorage | null | undefined

/** Test hook: route the library to an in-memory store (`null` = no storage, `undefined` = default). */
export function setLibraryStorage(storage: LibraryStorage | null | undefined) {
  storageOverride = storage
}

function storage(): LibraryStorage | null {
  if (storageOverride !== undefined) return storageOverride
  try {
    const candidate = (globalThis as { localStorage?: LibraryStorage }).localStorage
    return candidate && typeof candidate.getItem === 'function' ? candidate : null
  } catch {
    return null
  }
}

/** In-memory copy used when no storage exists (Node, locked-down browsers). */
let memoryState: LibraryState | null = null

function emitChange(state: LibraryState) {
  try {
    const target = globalThis as unknown as {
      dispatchEvent?: (event: Event) => boolean
      CustomEvent?: typeof CustomEvent
    }
    if (typeof target.dispatchEvent !== 'function' || typeof target.CustomEvent !== 'function') return
    target.dispatchEvent(new target.CustomEvent(LIBRARY_CHANGE_EVENT, { detail: state }))
  } catch {
    // Events are a convenience; never let them break a save.
  }
}

// ---------------------------------------------------------------------------
// Validation

const COLOR_IDS = new Set<string>(FOLDER_COLORS.map((color) => color.id))

function isFolderColor(value: unknown): value is FolderColor {
  return typeof value === 'string' && COLOR_IDS.has(value)
}

function cleanText(value: unknown, fallback: string, max: number) {
  const text = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : ''
  return (text || fallback).slice(0, max)
}

function finiteTime(value: unknown, fallback: number) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback
}

function cleanThumbnail(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value) return undefined
  if (value.length > MAX_THUMBNAIL_CHARS) return undefined
  if (!/^(data:image\/|blob:|https?:\/\/|\/)/.test(value)) return undefined
  return value
}

function toFolder(value: unknown, now: number): NotebookFolder | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Record<string, unknown>
  if (typeof raw.id !== 'string' || !raw.id) return null
  return {
    id: raw.id,
    name: cleanText(raw.name, 'Untitled folder', MAX_FOLDER_NAME_LENGTH),
    color: isFolderColor(raw.color) ? raw.color : 'slate',
    createdAt: finiteTime(raw.createdAt, now),
  }
}

function toNote(value: unknown, folderIds: Set<string>, now: number): NotebookNote | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Record<string, unknown>
  if (typeof raw.id !== 'string' || !raw.id) return null
  if (typeof raw.persistenceKey !== 'string' || !raw.persistenceKey) return null
  const createdAt = finiteTime(raw.createdAt, now)
  const note: NotebookNote = {
    id: raw.id,
    title: cleanText(raw.title, DEFAULT_NOTE_TITLE, MAX_TITLE_LENGTH),
    folderId: typeof raw.folderId === 'string' && folderIds.has(raw.folderId) ? raw.folderId : null,
    persistenceKey: raw.persistenceKey,
    pageCount:
      typeof raw.pageCount === 'number' && Number.isFinite(raw.pageCount)
        ? Math.max(1, Math.round(raw.pageCount))
        : 1,
    updatedAt: finiteTime(raw.updatedAt, createdAt),
    createdAt,
  }
  if (Array.isArray(raw.initialLessons)) note.initialLessons = [...new Set(raw.initialLessons.filter((id): id is LessonId => LESSON_IDS.includes(id as LessonId)))]
  const thumbnail = cleanThumbnail(raw.thumbnail)
  if (thumbnail) note.thumbnail = thumbnail
  return note
}

function normalize(value: unknown, now = Date.now()): LibraryState | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const raw = value as Record<string, unknown>
  if (raw.version !== 1) return null
  const folders: NotebookFolder[] = []
  const folderIds = new Set<string>()
  for (const item of Array.isArray(raw.folders) ? raw.folders : []) {
    const folder = toFolder(item, now)
    if (folder && !folderIds.has(folder.id)) {
      folderIds.add(folder.id)
      folders.push(folder)
    }
  }
  const notes: NotebookNote[] = []
  const noteIds = new Set<string>()
  for (const item of Array.isArray(raw.notes) ? raw.notes : []) {
    const note = toNote(item, folderIds, now)
    if (note && !noteIds.has(note.id)) {
      noteIds.add(note.id)
      notes.push(note)
    }
  }
  const last = raw.lastOpenedNoteId
  return {
    version: 1,
    folders,
    notes,
    guidedNotebookSeeded: raw.guidedNotebookSeeded === true,
    ...(raw.smokeNotebookAdded === true ? { smokeNotebookAdded: true } : {}),
    lastOpenedNoteId: typeof last === 'string' && noteIds.has(last) ? last : null,
  }
}

// ---------------------------------------------------------------------------
// Ids + defaults

function randomId(prefix: string) {
  try {
    const uuid = globalThis.crypto?.randomUUID?.()
    if (uuid) return uuid
  } catch {
    // Insecure contexts throw; fall through.
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

export function defaultLibrary(now = Date.now()): LibraryState {
  return {
    version: 1,
    folders: [
      { id: 'folder-physics', name: 'Physics', color: 'blue', createdAt: now },
      { id: 'folder-engineering', name: 'Engineering', color: 'amber', createdAt: now },
      { id: 'folder-chemistry', name: 'Chemistry', color: 'green', createdAt: now },
      { id: 'folder-computer-science', name: 'Computer Science', color: 'violet', createdAt: now },
    ],
    notes: [
      {
        id: 'default',
        title: 'My science notebook',
        folderId: null,
        persistenceKey: LEGACY_PERSISTENCE_KEY,
        pageCount: 1,
        updatedAt: now,
        createdAt: now,
      },
    ],
    lastOpenedNoteId: null,
  }
}

// ---------------------------------------------------------------------------
// Load / save

export function loadLibrary(): LibraryState {
  const store = storage()
  if (!store) {
    if (!memoryState) memoryState = defaultLibrary()
    return structuredCloneSafe(memoryState)
  }
  let raw: string | null = null
  try {
    raw = store.getItem(LIBRARY_KEY)
  } catch {
    raw = null
  }
  if (raw === null) {
    // First run: seed and persist so ids stay stable across reloads.
    const seeded = defaultLibrary()
    writeState(store, seeded)
    return seeded
  }
  try {
    const parsed = normalize(JSON.parse(raw))
    if (parsed) return parsed
  } catch {
    // Corrupt JSON falls through to defaults below.
  }
  // Unreadable library: rebuild defaults, but never overwrite the legacy notebook data.
  return defaultLibrary()
}

function structuredCloneSafe(state: LibraryState): LibraryState {
  return JSON.parse(JSON.stringify(state)) as LibraryState
}

function isQuotaError(error: unknown) {
  return (
    error instanceof Error &&
    (error.name === 'QuotaExceededError' || error.name === 'NS_ERROR_DOM_QUOTA_REACHED' || /quota/i.test(error.message))
  )
}

/** Writes state; on quota errors, sheds thumbnails (oldest first) and retries. */
function writeState(store: LibraryStorage, state: LibraryState): LibraryState {
  let candidate = state
  for (let attempt = 0; attempt <= candidate.notes.length + 1; attempt++) {
    try {
      store.setItem(LIBRARY_KEY, JSON.stringify(candidate))
      return candidate
    } catch (error) {
      if (!isQuotaError(error)) return candidate
      const withThumb = candidate.notes
        .filter((note) => note.thumbnail)
        .sort((a, b) => a.updatedAt - b.updatedAt)[0]
      if (!withThumb) return candidate
      candidate = {
        ...candidate,
        notes: candidate.notes.map((note) => {
          if (note.id !== withThumb.id) return note
          const { thumbnail: _dropped, ...rest } = note
          return rest
        }),
      }
    }
  }
  return candidate
}

export function saveLibrary(state: LibraryState): void {
  const clean = normalize(state) ?? defaultLibrary()
  const store = storage()
  let saved = clean
  if (store) saved = writeState(store, clean)
  else memoryState = structuredCloneSafe(clean)
  emitChange(saved)
}

function mutate(fn: (state: LibraryState) => LibraryState | void): LibraryState {
  const state = loadLibrary()
  const next = fn(state) ?? state
  saveLibrary(next)
  return next
}

// ---------------------------------------------------------------------------
// Folders

export function createFolder(name: string, color: FolderColor): NotebookFolder {
  const folder: NotebookFolder = {
    id: `folder-${randomId('f')}`,
    name: cleanText(name, 'Untitled folder', MAX_FOLDER_NAME_LENGTH),
    color: isFolderColor(color) ? color : 'slate',
    createdAt: Date.now(),
  }
  mutate((state) => {
    state.folders.push(folder)
  })
  return folder
}

export function updateFolder(id: string, patch: { name?: string; color?: FolderColor }): void {
  mutate((state) => {
    const folder = state.folders.find((item) => item.id === id)
    if (!folder) return
    if (patch.name !== undefined) folder.name = cleanText(patch.name, folder.name, MAX_FOLDER_NAME_LENGTH)
    if (patch.color !== undefined && isFolderColor(patch.color)) folder.color = patch.color
  })
}

/** Removes a folder; its notes move to Unfiled rather than being deleted. */
export function deleteFolder(id: string): void {
  mutate((state) => {
    state.folders = state.folders.filter((folder) => folder.id !== id)
    for (const note of state.notes) if (note.folderId === id) note.folderId = null
  })
}

// ---------------------------------------------------------------------------
// Notes

export function createNote(opts: { title?: string; folderId?: string | null; initialLessons?: LessonId[] } = {}): NotebookNote {
  const id = randomId('note')
  const now = Date.now()
  let note: NotebookNote = {
    id,
    ...(opts.initialLessons ? { initialLessons: opts.initialLessons } : {}),
    title: cleanText(opts.title, DEFAULT_NOTE_TITLE, MAX_TITLE_LENGTH),
    folderId: null,
    persistenceKey: NOTE_PERSISTENCE_PREFIX + id,
    pageCount: Math.max(1, opts.initialLessons?.length ?? 1),
    updatedAt: now,
    createdAt: now,
  }
  mutate((state) => {
    const folderId = opts.folderId
    note = {
      ...note,
      folderId: folderId && state.folders.some((folder) => folder.id === folderId) ? folderId : null,
    }
    state.notes.push(note)
  })
  return note
}

/** A regular persistent notebook. Installation is one-time; deleting it stays respected. */
export function ensureSmokeNotebook(installOnly = false): NotebookNote | null {
  const state = loadLibrary()
  const existing = state.notes.find(note => note.persistenceKey === SMOKE_PERSISTENCE_KEY)
  if (existing || (installOnly && state.smokeNotebookAdded)) return existing ?? null
  const now = Date.now()
  const note: NotebookNote = { id: SMOKE_NOTE_ID, title: 'Smoke notebook', folderId: null, persistenceKey: SMOKE_PERSISTENCE_KEY, pageCount: 5, updatedAt: now, createdAt: now }
  state.notes.push(note)
  state.smokeNotebookAdded = true
  saveLibrary(state)
  return note
}

export type NotePatch = Partial<Pick<NotebookNote, 'title' | 'folderId' | 'pageCount' | 'updatedAt' | 'thumbnail'>>

export function updateNote(id: string, patch: NotePatch): void {
  mutate((state) => {
    const note = state.notes.find((item) => item.id === id)
    if (!note) return
    if (patch.title !== undefined) note.title = cleanText(patch.title, DEFAULT_NOTE_TITLE, MAX_TITLE_LENGTH)
    if (patch.folderId !== undefined) {
      note.folderId =
        patch.folderId && state.folders.some((folder) => folder.id === patch.folderId) ? patch.folderId : null
    }
    if (patch.pageCount !== undefined && Number.isFinite(patch.pageCount)) {
      note.pageCount = Math.max(1, Math.round(patch.pageCount))
    }
    if (patch.updatedAt !== undefined && Number.isFinite(patch.updatedAt)) note.updatedAt = patch.updatedAt
    if ('thumbnail' in patch) {
      const thumbnail = cleanThumbnail(patch.thumbnail)
      if (thumbnail) note.thumbnail = thumbnail
      else if (patch.thumbnail === undefined || patch.thumbnail === '') delete note.thumbnail
      // An oversized/invalid thumbnail is ignored, keeping the previous one.
    }
  })
}

export function touchNote(id: string): void {
  mutate((state) => {
    const note = state.notes.find((item) => item.id === id)
    if (!note) return
    note.updatedAt = Math.max(Date.now(), note.updatedAt + 1)
    state.lastOpenedNoteId = id
  })
}

/** tldraw IndexedDB database name for a note. */
export function noteDatabaseName(persistenceKey: string) {
  return TLDRAW_DB_PREFIX + persistenceKey
}

function deleteNoteDocument(persistenceKey: string) {
  const dbName = noteDatabaseName(persistenceKey)
  try {
    const idb = (globalThis as { indexedDB?: IDBFactory }).indexedDB
    idb?.deleteDatabase(dbName)
  } catch {
    // Best effort only.
  }
  // Keep tldraw's own db-name index tidy.
  const store = storage()
  if (!store) return
  try {
    const raw = store.getItem(TLDRAW_DB_INDEX_KEY)
    if (!raw) return
    const names = JSON.parse(raw)
    if (Array.isArray(names) && names.includes(dbName)) {
      store.setItem(TLDRAW_DB_INDEX_KEY, JSON.stringify(names.filter((name) => name !== dbName)))
    }
  } catch {
    // Ignore malformed tldraw metadata.
  }
}

export function deleteNote(id: string): void {
  let removed: NotebookNote | undefined
  mutate((state) => {
    removed = state.notes.find((note) => note.id === id)
    if (!removed) return
    state.notes = state.notes.filter((note) => note.id !== id)
    if (state.lastOpenedNoteId === id) state.lastOpenedNoteId = null
  })
  if (removed) {
    deleteNoteDocument(removed.persistenceKey)
    const key = removed.persistenceKey
    // Version history lives in its own IndexedDB; drop it with the note (best effort).
    void import('./history/historyStore')
      .then((m) => m.deleteNoteHistory(key))
      .catch(() => {})
  }
}

// ---------------------------------------------------------------------------
// Queries + formatting

export type FolderFilter = 'all' | 'unfiled' | string

export function recentNotes(state: LibraryState, query = '', folderFilter: FolderFilter = 'all'): NotebookNote[] {
  const needle = query.replace(/\s+/g, ' ').trim().toLocaleLowerCase()
  return state.notes
    .filter((note) => {
      if (folderFilter === 'unfiled' && note.folderId !== null) return false
      if (folderFilter !== 'all' && folderFilter !== 'unfiled' && note.folderId !== folderFilter) return false
      return !needle || note.title.toLocaleLowerCase().includes(needle)
    })
    .sort((a, b) => b.updatedAt - a.updatedAt || b.createdAt - a.createdAt)
}

export function folderNoteCounts(state: LibraryState): { unfiled: number; byFolder: Record<string, number> } {
  const byFolder: Record<string, number> = {}
  let unfiled = 0
  for (const note of state.notes) {
    if (note.folderId === null) unfiled++
    else byFolder[note.folderId] = (byFolder[note.folderId] ?? 0) + 1
  }
  return { unfiled, byFolder }
}

const MINUTE = 60_000
const HOUR = 60 * MINUTE

function startOfDay(time: number) {
  const date = new Date(time)
  date.setHours(0, 0, 0, 0)
  return date.getTime()
}

let relativeFormatter: Intl.RelativeTimeFormat | null = null

export function formatRelativeTime(timestamp: number, now = Date.now()): string {
  if (!Number.isFinite(timestamp)) return ''
  const diff = now - timestamp
  if (diff < MINUTE) return 'Just now'
  relativeFormatter ??= new Intl.RelativeTimeFormat('en', { numeric: 'always', style: 'long' })
  if (diff < HOUR) return relativeFormatter.format(-Math.floor(diff / MINUTE), 'minute')
  const today = startOfDay(now)
  if (timestamp >= today) return relativeFormatter.format(-Math.floor(diff / HOUR), 'hour')
  const yesterday = startOfDay(today - 1)
  if (timestamp >= yesterday) return 'Yesterday'
  const date = new Date(timestamp)
  const sameYear = date.getFullYear() === new Date(now).getFullYear()
  return date.toLocaleDateString('en-US', sameYear ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' })
}

/** Resets module caches (tests only). */
export function __resetLibraryForTests() {
  memoryState = null
  storageOverride = undefined
}
