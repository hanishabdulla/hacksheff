import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Editor, TLPageId, TLShapeId } from 'tldraw'
import type { AttachmentShape } from '../notebook/AttachmentShape'
import type { DiagramSelection } from '../worlds/contracts'
import { createPendulumScene } from '../worlds/examples'
import { normalizeScene } from './validation'
import { applyParameter } from './parameters'
import {
  makeAttachmentLink,
  linkMetadata,
  readAttachmentAssociation,
  recordAttachmentParameterOverride,
  sourceFingerprint,
} from './associations'
import { createAttachmentAssociationManager, type AttachmentSyncOptions } from './useAttachmentSync'
import type { ScientificScene } from './contracts'
import { updateAttachmentScene } from '../notebook/attachments'

type AnyShape = any
const page = 'page:main' as TLPageId
function source(id: string, x = 10): AnyShape {
  return {
    id: `shape:${id}`,
    typeName: 'shape',
    type: 'draw',
    parentId: page,
    x,
    y: 10,
    rotation: 0,
    opacity: 1,
    props: { w: 40, h: 60, path: 'old' },
    meta: {},
  }
}
function attachment(
  id: string,
  ids: string[],
  scene = normalizeScene(createPendulumScene(false))
): AttachmentShape {
  return {
    id: `shape:${id}`,
    typeName: 'shape',
    type: 'attachment',
    parentId: page,
    x: 250,
    y: 100,
    rotation: 0,
    opacity: 1,
    isLocked: true,
    index: 'a1',
    meta: {},
    props: {
      w: 240,
      h: 280,
      title: scene.title,
      mode: 'simulation',
      preview: 'data:old-preview',
      scene: JSON.stringify({ ...scene, id }),
      sourceIds: JSON.stringify(ids),
      status: 'ready',
      assets: '[]',
    },
  } as AttachmentShape
}
function board(...initial: AnyShape[]) {
  const shapes = new Map<string, AnyShape>(initial.map((s) => [s.id, s])),
    listeners = new Set<() => void>(),
    hooks = new Map<string, Set<(...args: any[]) => void>>()
  let currentPage = page
  const register = (kind: string, type: string, cb: (...args: any[]) => void) => {
    const key = kind + type
    if (!hooks.has(key)) hooks.set(key, new Set())
    hooks.get(key)!.add(cb)
    return () => hooks.get(key)!.delete(cb)
  }
  const fire = (kind: string, type: string, ...args: any[]) =>
    hooks.get(kind + type)?.forEach((cb) => cb(...args, 'user'))
  const emit = () => {
    for (const cb of [...listeners]) cb()
  }
  const editor = {
    getCurrentPageId: () => currentPage,
    getCurrentPageShapes: () => [...shapes.values()].filter((s) => s.parentId === currentPage),
    getShape: (id: string) => shapes.get(id),
    getAncestorPageId: (s: AnyShape | string) =>
      typeof s === 'string' ? shapes.get(s)?.parentId : s.parentId,
    isShapeInPage: (s: AnyShape, p: string) => s.parentId === p,
    getShapePageBounds: (s: AnyShape | string) => {
      const shape = typeof s === 'string' ? shapes.get(s) : s
      return shape ? { x: shape.x, y: shape.y, w: shape.props.w, h: shape.props.h } : undefined
    },
    run: (fn: () => void) => fn(),
    updateShape: (update: AnyShape) => {
      const previous = shapes.get(update.id)
      const next = {
        ...previous,
        ...update,
        props: { ...previous.props, ...update.props },
        meta: { ...previous.meta, ...update.meta },
      }
      shapes.set(update.id, next)
      fire('change', 'shape', previous, next)
      emit()
    },
    store: {
      listen: (cb: () => void) => {
        listeners.add(cb)
        return () => listeners.delete(cb)
      },
    },
    sideEffects: {
      registerAfterChangeHandler: (type: string, cb: any) => register('change', type, cb),
      registerBeforeDeleteHandler: (type: string, cb: any) => register('delete', type, cb),
    },
  } as unknown as Editor
  return {
    editor,
    shapes,
    edit(id: string, props: object) {
      const old = shapes.get(id)
      shapes.set(id, { ...old, props: { ...old.props, ...props } })
    },
    switchPage(id: TLPageId) {
      const old = { currentPageId: currentPage }
      currentPage = id
      fire('change', 'instance', old, { currentPageId: id })
      emit()
    },
    remove(id: string) {
      const old = shapes.get(id)
      fire('delete', 'shape', old)
      shapes.delete(id)
      emit()
    },
  }
}
function watchFixture() {
  const watchers: Array<{
    selection: DiagramSelection
    change: (selection: DiagramSelection) => void
    invalidate: () => void
    disposed: boolean
    options: any
  }> = []
  const watch = ((
    _editor: Editor,
    selection: DiagramSelection,
    change: (selection: DiagramSelection) => void,
    options: any
  ) => {
    const entry = { selection, change, invalidate: options.onInvalidate, disposed: false, options }
    watchers.push(entry)
    return {
      dispose() {
        entry.disposed = true
      },
      updateSelection(next: DiagramSelection) {
        entry.selection = next
      },
    }
  }) as any
  return {
    watch,
    watchers,
    change(index: number, ids?: string[]) {
      const w = watchers[index]
      w.invalidate()
      w.change({ ...w.selection, shapeIds: ids || w.selection.shapeIds, imageDataUrl: '' })
    },
  }
}
async function settle() {
  for (let i = 0; i < 20; i++) await Promise.resolve()
}
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((a, b) => {
    resolve = a
    reject = b
  })
  return { promise, resolve, reject }
}
function options(
  editor: Editor,
  overrides: Partial<AttachmentSyncOptions> = {}
): AttachmentSyncOptions {
  return {
    editor,
    apiKey: 'private-test-key',
    model: 'model',
    tutorStyle: 'explain',
    interpret: async (request) => ({
      intent: 'simulate',
      message: 'Updated.',
      scene: request.previousScene,
    }),
    applyScene: async (request) => {
      if (request.isCurrent())
        editor.updateShape({
          id: request.attachmentId,
          type: 'attachment',
          props: { scene: JSON.stringify(request.scene) },
        })
    },
    ...overrides,
  }
}

test('saved v1/v2 source relationships restore per page without selection, excluding reference and AI-only sources', () => {
  const ink = source('ink'),
    scene = normalizeScene(createPendulumScene(false)),
    saved = attachment('model', [ink.id], scene)
  const b = board(ink, saved)
  const association = readAttachmentAssociation(b.editor, saved)!
  assert.equal(association.pageId, page)
  assert.deepEqual(association.selection.shapeIds, [ink.id])
  assert.equal(association.scene.version, 2)
  const reference = attachment('ref', [ink.id], {
    ...scene,
    id: 'reference-local',
    title: 'Reference pendulum · not AI recognition',
  })
  reference.props.scene = JSON.stringify({
    ...scene,
    id: 'reference-local',
    title: 'Reference pendulum · not AI recognition',
  })
  assert.equal(readAttachmentAssociation(b.editor, reference), undefined)
  const ai = source('ai')
  ai.meta.ai = true
  b.shapes.set(ai.id, ai)
  assert.equal(readAttachmentAssociation(b.editor, attachment('ai-model', [ai.id])), undefined)
  const w = watchFixture(),
    manager = createAttachmentAssociationManager(
      b.editor,
      () => options(b.editor),
      () => {},
      { watch: w.watch, capture: async (_e, s) => ({ ...s, imageDataUrl: 'data:captured' }) }
    )
  assert.equal(w.watchers.length, 1)
  assert.ok(b.shapes.get(saved.id).meta.chalkLink)
  manager.dispose()
  const restored = watchFixture(),
    next = createAttachmentAssociationManager(
      b.editor,
      () => options(b.editor),
      () => {},
      { watch: restored.watch }
    )
  assert.equal(restored.watchers.length, 1)
  assert.deepEqual(restored.watchers[0].options.originalSourceIds, [ink.id])
  next.dispose()
})
test('two associations own independent jobs; stale replies cannot overwrite the latest scene', async () => {
  const a = source('a'),
    b = source('b', 400),
    modelA = attachment('model-a', [a.id]),
    modelB = attachment('model-b', [b.id]),
    boardState = board(a, b, modelA, modelB),
    watch = watchFixture()
  const jobs: Array<{ request: any; result: ReturnType<typeof deferred<any>> }> = [],
    applied: string[] = []
  const configuration = options(boardState.editor, {
    interpret: (request) => {
      const result = deferred<any>()
      jobs.push({ request, result })
      return result.promise
    },
    applyScene: async (request) => {
      if (request.isCurrent()) applied.push(request.attachmentId)
    },
  })
  const manager = createAttachmentAssociationManager(
    boardState.editor,
    () => configuration,
    () => {},
    { watch: watch.watch, capture: async (_e, s) => ({ ...s, imageDataUrl: 'data:captured' }) }
  )
  watch.change(0)
  await settle()
  assert.equal(jobs.length, 1)
  watch.change(0)
  watch.change(1)
  await settle()
  assert.equal(jobs.length, 3)
  assert.equal(jobs[0].request.signal.aborted, true)
  jobs[0].result.resolve({
    intent: 'simulate',
    message: 'old',
    scene: jobs[0].request.previousScene,
  })
  await settle()
  assert.deepEqual(applied, [])
  for (const job of jobs.slice(1))
    job.result.resolve({ intent: 'simulate', message: 'new', scene: job.request.previousScene })
  await settle()
  assert.deepEqual(new Set(applied), new Set([modelA.id, modelB.id]))
  manager.dispose()
})
test('a page switch or attachment deletion cancels in-flight work before application', async () => {
  for (const action of ['page', 'delete']) {
    const ink = source('ink'),
      saved = attachment('model', [ink.id]),
      b = board(ink, saved),
      watch = watchFixture(),
      result = deferred<any>()
    let request: any,
      applied = 0
    const config = options(b.editor, {
      interpret: async (input) => {
        request = input
        return result.promise
      },
      applyScene: async () => {
        applied++
      },
    })
    const manager = createAttachmentAssociationManager(
      b.editor,
      () => config,
      () => {},
      { watch: watch.watch, capture: async (_e, s) => ({ ...s, imageDataUrl: 'data:captured' }) }
    )
    watch.change(0)
    await settle()
    assert.ok(request)
    if (action === 'page') b.switchPage('page:other' as TLPageId)
    else b.remove(saved.id)
    assert.equal(request.signal.aborted, true)
    result.resolve({ intent: 'simulate', message: 'late', scene: request.previousScene })
    await settle()
    assert.equal(applied, 0)
    manager.dispose()
  }
})
test('source removals and invalid revisions retain the last valid model and can recover when ink returns', async () => {
  const ink = source('ink'),
    replacement = source('replacement'),
    saved = attachment('model', [ink.id]),
    b = board(ink, saved),
    watch = watchFixture()
  let calls = 0
  const config = options(b.editor, {
    interpret: async (request) => {
      calls++
      return { intent: 'clarify', message: 'Mark the connection.', scene: null }
    },
  })
  const manager = createAttachmentAssociationManager(
    b.editor,
    () => config,
    () => {},
    { watch: watch.watch, capture: async (_e, s) => ({ ...s, imageDataUrl: 'data:captured' }) }
  )
  const original = b.shapes.get(saved.id).props.scene
  watch.change(0, [])
  await settle()
  assert.equal(calls, 0)
  assert.equal(b.shapes.get(saved.id).props.scene, original)
  assert.match(b.shapes.get(saved.id).meta.chalkSync.error, /removed/)
  b.shapes.set(replacement.id, replacement)
  watch.change(0, [replacement.id])
  await settle()
  assert.equal(calls, 1)
  assert.equal(b.shapes.get(saved.id).props.scene, original)
  assert.equal(b.shapes.get(saved.id).meta.chalkSync.error, 'Mark the connection.')
  manager.dispose()
})
test('manual overrides persist across unchanged source edits and yield to explicit labelled changes', async () => {
  const ink = source('ink'),
    saved = attachment('model', [ink.id]),
    b = board(ink, saved),
    watch = watchFixture()
  const sourceScene = normalizeScene(JSON.parse(saved.props.scene)),
    mass = sourceScene.parameters.find((p) => p.property === 'mass')!
  const link = makeAttachmentLink(
    b.editor,
    page,
    { shapeIds: [ink.id], bounds: { x: 10, y: 10, w: 40, h: 60 }, imageDataUrl: '' },
    sourceScene
  )
  saved.meta.chalkLink = linkMetadata(link)
  recordAttachmentParameterOverride(b.editor, saved.id, mass.id, 2)
  const manual = normalizeScene(applyParameter(sourceScene, mass, 2))
  b.editor.updateShape({
    id: saved.id,
    type: 'attachment',
    props: { scene: JSON.stringify(manual) },
  })
  let changed = false
  const config = options(b.editor, {
    interpret: async (request) => ({
      intent: 'simulate',
      message: 'Updated.',
      scene: changed
        ? normalizeScene(applyParameter(request.previousScene, mass, 3))
        : request.previousScene,
    }),
  })
  const manager = createAttachmentAssociationManager(
    b.editor,
    () => config,
    () => {},
    { watch: watch.watch, capture: async (_e, s) => ({ ...s, imageDataUrl: 'data:captured' }) }
  )
  watch.change(0)
  await settle()
  let scene = normalizeScene(JSON.parse(b.shapes.get(saved.id).props.scene))
  assert.equal(scene.parameters.find((p) => p.id === mass.id)!.value, 2)
  assert.equal(b.shapes.get(saved.id).meta.chalkLink.overrides[mass.id], 2)
  changed = true
  watch.change(0)
  await settle()
  scene = normalizeScene(JSON.parse(b.shapes.get(saved.id).props.scene))
  assert.equal(scene.parameters.find((p) => p.id === mass.id)!.value, 3)
  assert.deepEqual(b.shapes.get(saved.id).meta.chalkLink.overrides, {})
  manager.dispose()
})
test('offline changes resume after credentials arrive, and fingerprints ignore attachment/AI mutations', async () => {
  const ink = source('ink'),
    saved = attachment('model', [ink.id]),
    b = board(ink, saved),
    watch = watchFixture()
  let calls = 0
  let config = options(b.editor, {
    apiKey: '',
    interpret: async (request) => {
      calls++
      return { intent: 'simulate', message: 'Updated.', scene: request.previousScene }
    },
  })
  const manager = createAttachmentAssociationManager(
    b.editor,
    () => config,
    () => {},
    { watch: watch.watch, capture: async (_e, s) => ({ ...s, imageDataUrl: 'data:captured' }) }
  )
  const before = sourceFingerprint(b.editor, [ink.id, saved.id])
  b.editor.updateShape({ id: saved.id, type: 'attachment', props: { preview: 'data:new' } })
  assert.equal(sourceFingerprint(b.editor, [ink.id, saved.id]), before)
  b.edit(ink.id, { path: 'changed' })
  watch.change(0)
  await settle()
  assert.equal(calls, 0)
  assert.equal(b.shapes.get(saved.id).meta.chalkSync.status, 'paused')
  config = { ...config, apiKey: 'new-private-key' }
  manager.refresh()
  await settle()
  assert.equal(calls, 1)
  assert.equal(b.shapes.get(saved.id).meta.chalkSync.status, 'idle')
  manager.dispose()
})

test('server-only restored source jobs recover one transient capture failure before any interpretation', async () => {
  const ink = source('ink'), saved = attachment('model', [ink.id]), b = board(ink, saved), watch = watchFixture()
  let captures = 0, calls = 0
  const config = options(b.editor, { apiKey: '', proxyAvailable: true, interpret: async request => {
    assert.equal(request.useProxy, true)
    calls++
    return { intent: 'simulate', message: 'Updated.', scene: request.previousScene }
  } })
  const manager = createAttachmentAssociationManager(b.editor, () => config, () => {}, {
    watch: watch.watch, capture: async (_editor, selection) => {
      if (++captures === 1) throw new Error('The drawing capture took too long. Try again when assets finish loading.')
      return { ...selection, imageDataUrl: 'data:recovered' }
    },
  })
  b.edit(ink.id, { path: 'changed' }); watch.change(0)
  await settle()
  assert.equal(captures, 2); assert.equal(calls, 1)
  assert.equal(b.shapes.get(saved.id).meta.chalkSync.status, 'idle')
  manager.dispose()
})

test('a manual parameter changed while its alpha preview is pending is never lost by sync completion', async () => {
  const ink = source('ink'),
    saved = attachment('model', [ink.id]),
    b = board(ink, saved),
    watch = watchFixture(),
    preview = deferred<void>()
  const config = options(b.editor, {
    applyScene: async (request) => {
      b.editor.updateShape({
        id: request.attachmentId,
        type: 'attachment',
        props: { scene: JSON.stringify(request.scene) },
      })
      await preview.promise
    },
  })
  const manager = createAttachmentAssociationManager(
    b.editor,
    () => config,
    () => {},
    { watch: watch.watch, capture: async (_e, s) => ({ ...s, imageDataUrl: 'data:captured' }) }
  )
  watch.change(0)
  await settle()
  const original = normalizeScene(JSON.parse(b.shapes.get(saved.id).props.scene)),
    mass = original.parameters.find((p) => p.property === 'mass')!
  recordAttachmentParameterOverride(b.editor, saved.id, mass.id, 4)
  const manuallyChanged = normalizeScene(applyParameter(original, mass, 4))
  b.editor.updateShape({
    id: saved.id,
    type: 'attachment',
    props: { scene: JSON.stringify(manuallyChanged) },
  })
  preview.resolve()
  await settle()
  assert.equal(
    normalizeScene(JSON.parse(b.shapes.get(saved.id).props.scene)).parameters.find(
      (p) => p.id === mass.id
    )!.value,
    4
  )
  assert.equal(b.shapes.get(saved.id).meta.chalkLink.overrides[mass.id], 4)
  manager.dispose()
})

test('a saved model retains an inspectable preview error after a successful source update', async () => {
  const ink = source('ink'),
    saved = attachment('model', [ink.id]),
    b = board(ink, saved),
    watch = watchFixture()
  const config = options(b.editor, {
    applyScene: async (request) => {
      b.editor.updateShape({
        id: request.attachmentId,
        type: 'attachment',
        props: { scene: JSON.stringify(request.scene) },
        meta: { chalkSync: { status: 'error', error: 'Preview unavailable; model saved.' } },
      })
    },
  })
  const manager = createAttachmentAssociationManager(
    b.editor,
    () => config,
    () => {},
    { watch: watch.watch, capture: async (_e, s) => ({ ...s, imageDataUrl: 'data:captured' }) }
  )
  watch.change(0)
  await settle()
  assert.equal(b.shapes.get(saved.id).meta.chalkSync.error, 'Preview unavailable; model saved.')
  assert.equal(b.shapes.get(saved.id).meta.chalkSync.status, 'error')
  manager.dispose()
})

test('a committed scene finalizes its local preview on its own page after navigation', async () => {
  const ink = source('ink'),
    saved = attachment('model', [ink.id]),
    b = board(ink, saved)
  const scene = normalizeScene(JSON.parse(saved.props.scene))
  scene.title = 'Accepted before navigation'
  const update = updateAttachmentScene(b.editor, saved.id, scene)
  assert.equal(JSON.parse(b.shapes.get(saved.id).props.scene).title, scene.title)
  b.switchPage('page:other' as TLPageId)
  await update
  // Node has no WebGL DOM. The local failure must finalize the accepted target,
  // without leaving a permanent syncing indicator or the previous model's image.
  assert.equal(b.shapes.get(saved.id).props.preview, '')
  assert.equal(b.shapes.get(saved.id).meta.chalkSync.status, 'error')
  assert.equal(b.shapes.get(saved.id).parentId, page)
  assert.equal(JSON.parse(b.shapes.get(saved.id).props.scene).title, scene.title)
})
