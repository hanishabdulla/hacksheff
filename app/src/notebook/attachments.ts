import { Box, createShapeId, type Editor, type TLPageId, type TLShapeId } from 'tldraw'
import type { DiagramSelection } from '../worlds/contracts'
import type { SpatialWidgetPreset } from '../pearce/spatialPresets'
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
import { placeAttachment, type Rect } from './placement'
export { recordAttachmentParameterOverride }
export interface ModelAssetRequest {
  version: 1
  kind?: 'diagram2d' | 'catalog' | 'cad'
  catalogId?: string
  destination: 'new' | TLShapeId
  spatialPreset?: SpatialWidgetPreset
  diagramParams?: { mode?: 'extrude' | 'revolve' | 'relief' }
  assets: Array<{
    id?: string
    name: string
    mimeType: string
    dataUrl: string }>
  status: 'ready' | 'pending_integration'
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
  options: AttachmentSceneUpdateOptions = {}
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
  const sourceScene = options.sourceScene ? normalizeScene(options.sourceScene) : undefined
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
              selection?.shapeIds || association!.selection.shapeIds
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
          ...(selection ? { sourceIds: JSON.stringify(selection.shapeIds) } : {}),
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
    }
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
    if (!options.sourceScene) await new Promise((resolve) => setTimeout(resolve, 180))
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
      { ignoreShapeLock: true, history: 'ignore' }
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
      { ignoreShapeLock: true, history: 'ignore' }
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
  anchorOnly = false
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
  let sourceCropDataUrl = ''
  if (!scene && !anchorOnly && !preview && selection && selection.shapeIds.length > 0) {
    const { blob } = await editor.toImage(selection.shapeIds as TLShapeId[], {
      format: 'png',
      background: false,
      padding: 0,
      bounds: new Box(
        selection.bounds.x,
        selection.bounds.y,
        selection.bounds.w,
        selection.bounds.h
      ),
    })
    sourceCropDataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result))
      reader.onerror = reject
      reader.readAsDataURL(blob)
    })
    preview = sourceCropDataUrl
    try {
      const { synthesizeDiagramFromDataUrl, renderObjectToTransparentPng } =
        await import('../pearce/load')
      const { disposeObjectTree } = await import('../simulation/offscreen-renderer')
      const synth = await synthesizeDiagramFromDataUrl(sourceCropDataUrl, 'Selected model')
      try {
        preview = renderObjectToTransparentPng(synth.group)
      } finally {
        disposeObjectTree(synth.group)
      }
    } catch {
      // Preserve the cropped sketch if local conversion is unavailable.
    }
  }
  if (page !== editor.getCurrentPageId() || !isCurrent()) return
  const occupied = editor
    .getCurrentPageShapes()
    .map((s) => editor.getShapePageBounds(s))
    .filter((b) => !!b)
  const position = placeAttachment(
    selection?.bounds || { x: 64, y: 160, w: 240, h: 40 },
    occupied
  )
  if (!position)
    throw new Error(
      'There is no clear space for this model. Add a blank page or move some notes, then try again.'
    )
  const id = createShapeId()
  const link =
    scene && selection?.shapeIds.length && !/^reference[-:]/i.test(scene.id)
      ? makeAttachmentLink(editor, page, selection, scene)
      : undefined
  const initialAssets: ModelAssetRequest[] = sourceCropDataUrl
    ? [
        {
          version: 1,
          kind: 'diagram2d',
          destination: 'new',
          assets: [
            { name: 'Selected model', mimeType: 'image/png', dataUrl: sourceCropDataUrl,
            },
          ],
          status: 'ready',
        },
      ]
    : []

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
      status: 'ready',
      assets: JSON.stringify(initialAssets),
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

/**
 * Places a local bundled 3D CAD assembly (e.g. STEP Mechanical Assembly or Gearbox)
 * directly on the current notebook page with a transparent 3D preview — works 100% offline.
 */
export async function addCadCatalogAttachment(
  editor: Editor,
  catalogId: string,
  title: string,
  options?: {
    nearBounds?: Rect
    spatialPreset?: SpatialWidgetPreset
    isCurrent?: () => boolean
  }
) {
  const { MODEL_CATALOG, loadModelFromUrl, renderObjectToTransparentPng } =
    await import('../pearce/load')
  const { disposeObjectTree } = await import('../simulation/offscreen-renderer')
  const item = MODEL_CATALOG.find((m) => m.id === catalogId) ?? MODEL_CATALOG[0]
  let preview = ''
  try {
    const res = await loadModelFromUrl(item.url, item.name)
    try {
      preview = renderObjectToTransparentPng(res.root)
    } finally {
      disposeObjectTree(res.root)
    }
  } catch {
    /* Preview optional if WebGL is unavailable */
  }
  const anchorSelection: DiagramSelection | null = options?.nearBounds
    ? { shapeIds: [], bounds: options.nearBounds, imageDataUrl: '' }
    : null
  const id = await addAttachment(
    editor,
    anchorSelection,
    null,
    preview,
    options?.isCurrent ?? (() => true),
    true
  )
  if (!id) return
  const asset: ModelAssetRequest = {
    version: 1,
    kind: 'catalog',
    destination: 'new',
    catalogId: item.id,
    ...(options?.spatialPreset ? { spatialPreset: options.spatialPreset } : {}),
    assets: [],
    status: 'ready',
  }
  editor.run(
    () =>
      editor.updateShape({
        id,
        type: 'attachment',
        props: {
          title: title || item.name,
          assets: JSON.stringify([asset]),
          status: 'ready',
        },
      }),
    { ignoreShapeLock: true }
  )
  return id
}

/**
 * Places an AI-summoned or Explore-summoned Pearce 3D spatial widget on the page,
 * routing either to a bundled local CAD assembly or a 2D-to-3D conversion of the circled sketch
 * while persisting its initial interaction mode, render style, and exploded state.
 */
export async function addSpatialAttachment(
  editor: Editor,
  selection: DiagramSelection | null,
  preset?: SpatialWidgetPreset | null,
  isCurrent: () => boolean = () => true
) {
  if (preset?.source === 'catalog' && preset.catalogId) {
    return addCadCatalogAttachment(editor, preset.catalogId, preset.title || '', {
      nearBounds: selection?.bounds,
      spatialPreset: preset,
      isCurrent,
    })
  }

  const id = await addAttachment(editor, selection, null, undefined, isCurrent)
  if (!id || !preset) return id

  const shape = editor.getShape<AttachmentShape>(id)
  if (!shape) return id

  let parsed: ModelAssetRequest[] = []
  try {
    const raw = JSON.parse(shape.props.assets || '[]')
    if (Array.isArray(raw)) parsed = raw
  } catch {
    parsed = []
  }

  const updatedAssets: ModelAssetRequest[] =
    parsed.length > 0
      ? parsed.map((entry, idx) =>
          idx === 0
            ? {
                ...entry,
                spatialPreset: preset,
                ...(preset.convertMode
                  ? { diagramParams: { ...(entry.diagramParams || {}), mode: preset.convertMode,
                      },
                    }
                  : {}),
              }
            : entry
        )
      : [
          {
            version: 1,
            kind: 'diagram2d',
            destination: 'new',
            spatialPreset: preset,
            ...(preset.convertMode ? { diagramParams: { mode: preset.convertMode } } : {}),
            assets: [],
            status: 'ready',
          },
        ]

  editor.run(
    () =>
      editor.updateShape({
        id,
        type: 'attachment',
        props: {
          ...(preset.title ? { title: preset.title } : {}),
          assets: JSON.stringify(updatedAssets),
        },
      }),
    { ignoreShapeLock: true }
  )
  return id
}

/** Scientific scenes have a different runtime and cannot expose CAD image components. */
export function isCadAttachment(shape: unknown): shape is AttachmentShape {
  const s = shape as AttachmentShape | undefined
  return !!s && s.type === 'attachment' && s.props.mode === 'inspection' && !s.props.scene
}

/** Checked write boundary shared by UI and tool/API callers; success means every piece was built. */
export async function appendCadAssetRequest(
  editor: Editor,
  id: TLShapeId,
  request: ModelAssetRequest
) {
  if (!isCadAttachment(editor.getShape(id)))
    throw new Error(
      'Choose a CAD inspection attachment. Scientific simulations cannot accept CAD components.'
    )
  if (request.version !== 1 || request.kind !== 'diagram2d' || !request.assets?.length)
    throw new Error('A CAD component needs a supported diagram image.')
  const { synthesizeDiagramFromDataUrl } = await import('../pearce/load')
  const { disposeObjectTree } = await import('../simulation/offscreen-renderer')
  for (const asset of request.assets) {
    if (!/^data:image\/(png|jpeg|webp);base64,/.test(asset.dataUrl))
      throw new Error('Choose a PNG, JPEG or WebP diagram image.')
    const synth = await synthesizeDiagramFromDataUrl(
      asset.dataUrl,
      asset.name,
      request.diagramParams
    )
    disposeObjectTree(synth.group)
  }
  const shape = editor.getShape<AttachmentShape>(id)
  if (!isCadAttachment(shape))
    throw new Error('The destination CAD attachment is no longer available.')
  let previous: ModelAssetRequest[]
  try {
    previous = JSON.parse(shape.props.assets || '[]')
  } catch {
    throw new Error('The saved CAD assets could not be read. No component was added.')
  }
  if (!Array.isArray(previous))
    throw new Error('The saved CAD assets are invalid. No component was added.')
  const saved = {
    ...request,
    destination: id,
    assets: request.assets.map((a) => ({
      ...a,
      id: a.id || crypto.randomUUID(),
    })),
    status: 'ready' as const,
  }
  editor.run(
    () =>
      editor.updateShape({
        id,
        type: 'attachment',
        props: {
          assets: JSON.stringify([...previous, saved]),
          status: 'ready',
        },
      }),
    { ignoreShapeLock: true }
  )
  return { attachmentId: id, addedComponents: saved.assets.length }
}
