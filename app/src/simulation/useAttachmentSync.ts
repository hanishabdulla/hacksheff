import { useEffect, useRef, useState } from 'react'
import type { Editor, TLPageId, TLShapeId } from 'tldraw'
import type { DiagramSelection } from '../worlds/contracts'
import type { TutorStyle } from '../ai/geminiSession'
import { withAbort } from '../ai/cancellation'
import { recordStage } from '../ai/diagnostics'
import { captureSelection } from '../worlds/selection'
import { createDiagramSynchronizer, LatestRequestGate } from '../worlds/synchronization'
import { isNetworkBlocked, OFF_GRID_CHANGE_EVENT } from '../notebook/offGrid'
import type { AttachmentShape } from '../notebook/AttachmentShape'
import type { ScientificScene, SceneInput } from './contracts'
import { normalizeScene } from './validation'
import { mergeUserParameters, parameterBindingKey, readParameterValue } from './parameters'
import {
  type AttachmentAssociation,
  type AttachmentSyncStatus,
  type AttachmentLink,
  persistAttachmentLink,
  readAttachmentAssociation,
  setAttachmentSyncStatus,
  sourceFingerprint,
} from './associations'

export interface AttachmentInterpretRequest {
  apiKey: string
  model: string
  tutorStyle: TutorStyle
  prompt: string
  selection: DiagramSelection
  previousScene: ScientificScene
  currentScene: ScientificScene
  signal: AbortSignal
  useProxy?: boolean
}
export interface AttachmentSceneApplication {
  attachmentId: TLShapeId
  pageId: TLPageId
  selection: DiagramSelection
  scene: ScientificScene
  sourceScene: ScientificScene
  isCurrent: () => boolean
}
export interface AttachmentSyncOptions {
  editor: Editor | null
  apiKey: string
  proxyAvailable?: boolean
  model: string
  tutorStyle: TutorStyle
  interpret: (
    request: AttachmentInterpretRequest
  ) => Promise<{ intent: string; message: string; scene: SceneInput | null }>
  applyScene: (request: AttachmentSceneApplication) => Promise<unknown>
  onError?: (message: string, attachmentId: TLShapeId) => void
  maxAssociations?: number
  debounceMs?: number
}
export interface AttachmentSyncState {
  syncingIds: Set<TLShapeId>
  errors: Record<string, string>
}
interface Entry {
  association: AttachmentAssociation
  gate: LatestRequestGate
  watcher: ReturnType<typeof createDiagramSynchronizer>
  selection: DiagramSelection
  pending: boolean
  running: boolean
  disposed: boolean
  status: AttachmentSyncStatus
  signature: string
}
export interface AssociationManagerDependencies {
  capture?: typeof captureSelection
  watch?: typeof createDiagramSynchronizer
}
const equalParameter = (a: unknown, b: unknown) =>
  typeof a === 'number' && typeof b === 'number'
    ? Math.abs(a - b) <= 1e-5 * Math.max(1, Math.abs(a))
    : a === b
const cleanError = (error: unknown, key: string) => {
  const message =
    error instanceof Error
      ? error.message
      : 'Could not update this model. Its last valid scene is preserved.'
  return (key ? message.replaceAll(key, '[redacted]') : message).slice(0, 280)
}
/** Independent jobs and observers per saved attachment. No current Explore selection is required. */
export function createAttachmentAssociationManager(
  editor: Editor,
  options: () => AttachmentSyncOptions,
  onState: (state: AttachmentSyncState) => void = () => {},
  dependencies: AssociationManagerDependencies = {}
) {
  const entries = new Map<TLShapeId, Entry>()
  const capture = dependencies.capture || captureSelection,
    watch = dependencies.watch || createDiagramSynchronizer
  const queue: Array<() => Promise<void>> = []
  let active = 0,
    disposed = false,
    refreshing = false,
    lastPublished = ''
  const online = () => !isNetworkBlocked()
  const canInterpret = () => online() && Boolean(options().apiKey.trim() || options().proxyAvailable)
  const configurationKey = () => JSON.stringify([options().apiKey, options().model, options().proxyAvailable, online()])
  let configuration = configurationKey()
  const publish = () => {
    const syncingIds = new Set<TLShapeId>(),
      errors: Record<string, string> = {}
    for (const [id, entry] of entries) {
      if (['waiting', 'syncing', 'preview'].includes(entry.status)) syncingIds.add(id)
      const shape = editor.getShape<AttachmentShape>(id)
      const state = shape?.meta.chalkSync as { error?: string } | undefined
      if (state?.error) errors[id] = state.error
    }
    const signature = JSON.stringify([[...syncingIds].sort(), errors])
    if (signature !== lastPublished) {
      lastPublished = signature
      onState({ syncingIds, errors })
    }
  }
  const status = (entry: Entry, value: AttachmentSyncStatus, message = '') => {
    if (entry.disposed) return
    entry.status = value
    setAttachmentSyncStatus(editor, entry.association.attachmentId, value, message)
    publish()
  }
  const drain = () => {
    while (!disposed && active < 2 && queue.length) {
      const job = queue.shift()!
      active++
      void job().finally(() => {
        active--
        drain()
      })
    }
  }
  const isLive = (entry: Entry, revision: number) =>
    !disposed &&
    !entry.disposed &&
    entries.get(entry.association.attachmentId) === entry &&
    entry.gate.isCurrent(revision) &&
    editor.getCurrentPageId() === entry.association.pageId &&
    editor.getShape(entry.association.attachmentId)?.type === 'attachment'
  const schedule = (entry: Entry, selection: DiagramSelection) => {
    if (entry.disposed || disposed) return
    entry.selection = { ...selection, imageDataUrl: '' }
    entry.pending = true
    // Persist membership even while offline, while retaining the last interpreted fingerprint.
    const shape = editor.getShape<AttachmentShape>(entry.association.attachmentId)
    if (shape?.type !== 'attachment') return
    const latest = readAttachmentAssociation(editor, shape)
    if (latest) entry.association = { ...latest, selection: entry.selection }
    const link = { ...entry.association.link, sourceBounds: { ...selection.bounds } }
    entry.association.link = link
    persistAttachmentLink(editor, entry.association.attachmentId, link, selection)
    if (!selection.shapeIds.length) {
      status(entry, 'error', 'The source drawing was removed. The last valid model is preserved.')
      return
    }
    const current = options()
    if (!canInterpret()) {
      entry.gate.cancel()
      entry.running = false
      status(entry, 'paused')
      return
    }
    const request = entry.gate.next()
    entry.pending = false
    entry.running = true
    status(entry, 'waiting')
    queue.push(async () => {
      if (!isLive(entry, request.revision)) return
      status(entry, 'syncing')
      try {
        const started = performance.now()
        let captured: DiagramSelection
        try {
          captured = await withAbort(capture(editor, selection), request.signal)
        } catch (error) {
          if (!isLive(entry, request.revision) || request.signal.aborted ||
            !(error instanceof Error) || !/took too long|asset.*load|font.*load/i.test(error.message)) throw error
          recordStage({ stage: 'capture', ms: performance.now() - started, outcome: 'error', attempt: 1 })
          // Asset/font export can be transient immediately after notebook rehydration.
          // Retry once within the same revision, before any paid request; stale work still aborts.
          captured = await withAbort(capture(editor, selection), request.signal)
          recordStage({ stage: 'capture', ms: performance.now() - started, outcome: 'recovered', attempt: 2 })
        }
        recordStage({ stage: 'capture', ms: performance.now() - started, outcome: 'ok', count: captured.shapeIds.length })
        if (!isLive(entry, request.revision)) return
        // The source baseline is separate from UI-adjusted values, so changed handwriting can win.
        const baseline = entry.association.link.sourceScene
        const result = await withAbort(
          current.interpret({
            apiKey: current.apiKey,
            model: current.model,
            tutorStyle: current.tutorStyle,
            selection: captured,
            previousScene: baseline,
            currentScene: entry.association.scene,
            signal: request.signal,
            useProxy: Boolean(current.proxyAvailable),
            prompt:
              'Update this saved simulation to match the edited source drawing. Preserve IDs for unchanged objects, use only visible physical components, and keep unchanged source quantities. Return simulate with the revised structured scene, or clarify when connectivity is uncertain. Never replace a supported gear train with a pendulum.',
          }),
          request.signal
        )
        if (!isLive(entry, request.revision)) return
        if (!result.scene || !['simulate', 'both'].includes(result.intent))
          throw new Error(
            result.message ||
              'The revised drawing needs clarification. The last valid model is preserved.'
          )
        const sourceScene = normalizeScene(result.scene)
        // Source identity is owned by the saved attachment, not a newly generated response ID.
        const returnedId = sourceScene.id
        sourceScene.id = entry.association.scene.id
        sourceScene.parameters = sourceScene.parameters.map((p) =>
          p.targetId === returnedId ? { ...p, targetId: sourceScene.id } : p
        )
        sourceScene.measurements = sourceScene.measurements.map((m) =>
          m.targetId === returnedId ? { ...m, targetId: sourceScene.id } : m
        )
        const merged = normalizeScene(
          mergeUserParameters(sourceScene, baseline, entry.association.link.overrides)
        )
        if (!isLive(entry, request.revision)) return
        status(entry, 'preview')
        const previewStarted = performance.now()
        await withAbort(
          current.applyScene({
            attachmentId: entry.association.attachmentId,
            pageId: entry.association.pageId,
            selection: captured,
            scene: merged,
            sourceScene,
            isCurrent: () => isLive(entry, request.revision),
          }),
          request.signal
        )
        if (!isLive(entry, request.revision)) return
        recordStage({ stage: 'preview', ms: performance.now() - previewStarted, outcome: 'ok', count: merged.objects.length })
        recordStage({ stage: 'synchronisation', ms: performance.now() - started, outcome: 'ok' })
        const savedTarget = editor.getShape<AttachmentShape>(entry.association.attachmentId)
        const savedAssociation = savedTarget && readAttachmentAssociation(editor, savedTarget)
        const actualScene = savedAssociation?.scene || merged
        const nextOverrides: AttachmentLink['overrides'] = {}
        // Retain only overrides that still apply to an unchanged source binding.
        for (const [id, value] of Object.entries(entry.association.link.overrides)) {
          const old =
            baseline.parameters.find((p) => p.id === id) ||
            sourceScene.parameters.find((p) => p.id === id)
          const next =
            old &&
            sourceScene.parameters.find((p) => parameterBindingKey(p) === parameterBindingKey(old))
          const actual =
            next &&
            actualScene.parameters.find((p) => parameterBindingKey(p) === parameterBindingKey(next))
          if (
            next &&
            actual &&
            !equalParameter(readParameterValue(sourceScene, next), value) &&
            equalParameter(readParameterValue(actualScene, actual), value)
          )
            nextOverrides[next.id] = value
        }
        entry.association = {
          ...entry.association,
          selection: captured,
          scene: actualScene,
          link: {
            ...entry.association.link,
            sourceBounds: { ...captured.bounds },
            sourceScene,
            sourceFingerprint: sourceFingerprint(editor, captured.shapeIds),
            overrides: nextOverrides,
          },
        }
        persistAttachmentLink(
          editor,
          entry.association.attachmentId,
          entry.association.link,
          captured
        )
        const previewStatus = editor.getShape<AttachmentShape>(entry.association.attachmentId)?.meta
          .chalkSync as { status?: string; error?: string } | undefined
        if (previewStatus?.status === 'error' && previewStatus.error)
          status(entry, 'error', previewStatus.error)
        else status(entry, 'idle')
      } catch (error) {
        if (!isLive(entry, request.revision)) return
        const message = cleanError(error, current.apiKey)
        status(entry, 'error', message)
        current.onError?.(message, entry.association.attachmentId)
      } finally {
        if (entry.gate.isCurrent(request.revision)) entry.running = false
      }
    })
    drain()
  }
  const remove = (entry: Entry) => {
    entry.disposed = true
    entry.gate.cancel()
    entry.watcher.dispose()
    entries.delete(entry.association.attachmentId)
    setAttachmentSyncStatus(editor, entry.association.attachmentId, 'idle')
  }
  const refresh = () => {
    if (disposed || refreshing) return
    refreshing = true
    try {
      const nextConfiguration = configurationKey()
      if (nextConfiguration !== configuration) {
        configuration = nextConfiguration
        for (const entry of entries.values()) {
          if (entry.running || entry.status === 'paused' || entry.status === 'error') {
            entry.gate.cancel()
            entry.running = false
            entry.pending = true
            if (!online()) status(entry, 'paused')
          }
        }
      }
      const page = editor.getCurrentPageId(),
        max = Math.max(1, Math.min(12, options().maxAssociations || 8))
      const associations = editor
        .getCurrentPageShapes()
        .filter((s): s is AttachmentShape => s.type === 'attachment')
        .map((s) => readAttachmentAssociation(editor, s))
        .filter((a): a is AttachmentAssociation => !!a && a.pageId === page)
        .sort((a, b) => a.attachmentId.localeCompare(b.attachmentId))
        .slice(0, max)
      const ids = new Set(associations.map((a) => a.attachmentId))
      for (const entry of [...entries.values()])
        if (!ids.has(entry.association.attachmentId) || entry.association.pageId !== page)
          remove(entry)
      for (const association of associations) {
        const signature = JSON.stringify([
          association.pageId,
          association.link.originalSourceIds,
          association.link.originalBounds,
        ])
        let existing = entries.get(association.attachmentId)
        if (existing?.signature !== signature && existing) {
          remove(existing)
          existing = undefined
        }
        if (existing) {
          existing.association = { ...association, selection: existing.selection }
          if (existing.pending && !existing.running && canInterpret())
            schedule(existing, existing.selection)
          continue
        }
        const entry = {} as Entry
        Object.assign(entry, {
          association,
          gate: new LatestRequestGate(),
          selection: association.selection,
          pending: false,
          running: false,
          disposed: false,
          status: 'idle',
          signature,
        })
        entries.set(association.attachmentId, entry)
        entry.watcher = watch(
          editor,
          association.selection,
          (updated) => schedule(entry, updated),
          {
            debounceMs: options().debounceMs ?? 1100,
            originalSourceIds: association.link.originalSourceIds,
            referenceBounds: association.link.originalBounds,
            onInvalidate: () => {
              entry.gate.cancel()
              entry.running = false
              entry.pending = false
              status(entry, 'waiting')
            },
          }
        )
        // Adopt old saved source IDs without regenerating merely because the app opened.
        const shape = editor.getShape<AttachmentShape>(association.attachmentId)
        if (shape && !shape.meta.chalkLink)
          persistAttachmentLink(editor, association.attachmentId, association.link)
        if (
          association.link.sourceFingerprint !==
          sourceFingerprint(editor, association.selection.shapeIds)
        )
          schedule(entry, association.selection)
      }
      publish()
    } finally {
      refreshing = false
    }
  }
  // Document changes only: pointer/camera updates (120 Hz with Apple Pencil) never need attachment
  // fingerprinting. While a stroke is being drawn, refresh at most every 200ms instead of per point.
  let strokeTimer: ReturnType<typeof setTimeout> | null = null
  const queueRefresh = () => {
    if ((editor.inputs as { isPointing?: boolean } | undefined)?.isPointing) {
      strokeTimer ??= setTimeout(() => {
        strokeTimer = null
        refresh()
      }, 200)
      return
    }
    refresh()
  }
  const unsubscribe = editor.store.listen(queueRefresh, { scope: 'document' })
  // Resume dirty source associations after connectivity returns, without reselecting the drawing.
  if (typeof window !== 'undefined') {
    window.addEventListener('online', refresh)
    window.addEventListener('offline', refresh)
    window.addEventListener(OFF_GRID_CHANGE_EVENT, refresh)
  }
  // Cancel stale work synchronously when a source switches pages or a target is deleted.
  const disposePageHook = editor.sideEffects?.registerAfterChangeHandler(
    'instance',
    (before, after) => {
      if (before.currentPageId !== after.currentPageId) {
        for (const entry of entries.values()) entry.gate.cancel()
        refresh()
      }
    }
  )
  const disposeDeleteHook = editor.sideEffects?.registerBeforeDeleteHandler('shape', (shape) => {
    const entry = entries.get(shape.id)
    if (entry) remove(entry)
  })
  refresh()
  return {
    refresh,
    dispose() {
      disposed = true
      unsubscribe()
      if (strokeTimer) clearTimeout(strokeTimer)
      if (typeof window !== 'undefined') {
        window.removeEventListener('online', refresh)
        window.removeEventListener('offline', refresh)
        window.removeEventListener(OFF_GRID_CHANGE_EVENT, refresh)
      }
      disposePageHook?.()
      disposeDeleteHook?.()
      for (const entry of [...entries.values()]) remove(entry)
      queue.length = 0
      onState({ syncingIds: new Set(), errors: {} })
    },
  }
}
export function useAttachmentSync(options: AttachmentSyncOptions): AttachmentSyncState {
  const [state, setState] = useState<AttachmentSyncState>({ syncingIds: new Set(), errors: {} })
  const latest = useRef(options)
  latest.current = options
  const manager = useRef<ReturnType<typeof createAttachmentAssociationManager> | null>(null)
  useEffect(() => {
    if (!options.editor) return
    const instance = createAttachmentAssociationManager(
      options.editor,
      () => latest.current,
      setState
    )
    manager.current = instance
    return () => {
      manager.current = null
      instance.dispose()
    }
  }, [options.editor])
  useEffect(() => manager.current?.refresh(), [options.apiKey, options.proxyAvailable, options.model, options.tutorStyle])
  return state
}
