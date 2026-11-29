import { LESSON_IDS } from '../lessons/catalog'
import { loadLibrary, saveLibrary, type LibraryState } from './libraryStore'
/** One-time library upgrade. Existing notebooks and their documents remain untouched. */
export function ensureGuidedNotebook(): LibraryState {
  const library = loadLibrary()
  if (library.guidedNotebookSeeded) return library
  const now = Date.now()
  library.notes.push({
    id: 'guided-lessons', title: 'Five guided lessons', folderId: null,
    persistenceKey: 'markr-guided-lessons-v1', initialLessons: [...LESSON_IDS],
    pageCount: 5, createdAt: now, updatedAt: now,
  })
  library.guidedNotebookSeeded = true
  saveLibrary(library)
  return library
}
