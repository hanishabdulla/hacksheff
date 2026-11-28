import {
  Box,
  createShapeId,
  type Editor,
  type TLPageId,
  type TLShapeId,
} from 'tldraw'
import type { DiagramSelection } from '../worlds/contracts'
import type { SceneInput } from '../simulation/contracts'
import { normalizeScene } from '../simulation/validation'
import {
  makeAttachmentLink,
  linkMetadata,
  readAttachmentAssociation,
  setAttachmentSyncStatus,
  sourceFingerprint,
  recordAttachmentParameterOverride,
} from '../simulation/associations'
import type { AttachmentShape } from './AttachmentShape'
import { placeAttachment } from './placement'
export { recordAttachmentParameterOverride }
export interface ModelAssetRequest {
  version: 1
  destination: 'new' | TLShapeId
  assets: Array<{ name: string; mimeType: string; dataUrl: string }>
  status: 'pending_integration'
}
export interface AttachmentSceneUpdateOptions {
  selection?: DiagramSelection
  /** Omit for manual parameter changes; the last AI interpretation remains the source baseline. */
  sourceScene?: SceneInput
  isCurrent?: () => boolean
  expectedPageId?: TLPageId
}
const previewRevisions = new Map<TLShapeId, number>()
export function attachmentsOnPage(editor: Editor) {
  return editor
    .getCurrentPageShapes()
    .filter((s): s is AttachmentShape => s.type === 'attachment')
}
/** Commit a validated model immediately; a late one-shot preview can never replace a newer scene. */
export async function updateAttachmentScene(
  editor: Editor,
  id: TLShapeId,
  input: SceneInput,
  options: AttachmentSceneUpdateOptions = {},
) {
  const scene = normalizeScene(input)
  const initial = editor.getShape<AttachmentShape>(id)
  if (initial?.type !== 'attachment') return
  const page = options.expectedPageId || editor.getAncestorPageId(initial)
  const current = () => {
    const target = editor.getShape<AttachmentShape>(id)
    return (
      !!target &&
      target.type === 'attachment' &&
      editor.getCurrentPageId() === page &&
      editor.getAncestorPageId(target) === page &&
      (options.isCurrent?.() ?? true)
    )
  }
  if (!current()) return
  const revision = (previewRevisions.get(id) || 0) + 1
  previewRevisions.set(id, revision)
  const association = readAttachmentAssociation(editor, initial)
  let link = association?.link
  const selection = options.selection
  const sourceScene = options.sourceScene
    ? normalizeScene(options.sourceScene)
    : undefined
  if (
    !link &&
    selection &&
    page &&
    selection.shapeIds.length &&
    !/^reference[-:]/i.test(scene.id)
  )
    link = makeAttachmentLink(editor, page, selection, sourceScene || scene)
  if (link)
    link = {
      ...link,
      ...(selection ? { sourceBounds: { ...selection.bounds } } : {}),
      ...(sourceScene
        ? {
            sourceScene,
            sourceFingerprint: sourceFingerprint(
              editor,
              selection?.shapeIds || association!.selection.shapeIds,
            ),
          }
        : {}),
    }
  editor.run(
    () =>
      editor.updateShape({
        id,
        type: 'attachment',
        props: {
          scene: JSON.stringify(scene),
          title: scene.title,
          ...(selection
            ? { sourceIds: JSON.stringify(selection.shapeIds) }
            : {}),
        },
        meta: {
          ...initial.meta,
          ...(link ? { chalkLink: linkMetadata(link) } : {}),
          chalkSync: { status: 'preview', error: '' },
        },
      }),
    {
      ignoreShapeLock: true,
      ...(sourceScene ? { history: 'ignore' as const } : {}),
    },
  )
  // The accepted scene is now saved. Its derived preview may finish off-page, but only
  // for this exact target and revision; navigation must not leave an obsolete image.
  const previewCurrent = () => {
    const target = editor.getShape<AttachmentShape>(id)
    return (
      target?.type === 'attachment' &&
      editor.getAncestorPageId(target) === page &&
      previewRevisions.get(id) === revision
    )
  }
  try {
    // Slider scrubbing updates local physics immediately; rasterize only the settled value.
    if (!options.sourceScene)
      await new Promise((resolve) => setTimeout(resolve, 180))
    const { renderPreview } = await import('./preview')
    if (!previewCurrent()) return
    const preview = await renderPreview(scene)
    if (!previewCurrent()) return
    const target = editor.getShape<AttachmentShape>(id)!
    editor.run(
      () =>
        editor.updateShape({
          id,
          type: 'attachment',
          props: { preview },
          meta: { ...target.meta, chalkSync: { status: 'idle', error: '' } },
        }),
      { ignoreShapeLock: true, history: 'ignore' },
    )
    return id
  } catch {
    if (!previewCurrent()) return
    const target = editor.getShape<AttachmentShape>(id)!
    editor.run(
      () =>
        editor.updateShape({
          id,
          type: 'attachment',
          props: { preview: '' },
          meta: {
            ...target.meta,
            chalkSync: {
              status: 'error',
              error:
                'The model is saved, but its preview could not be rendered. Open it to inspect the scene.',
            },
          },
        }),
      { ignoreShapeLock: true, history: 'ignore' },
    )
    // Keep the usable validated model; no opaque or stale preview is substituted.
    return id
  }
}
export async function addAttachment(
  editor: Editor,
  selection: DiagramSelection | null,
  input: SceneInput | null,
  previewOverride?: string,
  isCurrent: () => boolean = () => true,
) {
  const scene = input ? normalizeScene(input) : null
  const page = editor.getCurrentPageId()
  if (!isCurrent()) return
  const existing = scene
    ? attachmentsOnPage(editor).find((s) => {
        try {
          return !!s.props.scene && JSON.parse(s.props.scene).id === scene.id
        } catch {
          return false
        }
      })
    : undefined
  if (existing && scene)
    return updateAttachmentScene(editor, existing.id, scene, {
      selection: selection || undefined,
      sourceScene: scene,
      isCurrent,
      expectedPageId: page,
    })
  let preview = previewOverride || ''
  if (!scene && !preview && selection) {
    const { blob } = await editor.toImage(selection.shapeIds as TLShapeId[], {
      format: 'png',
      background: false,
      padding: 0,
      bounds: new Box(
        selection.bounds.x,
        selection.bounds.y,
        selection.bounds.w,
        selection.bounds.h,
      ),
    })
    preview = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result))
      reader.onerror = reject
      reader.readAsDataURL(blob)
    })
  }
  if (page !== editor.getCurrentPageId() || !isCurrent()) return
  const occupied = editor
    .getCurrentPageShapes()
    .map((s) => editor.getShapePageBounds(s))
    .filter((b) => !!b)
  const position = placeAttachment(
    selection?.bounds || { x: 64, y: 160, w: 240, h: 40 },
    occupied,
  )
  if (!position)
    throw new Error(
      'There is no clear space for this model. Add a blank page or move some notes, then try again.',
    )
  const id = createShapeId()
  const link =
    scene && selection?.shapeIds.length && !/^reference[-:]/i.test(scene.id)
      ? makeAttachmentLink(editor, page, selection, scene)
      : undefined
  editor.createShape<AttachmentShape>({
    id,
    type: 'attachment',
    x: position.x,
    y: position.y,
    props: {
      w: position.w,
      h: position.h,
      title: scene?.title || 'Selected model',
      mode: scene ? 'simulation' : 'inspection',
      preview,
      scene: scene ? JSON.stringify(scene) : '',
      sourceIds: JSON.stringify(selection?.shapeIds || []),
      status: scene ? 'ready' : 'pending',
      assets: '[]',
    },
    meta: link ? { chalkLink: linkMetadata(link) } : {},
  })
  if (scene)
    return updateAttachmentScene(editor, id, scene, {
      sourceScene: scene,
      selection: selection || undefined,
      isCurrent,
      expectedPageId: page,
    })
  return id
}
