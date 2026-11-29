import { useCallback, useEffect, useRef, useState } from 'react'
import { Box, type Editor, type TLPageId, type TLRecord } from 'tldraw'
import { captureDocumentSnapshot } from '../../collab/protocol'
import {
  AUTO_IDLE_MS,
  AUTO_MIN_GAP_MS,
  diffRecords,
  hasChanges,
  recentAiPrompt,
  type CheckpointKind,
  type CheckpointMeta,
} from './historyCore'
import { listCheckpoints, loadCheckpointRecords, saveCheckpoint } from './historyStore'

function newId() {
  return `cp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
}

async function renderThumbnail(editor: Editor): Promise<string | undefined> {
  try {
    const ids = [...editor.getPageShapeIds(editor.getCurrentPageId())]
    if (!ids.length) return undefined
    const { blob } = await editor.toImage(ids, {
      format: 'jpeg',
      bounds: new Box(0, 0, 960, 1320),
      background: true,
      padding: 0,
      scale: 0.16,
      pixelRatio: 1,
      quality: 0.7,
    })
    return await new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result))
      reader.onerror = () => reject(reader.error)
      reader.readAsDataURL(blob)
    })
  } catch {
    return undefined
  }
}

export interface NoteHistory {
  checkpoints: CheckpointMeta[]
  ready: boolean
  error: string
  saveVersion: (message: string) => Promise<CheckpointMeta | null>
  restore: (id: string) => Promise<void>
  refresh: () => Promise<void>
}

/**
 * Entire-style checkpoints for a notebook: automatic snapshots while you work, named versions on
 * demand, AI changes linked to the prompt that caused them, and non-destructive (undoable) restore.
 */
export function useNoteHistory(editor: Editor | null, noteKey: string): NoteHistory {
  const [checkpoints, setCheckpoints] = useState<CheckpointMeta[]>([])
  const [ready, setReady] = useState(false)
  const [error, setError] = useState('')
  const baseline = useRef<TLRecord[] | null>(null)
  const lastAutoAt = useRef(0)
  const dirty = useRef({ changed: false, remote: false })
  const saving = useRef<Promise<CheckpointMeta | null> | null>(null)
  const restoring = useRef(false)

  const refresh = useCallback(async () => {
    try {
      setCheckpoints(await listCheckpoints(noteKey))
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Version history is unavailable.')
    }
  }, [noteKey])

  /** Takes a checkpoint if (or, for manual saves, even if not) the notebook changed since the last one. */
  const checkpoint = useCallback(
    async (kind: CheckpointKind, message = '', force = false): Promise<CheckpointMeta | null> => {
      if (!editor || !baseline.current) return null
      // Serialize checkpoint writes so diffs always chain correctly.
      if (saving.current) await saving.current.catch(() => null)
      const run = (async () => {
        const records = captureDocumentSnapshot(editor).records
        const summary = diffRecords(baseline.current ?? [], records)
        if (!force && !hasChanges(summary)) {
          dirty.current = { changed: false, remote: false }
          return null
        }
        let finalKind = kind
        let prompt: string | undefined
        let promptSource: CheckpointMeta['promptSource']
        if (summary.aiShapes > 0 && kind === 'auto') {
          finalKind = 'ai'
          const entry = recentAiPrompt()
          if (entry) {
            prompt = entry.text
            promptSource = entry.source
          }
        } else if (kind === 'auto' && dirty.current.remote) {
          finalKind = 'collab'
        }
        const meta: CheckpointMeta = {
          id: newId(),
          noteKey,
          createdAt: Date.now(),
          kind: finalKind,
          message: message.trim().slice(0, 120),
          summary,
          ...(prompt ? { prompt, promptSource } : {}),
          shapeCount: records.filter((r) => r.typeName === 'shape').length,
          pageCount: records.filter((r) => r.typeName === 'page').length,
          thumbnail: await renderThumbnail(editor),
        }
        await saveCheckpoint(meta, records)
        baseline.current = records
        dirty.current = { changed: false, remote: false }
        if (kind === 'auto') lastAutoAt.current = Date.now()
        setCheckpoints((list) => [meta, ...list.filter((c) => c.id !== meta.id)])
        return meta
      })()
      saving.current = run
      try {
        return await run
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not save a version.')
        return null
      } finally {
        if (saving.current === run) saving.current = null
      }
    },
    [editor, noteKey]
  )

  // Load history and establish the baseline the next checkpoint is diffed against.
  useEffect(() => {
    if (!editor) return
    let cancelled = false
    setReady(false)
    setError('')
    baseline.current = null
    ;(async () => {
      try {
        const list = await listCheckpoints(noteKey)
        if (cancelled) return
        setCheckpoints(list)
        const latest = list[0] ? await loadCheckpointRecords(list[0].id) : null
        if (cancelled) return
        if (latest) {
          baseline.current = latest.records
        } else {
          // First time: record where the notebook started so the first edit can be rewound.
          baseline.current = []
          const current = captureDocumentSnapshot(editor).records
          if (current.some((r) => r.typeName === 'shape')) await checkpoint('auto', 'Notebook when history began', true)
          else baseline.current = current
        }
        // The first edit after opening is checkpointed promptly; later ones are spaced out.
        lastAutoAt.current = 0
        // Edits made while history loaded are picked up by the next idle checkpoint.
        if (hasChanges(diffRecords(baseline.current ?? [], captureDocumentSnapshot(editor).records))) {
          dirty.current.changed = true
        }
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Version history is unavailable.')
      } finally {
        if (!cancelled) setReady(true)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [editor, noteKey, checkpoint])

  // Automatic checkpoints after a quiet moment; AI and collaborator changes are never throttled.
  useEffect(() => {
    if (!editor) return
    let timer: ReturnType<typeof setTimeout> | null = null
    let aiTouched = false
    const schedule = (delay: number) => {
      if (timer) clearTimeout(timer)
      timer = setTimeout(tick, delay)
    }
    const tick = () => {
      timer = null
      if (!dirty.current.changed || restoring.current || !baseline.current) return
      if (editor.inputs.isPointing || editor.getEditingShapeId()) return schedule(1500)
      const sinceLast = Date.now() - lastAutoAt.current
      if (!aiTouched && !dirty.current.remote && sinceLast < AUTO_MIN_GAP_MS) {
        return schedule(AUTO_MIN_GAP_MS - sinceLast)
      }
      aiTouched = false
      void checkpoint('auto')
    }
    const unsubscribe = editor.store.listen(
      ({ changes, source }) => {
        if (restoring.current) return
        let relevant = false
        for (const record of [
          ...Object.values(changes.added),
          ...Object.values(changes.updated).map(([, to]) => to),
          ...Object.values(changes.removed),
        ]) {
          if (record.typeName !== 'shape' && record.typeName !== 'page') continue
          relevant = true
          if ((record as { meta?: { ai?: unknown } }).meta?.ai === true) aiTouched = true
        }
        if (!relevant) return
        dirty.current.changed = true
        if (source === 'remote') dirty.current.remote = true
        schedule(AUTO_IDLE_MS)
      },
      { scope: 'document' }
    )
    // Leaving the page or app: capture unsaved work (best effort).
    const flush = () => {
      if (document.visibilityState === 'hidden' && dirty.current.changed) void checkpoint('auto')
    }
    document.addEventListener('visibilitychange', flush)
    return () => {
      unsubscribe()
      document.removeEventListener('visibilitychange', flush)
      if (timer) clearTimeout(timer)
      if (dirty.current.changed) void checkpoint('auto')
    }
  }, [editor, checkpoint])

  const saveVersion = useCallback(
    (message: string) => checkpoint('manual', message || 'Saved version', true),
    [checkpoint]
  )

  /** Rewinds the notebook to a checkpoint. Current work is checkpointed first and Undo reverts it. */
  const restore = useCallback(
    async (id: string) => {
      if (!editor) return
      const loaded = await loadCheckpointRecords(id)
      if (!loaded) throw new Error('That version is no longer available.')
      // Never lose work: snapshot the present before rewinding.
      if (dirty.current.changed) await checkpoint('auto', 'Before restoring an earlier version')
      const target = loaded.records
      const targetIds = new Set(target.map((r) => String(r.id)))
      const targetPages = target.filter((r) => r.typeName === 'page')
      restoring.current = true
      try {
        editor.markHistoryStoppingPoint('restore-version')
        editor.run(
          () => {
            const current = captureDocumentSnapshot(editor).records
            const existingPages = new Set(editor.getPages().map((p) => String(p.id)))
            const missingPages = targetPages.filter((p) => !existingPages.has(String(p.id)))
            if (missingPages.length) editor.store.put(missingPages)
            if (targetPages.length && !targetIds.has(String(editor.getCurrentPageId()))) {
              editor.setCurrentPage(targetPages[0].id as TLPageId)
            }
            const staleShapes = current
              .filter((r) => r.typeName === 'shape' && !targetIds.has(String(r.id)))
              .map((r) => r.id)
            if (staleShapes.length) editor.store.remove(staleShapes)
            const put = target.filter((r) => r.typeName !== 'page' || existingPages.has(String(r.id)))
            if (put.length) editor.store.put(put)
            const stalePages = current
              .filter((r) => r.typeName === 'page' && !targetIds.has(String(r.id)))
              .map((r) => r.id)
            if (stalePages.length && targetPages.length) editor.store.remove(stalePages)
          },
          { ignoreShapeLock: true }
        )
      } finally {
        restoring.current = false
      }
      const when = new Date(loaded.meta.createdAt).toLocaleString([], {
        weekday: 'short',
        hour: '2-digit',
        minute: '2-digit',
      })
      await checkpoint('restore', `Restored version from ${when}`, true)
    },
    [editor, checkpoint]
  )

  return { checkpoints, ready, error, saveVersion, restore, refresh }
}
