import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { ensureGuidedNotebook } from './guidedNotebook'
import { __resetLibraryForTests, createNote, deleteNote, loadLibrary, setLibraryStorage } from './libraryStore'
import { LESSON_IDS } from '../lessons/catalog'
afterEach(__resetLibraryForTests)
test('upgrades existing libraries once, preserves notes and respects deletion', () => {
  setLibraryStorage(null)
  const existing = createNote({ title: 'My existing work' })
  const upgraded = ensureGuidedNotebook()
  assert.deepEqual(upgraded.notes.find(n => n.id === existing.id), existing)
  assert.deepEqual(upgraded.notes.find(n => n.id === 'guided-lessons')?.initialLessons, [...LESSON_IDS])
  assert.equal(ensureGuidedNotebook().notes.filter(n => n.id === 'guided-lessons').length, 1)
  deleteNote('guided-lessons')
  assert.equal(ensureGuidedNotebook().notes.some(n => n.id === 'guided-lessons'), false)
})
test('selected lesson identities survive storage without adding unselected pages', () => {
  setLibraryStorage(null)
  const note = createNote({ title: 'My choices', initialLessons: ['gears', 'engine'] })
  assert.deepEqual(loadLibrary().notes.find(n => n.id === note.id)?.initialLessons, ['gears', 'engine'])
})
