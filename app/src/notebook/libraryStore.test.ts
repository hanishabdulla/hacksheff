import assert from 'node:assert/strict'
import { afterEach, beforeEach, test } from 'node:test'
import {
  __resetLibraryForTests,
  createFolder,
  createNote,
  ensureSmokeNotebook,
  SMOKE_PERSISTENCE_KEY,
  defaultLibrary,
  deleteFolder,
  deleteNote,
  folderNoteCounts,
  FOLDER_COLORS,
  formatRelativeTime,
  LEGACY_PERSISTENCE_KEY,
  LIBRARY_CHANGE_EVENT,
  LIBRARY_KEY,
  loadLibrary,
  MAX_THUMBNAIL_CHARS,
  MAX_TITLE_LENGTH,
  noteDatabaseName,
  recentNotes,
  saveLibrary,
  setLibraryStorage,
  touchNote,
  updateFolder,
  updateNote,
  type LibraryStorage,
} from './libraryStore'

class MemoryStorage implements LibraryStorage {
  data = new Map<string, string>()
  constructor(private quota = Infinity) {}
  getItem(key: string) {
    return this.data.get(key) ?? null
  }
  setItem(key: string, value: string) {
    if (value.length > this.quota) {
      const error = new Error('The quota has been exceeded.')
      error.name = 'QuotaExceededError'
      throw error
    }
    this.data.set(key, value)
  }
  removeItem(key: string) {
    this.data.delete(key)
  }
}

let store: MemoryStorage

beforeEach(() => {
  __resetLibraryForTests()
  store = new MemoryStorage()
  setLibraryStorage(store)
})

afterEach(() => {
  __resetLibraryForTests()
})

test('folder palette matches the design spec', () => {
  assert.deepEqual(
    FOLDER_COLORS.map((color) => [color.id, color.hex, color.softBg]),
    [
      ['blue', '#3b82f6', '#eff6ff'],
      ['amber', '#f59e0b', '#fffbeb'],
      ['green', '#10b981', '#ecfdf5'],
      ['violet', '#8b5cf6', '#f5f3ff'],
      ['red', '#ef4444', '#fef2f2'],
      ['pink', '#ec4899', '#fdf2f8'],
      ['teal', '#14b8a6', '#f0fdfa'],
      ['slate', '#64748b', '#f1f5f9'],
    ]
  )
})

test('seeds default folders and migrates the legacy notebook without copying', () => {
  const state = loadLibrary()
  assert.equal(state.version, 1)
  assert.deepEqual(
    state.folders.map((folder) => [folder.name, folder.color]),
    [
      ['Physics', 'blue'],
      ['Engineering', 'amber'],
      ['Chemistry', 'green'],
      ['Computer Science', 'violet'],
    ]
  )
  assert.equal(state.notes.length, 1)
  const [note] = state.notes
  assert.equal(note.id, 'default')
  assert.equal(note.title, 'My science notebook')
  assert.equal(note.folderId, null)
  assert.equal(note.persistenceKey, LEGACY_PERSISTENCE_KEY)
  assert.equal(note.pageCount, 1)
  // Seed is persisted so folder ids stay stable.
  assert.ok(store.getItem(LIBRARY_KEY))
  assert.deepEqual(loadLibrary().folders, state.folders)
})

test('works without any storage (Node / locked-down browsers)', () => {
  setLibraryStorage(null)
  const note = createNote({ title: 'In memory' })
  const state = loadLibrary()
  assert.ok(state.notes.some((item) => item.id === note.id))
  assert.equal(store.getItem(LIBRARY_KEY), null)
})

test('corrupt or foreign data falls back to defaults', () => {
  store.setItem(LIBRARY_KEY, '{not json')
  assert.equal(loadLibrary().notes[0].id, 'default')
  store.setItem(LIBRARY_KEY, JSON.stringify({ version: 9, notes: [] }))
  assert.equal(loadLibrary().notes[0].id, 'default')
})

test('sanitizes stored records', () => {
  store.setItem(
    LIBRARY_KEY,
    JSON.stringify({
      version: 1,
      folders: [
        { id: 'f1', name: '  Bio  ', color: 'neon', createdAt: 5 },
        { id: 'f1', name: 'dup', color: 'blue' },
        { name: 'no id' },
      ],
      notes: [
        { id: 'n1', title: '', folderId: 'missing', persistenceKey: 'k1', pageCount: -3, updatedAt: 10, createdAt: 5 },
        { id: 'n2', title: 'ok', folderId: 'f1', persistenceKey: 'k2', thumbnail: 'javascript:alert(1)' },
        { id: 'n3', title: 'no key' },
      ],
      lastOpenedNoteId: 'gone',
    })
  )
  const state = loadLibrary()
  assert.deepEqual(
    state.folders.map((folder) => [folder.id, folder.name, folder.color]),
    [['f1', 'Bio', 'slate']]
  )
  assert.equal(state.notes.length, 2)
  assert.equal(state.notes[0].title, 'Untitled note')
  assert.equal(state.notes[0].folderId, null)
  assert.equal(state.notes[0].pageCount, 1)
  assert.equal(state.notes[1].folderId, 'f1')
  assert.equal(state.notes[1].thumbnail, undefined)
  assert.equal(state.lastOpenedNoteId, null)
})

test('createNote assigns ids, persistence keys, titles and validated folders', () => {
  const physics = loadLibrary().folders[0]
  const a = createNote()
  const b = createNote({ title: '  Waves   and optics ', folderId: physics.id })
  const c = createNote({ folderId: 'does-not-exist' })
  assert.notEqual(a.id, b.id)
  assert.equal(a.title, 'Untitled note')
  assert.equal(a.persistenceKey, `markr-note-${a.id}`)
  assert.equal(b.title, 'Waves and optics')
  assert.equal(b.folderId, physics.id)
  assert.equal(c.folderId, null)
  const stored = loadLibrary()
  assert.equal(stored.notes.length, 4)
  assert.deepEqual(stored.notes.find((note) => note.id === b.id), b)
})

test('updateNote caps titles, validates folders and guards thumbnails', () => {
  const note = createNote()
  updateNote(note.id, { title: 'x'.repeat(200), pageCount: 3.6 })
  let stored = loadLibrary().notes.find((item) => item.id === note.id)!
  assert.equal(stored.title.length, MAX_TITLE_LENGTH)
  assert.equal(stored.pageCount, 4)

  const thumb = 'data:image/png;base64,' + 'A'.repeat(1000)
  updateNote(note.id, { thumbnail: thumb })
  stored = loadLibrary().notes.find((item) => item.id === note.id)!
  assert.equal(stored.thumbnail, thumb)

  // Oversized thumbnails are ignored, keeping the previous one.
  updateNote(note.id, { thumbnail: 'data:image/png;base64,' + 'B'.repeat(MAX_THUMBNAIL_CHARS) })
  stored = loadLibrary().notes.find((item) => item.id === note.id)!
  assert.equal(stored.thumbnail, thumb)

  updateNote(note.id, { thumbnail: undefined })
  stored = loadLibrary().notes.find((item) => item.id === note.id)!
  assert.equal(stored.thumbnail, undefined)

  updateNote(note.id, { folderId: 'nope' })
  assert.equal(loadLibrary().notes.find((item) => item.id === note.id)!.folderId, null)
  const folder = createFolder('Maths', 'teal')
  updateNote(note.id, { folderId: folder.id })
  assert.equal(loadLibrary().notes.find((item) => item.id === note.id)!.folderId, folder.id)

  // Unknown ids are a no-op.
  assert.doesNotThrow(() => updateNote('missing', { title: 'x' }))
})

test('touchNote bumps updatedAt and records the last opened note', () => {
  const note = createNote()
  updateNote(note.id, { updatedAt: 1000 })
  touchNote(note.id)
  const state = loadLibrary()
  const stored = state.notes.find((item) => item.id === note.id)!
  assert.ok(stored.updatedAt > 1000)
  assert.equal(state.lastOpenedNoteId, note.id)
})

test('folder CRUD: create, rename, recolor, delete moves notes to Unfiled', () => {
  const folder = createFolder('  Biology ', 'pink')
  assert.equal(folder.name, 'Biology')
  assert.equal(folder.color, 'pink')
  updateFolder(folder.id, { name: 'Cell biology', color: 'red' })
  let stored = loadLibrary().folders.find((item) => item.id === folder.id)!
  assert.equal(stored.name, 'Cell biology')
  assert.equal(stored.color, 'red')
  // Blank names keep the old name.
  updateFolder(folder.id, { name: '   ' })
  stored = loadLibrary().folders.find((item) => item.id === folder.id)!
  assert.equal(stored.name, 'Cell biology')

  const note = createNote({ folderId: folder.id })
  deleteFolder(folder.id)
  const state = loadLibrary()
  assert.equal(state.folders.some((item) => item.id === folder.id), false)
  assert.equal(state.notes.find((item) => item.id === note.id)!.folderId, null)
})

test('deleteNote removes notes, clears lastOpened and allows an empty library', () => {
  const note = createNote()
  touchNote(note.id)
  deleteNote(note.id)
  let state = loadLibrary()
  assert.equal(state.notes.some((item) => item.id === note.id), false)
  assert.equal(state.lastOpenedNoteId, null)

  deleteNote('default')
  state = loadLibrary()
  assert.equal(state.notes.length, 0)
  // An empty library stays empty: it is not re-seeded.
  assert.equal(loadLibrary().notes.length, 0)
})

test('deleteNote best-effort deletes the tldraw IndexedDB document', () => {
  const deleted: string[] = []
  const original = (globalThis as { indexedDB?: unknown }).indexedDB
  ;(globalThis as { indexedDB?: unknown }).indexedDB = {
    deleteDatabase: (name: string) => {
      deleted.push(name)
      return {}
    },
  }
  try {
    const note = createNote()
    const dbName = noteDatabaseName(note.persistenceKey)
    store.setItem('TLDRAW_DB_NAME_INDEX_v2', JSON.stringify(['other', dbName]))
    deleteNote(note.id)
    assert.deepEqual(deleted, [`TLDRAW_DOCUMENT_v2markr-note-${note.id}`])
    assert.deepEqual(JSON.parse(store.getItem('TLDRAW_DB_NAME_INDEX_v2')!), ['other'])
  } finally {
    ;(globalThis as { indexedDB?: unknown }).indexedDB = original
  }
})

test('recentNotes sorts by updatedAt and filters by query and folder', () => {
  const physics = loadLibrary().folders[0]
  const a = createNote({ title: 'Kinematics', folderId: physics.id })
  const b = createNote({ title: 'Organic reactions' })
  const c = createNote({ title: 'Kinetic energy', folderId: physics.id })
  updateNote('default', { updatedAt: 100 })
  updateNote(a.id, { updatedAt: 300 })
  updateNote(b.id, { updatedAt: 400 })
  updateNote(c.id, { updatedAt: 200 })
  const state = loadLibrary()
  assert.deepEqual(
    recentNotes(state).map((note) => note.id),
    [b.id, a.id, c.id, 'default']
  )
  assert.deepEqual(
    recentNotes(state, '  KINE ').map((note) => note.id),
    [a.id, c.id]
  )
  assert.deepEqual(
    recentNotes(state, '', 'unfiled').map((note) => note.id),
    [b.id, 'default']
  )
  assert.deepEqual(
    recentNotes(state, 'energy', physics.id).map((note) => note.id),
    [c.id]
  )
  assert.deepEqual(folderNoteCounts(state), { unfiled: 2, byFolder: { [physics.id]: 2 } })
  // recentNotes never mutates the stored order.
  assert.equal(state.notes[0].id, 'default')
})

test('saveLibrary dispatches the change event when a window-like target exists', () => {
  const target = new EventTarget()
  const g = globalThis as unknown as Record<string, unknown>
  const original = g.dispatchEvent
  g.dispatchEvent = target.dispatchEvent.bind(target)
  let detail: unknown
  target.addEventListener(LIBRARY_CHANGE_EVENT, (event) => {
    detail = (event as CustomEvent).detail
  })
  try {
    createFolder('Events', 'blue')
    assert.ok(detail && (detail as { folders: { name: string }[] }).folders.some((f) => f.name === 'Events'))
  } finally {
    if (original === undefined) delete g.dispatchEvent
    else g.dispatchEvent = original
  }
})

test('saveLibrary sheds thumbnails when storage quota is exceeded', () => {
  const base = defaultLibrary(1)
  const thumb = 'data:image/png;base64,' + 'C'.repeat(5000)
  base.notes.push(
    { id: 'old', title: 'Old', folderId: null, persistenceKey: 'k-old', pageCount: 1, updatedAt: 2, createdAt: 1, thumbnail: thumb },
    { id: 'new', title: 'New', folderId: null, persistenceKey: 'k-new', pageCount: 1, updatedAt: 9, createdAt: 1, thumbnail: thumb }
  )
  const limited = new MemoryStorage(JSON.stringify(base).length - 2000)
  setLibraryStorage(limited)
  saveLibrary(base)
  const state = loadLibrary()
  assert.equal(state.notes.find((note) => note.id === 'old')!.thumbnail, undefined)
  assert.equal(state.notes.find((note) => note.id === 'new')!.thumbnail, thumb)
})

test('formatRelativeTime', () => {
  const now = new Date(2026, 10, 29, 15, 30).getTime()
  assert.equal(formatRelativeTime(now, now), 'Just now')
  assert.equal(formatRelativeTime(now - 20_000, now), 'Just now')
  assert.equal(formatRelativeTime(now + 60_000, now), 'Just now')
  assert.equal(formatRelativeTime(now - 60_000, now), '1 minute ago')
  assert.equal(formatRelativeTime(now - 42 * 60_000, now), '42 minutes ago')
  assert.equal(formatRelativeTime(now - 3 * 3_600_000, now), '3 hours ago')
  assert.equal(formatRelativeTime(new Date(2026, 10, 29, 0, 5).getTime(), now), '15 hours ago')
  assert.equal(formatRelativeTime(new Date(2026, 10, 28, 23, 0).getTime(), now), 'Yesterday')
  assert.equal(formatRelativeTime(new Date(2026, 10, 28, 1, 0).getTime(), now), 'Yesterday')
  assert.equal(formatRelativeTime(new Date(2026, 10, 27, 12, 0).getTime(), now), 'Nov 27')
  assert.equal(formatRelativeTime(new Date(2026, 0, 3, 12, 0).getTime(), now), 'Jan 3')
  assert.equal(formatRelativeTime(new Date(2025, 11, 31, 12, 0).getTime(), now), 'Dec 31, 2025')
  assert.equal(formatRelativeTime(Number.NaN, now), '')
})

test('Smoke notebook is independent, installed once, editable and explicitly reopenable', () => {
 const science = loadLibrary().notes[0]
 const smoke = ensureSmokeNotebook(true)!
 assert.equal(smoke.title, 'Smoke notebook'); assert.equal(smoke.pageCount, 5)
 assert.equal(smoke.persistenceKey, SMOKE_PERSISTENCE_KEY); assert.notEqual(smoke.persistenceKey, science.persistenceKey)
 assert.deepEqual(loadLibrary().notes.find(n => n.id === science.id), science)
 assert.equal(ensureSmokeNotebook()!.id, smoke.id); assert.equal(loadLibrary().notes.length, 2)
 updateNote(smoke.id, {title:'My smoke notes',pageCount:6})
 assert.equal(ensureSmokeNotebook(true)!.title, 'My smoke notes'); assert.equal(ensureSmokeNotebook()!.pageCount, 6)
 deleteNote(smoke.id); assert.equal(ensureSmokeNotebook(true), null, 'Reload must respect an ordinary notebook deletion')
 assert.equal(loadLibrary().notes.length, 1)
 assert.equal(ensureSmokeNotebook()!.title, 'Smoke notebook', 'Explicit menu selection can create a fresh notebook')
})
