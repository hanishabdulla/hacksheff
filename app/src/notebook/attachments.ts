import { Box, createShapeId, type Editor, type TLPageId, type TLShapeId } from 'tldraw'
import type { DiagramSelection } from '../worlds/contracts'
import type { SpatialWidgetPreset } from '../pearce/spatialPresets'
import type { PearceSavedAsset } from '../pearce/types'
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
import { isNetworkBlocked } from './offGrid'
import { placeAttachment, type Rect } from './placement'
export { recordAttachmentParameterOverride }
export type ModelAssetRequest = PearceSavedAsset
export interface Sketch3DOptions {
  preset?: SpatialWidgetPreset | null
  prompt?: string
  isCurrent?: () => boolean
  ai?: {
    apiKey: string
    useProxy: boolean
    model: string
    online: boolean
  }
  isViewerOpen?: (id: TLShapeId) => boolean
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
  anchorOnly = false,
  preparedPlacement?: Rect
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
  const position = preparedPlacement || placeAttachment(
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

async function exportShapesToPngDataUrl(
  editor: Editor,
  shapeIds: string[],
  bounds: Rect
): Promise<string> {
  const { blob } = await editor.toImage(shapeIds as TLShapeId[], {
    format: 'png',
    background: false,
    padding: 0,
    bounds: new Box(bounds.x, bounds.y, bounds.w, bounds.h),
  })
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = reject
    reader.readAsDataURL(blob)
  })
}

async function extractRasterCrop(
  editor: Editor,
  selection: DiagramSelection
): Promise<{ dataUrl: string; hasImageShape: boolean }> {
  const allIds = selection.shapeIds as TLShapeId[]
  const shapes = allIds
    .map((sid) => editor.getShape(sid))
    .filter((s): s is NonNullable<typeof s> => Boolean(s))
  const hasImageShape = shapes.some((s) => s.type === 'image')
  const nonLabelShapes = shapes.filter(
    (s) => s.type !== 'text' && s.type !== 'note' && s.type !== 'arrow'
  )
  const targetShapes = nonLabelShapes.length > 0 ? nonLabelShapes : shapes
  const targetIds = targetShapes.map((s) => s.id)

  let cropBounds = selection.bounds
  if (nonLabelShapes.length > 0 && nonLabelShapes.length < shapes.length) {
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    for (const s of targetShapes) {
      const b = editor.getShapePageBounds(s)
      if (!b) continue
      if (b.minX < minX) minX = b.minX
      if (b.minY < minY) minY = b.minY
      if (b.maxX > maxX) maxX = b.maxX
      if (b.maxY > maxY) maxY = b.maxY
    }
    if (Number.isFinite(minX) && maxX > minX && maxY > minY) {
      const pad = 12
      cropBounds = {
        x: minX - pad,
        y: minY - pad,
        w: maxX - minX + pad * 2,
        h: maxY - minY + pad * 2,
      }
    }
  }

  const dataUrl = await exportShapesToPngDataUrl(editor, targetIds, cropBounds)
  return { dataUrl, hasImageShape }
}

/**
 * Unified 3D sketch-to-model pipeline:
 * 1. Catalog presets open bundled local STEP/GLB CAD assemblies directly.
 * 2. Vector ink is lifted immediately (0 ms, offline) via high-precision semantic recognizers
 *    or clean vector primitives — excluding text labels, arrows, and construction lines.
 * 3. Filled silhouettes / pasted images use the hardened stroke-preserving 2D→3D pipeline
 *    with text/note/arrow shapes stripped before raster export.
 * 4. When online with a Gemini key or server proxy, arbitrary sketches (or custom prompts)
 *    receive a non-blocking background ParametricSpec refinement guarded by page/revision/viewer checks.
 */
export async function addSketch3DAttachment(
  editor: Editor,
  selection: DiagramSelection | null,
  options: Sketch3DOptions = {}
): Promise<TLShapeId | undefined> {
  const isCurrent = options.isCurrent ?? (() => true)
  const preset = options.preset ?? null

  if (preset?.source === 'catalog' && preset.catalogId) {
    return addCadCatalogAttachment(editor, preset.catalogId, preset.title || '', {
      nearBounds: selection?.bounds,
      spatialPreset: preset,
      isCurrent,
    })
  }

  if (!selection || selection.shapeIds.length === 0) {
    return addAttachment(editor, selection, null, undefined, isCurrent)
  }

  const page = editor.getCurrentPageId()
  if (!isCurrent()) return

  const { extractInk, shouldUseRaster, liftToSpec } = await import('../pearce/vectorLift')
  const { renderObjectToTransparentPng, synthesizeDiagramFromDataUrl } =
    await import('../pearce/load')
  const { disposeObjectTree } = await import('../simulation/offscreen-renderer')

  const records = extractInk(editor, selection.shapeIds)
  let fullCropDataUrl = selection.imageDataUrl?.startsWith('data:image/')
    ? selection.imageDataUrl
    : ''
  if (!fullCropDataUrl) {
    try {
      fullCropDataUrl = await exportShapesToPngDataUrl(editor, selection.shapeIds, selection.bounds)
    } catch {
      fullCropDataUrl = ''
    }
  }
  if (page !== editor.getCurrentPageId() || !isCurrent()) return

  const useRaster = shouldUseRaster(records)
  const lift = useRaster ? null : liftToSpec(records)

  let preview = fullCropDataUrl
  let title = preset?.title || 'Selected model'
  let assetEntry: PearceSavedAsset

  if (lift) {
    title = preset?.title || lift.spec.title
    try {
      const { buildParametricAssembly } = await import('../pearce/parametric3d')
      const group = buildParametricAssembly(lift.spec)
      try {
        preview = renderObjectToTransparentPng(group)
      } finally {
        disposeObjectTree(group)
      }
    } catch {
      /* Preserve cropped image preview if offscreen WebGL is unavailable */
    }
    assetEntry = {
      version: 1,
      kind: 'parametric',
      destination: 'new',
      parametricSpec: lift.spec,
      specSource: lift.recognized ? 'recognizer' : 'vector',
      assetsRevision: 1,
      ...(preset ? { spatialPreset: preset } : {}),
      assets: fullCropDataUrl
        ? [{ name: title, mimeType: 'image/png', dataUrl: fullCropDataUrl }]
        : [],
      status: 'ready',
    }
  } else {
    let rasterDataUrl = fullCropDataUrl
    let hasImageShape = false
    try {
      const cropped = await extractRasterCrop(editor, selection)
      rasterDataUrl = cropped.dataUrl
      hasImageShape = cropped.hasImageShape
    } catch {
      /* Keep fullCropDataUrl if filtered export fails */
    }
    const preserveStrokes = !hasImageShape
    let resolvedMode = preset?.convertMode
    if (rasterDataUrl) {
      preview = rasterDataUrl
      try {
        const synth = await synthesizeDiagramFromDataUrl(rasterDataUrl, title, {
          ...(preset?.convertMode ? { mode: preset.convertMode } : {}),
          preserveStrokes,
        })
        resolvedMode = preset?.convertMode ?? synth.recommendedMode
        try {
          preview = renderObjectToTransparentPng(synth.group)
        } finally {
          disposeObjectTree(synth.group)
        }
      } catch {
        /* Preserve cropped sketch if local contour conversion fails */
      }
    }
    assetEntry = {
      version: 1,
      kind: 'diagram2d',
      destination: 'new',
      assetsRevision: 1,
      ...(preset ? { spatialPreset: preset } : {}),
      diagramParams: {
        ...(resolvedMode ? { mode: resolvedMode } : {}),
        preserveStrokes,
      },
      assets: rasterDataUrl
        ? [{ name: title, mimeType: 'image/png', dataUrl: rasterDataUrl }]
        : [],
      status: 'ready',
    }
  }

  if (page !== editor.getCurrentPageId() || !isCurrent()) return
  const occupied = editor
    .getCurrentPageShapes()
    .map((s) => editor.getShapePageBounds(s))
    .filter((b) => !!b)
  const position = placeAttachment(selection.bounds, occupied)
  if (!position) {
    throw new Error(
      'There is no clear space for this model. Add a blank page or move some notes, then try again.'
    )
  }

  const ai = options.ai
  const hasCustomPrompt = Boolean(
    options.prompt?.trim() &&
      !/^(Open this selection for 3D inspection|Prepare this selected drawing for 3D inspection)/i.test(
        options.prompt.trim()
      )
  )
  const willRefine = Boolean(
    ai &&
      ai.online &&
      !isNetworkBlocked() &&
      (ai.apiKey.trim() || ai.useProxy) &&
      fullCropDataUrl.startsWith('data:image/') &&
      (!lift || lift.recognized === null || hasCustomPrompt)
  )

  const id = createShapeId()
  editor.createShape<AttachmentShape>({
    id,
    type: 'attachment',
    x: position.x,
    y: position.y,
    props: {
      w: position.w,
      h: position.h,
      title,
      mode: 'inspection',
      preview,
      scene: '',
      sourceIds: JSON.stringify(selection.shapeIds),
      status: 'ready',
      assets: JSON.stringify([assetEntry]),
    },
    meta: willRefine ? { chalkSync: { status: 'syncing', error: '' } } : {},
  })

  if (willRefine && ai) {
    // Non-blocking background Gemini upgrade: runs outside the placement queue and drops silently
    // if the shape is removed, edited (assetsRevision changed), or opened in Pearce.
    void (async () => {
      const readUnmodifiedTarget = (): {
        shape: AttachmentShape
        entries: PearceSavedAsset[]
      } | null => {
        const target = editor.getShape<AttachmentShape>(id)
        if (!target || target.type !== 'attachment' || editor.getAncestorPageId(target) !== page) {
          return null
        }
        if (options.isViewerOpen?.(id)) return null
        if (target.meta?.chalkCadState) return null
        try {
          const parsed = JSON.parse(target.props.assets || '[]')
          if (!Array.isArray(parsed) || parsed.length === 0) return null
          const first = parsed[0] as PearceSavedAsset
          if ((first.assetsRevision ?? 1) !== 1) return null
          return { shape: target, entries: parsed as PearceSavedAsset[] }
        } catch {
          return null
        }
      }

      const clearSyncBadge = () => {
        const target = editor.getShape<AttachmentShape>(id)
        if (!target || target.type !== 'attachment' || editor.getAncestorPageId(target) !== page) {
          return
        }
        const sync = target.meta?.chalkSync as { status?: string } | undefined
        if (sync?.status !== 'syncing') return
        editor.run(
          () =>
            editor.updateShape({
              id,
              type: 'attachment',
              meta: { ...target.meta, chalkSync: { status: 'idle', error: '' } },
            }),
          { ignoreShapeLock: true, history: 'ignore' }
        )
      }

      try {
        const { refineSpecWithGemini } = await import('../pearce/parametricAi')
        const refined = await refineSpecWithGemini({
          cropDataUrl: fullCropDataUrl,
          records,
          draft: lift?.spec ?? null,
          prompt: options.prompt,
          apiKey: ai.apiKey,
          useProxy: ai.useProxy,
          model: ai.model,
        })

        if (!readUnmodifiedTarget()) {
          clearSyncBadge()
          return
        }

        const { buildParametricAssembly } = await import('../pearce/parametric3d')
        const group = buildParametricAssembly(refined.spec)
        let refinedPreview = preview
        try {
          refinedPreview = renderObjectToTransparentPng(group)
        } finally {
          disposeObjectTree(group)
        }

        const checked = readUnmodifiedTarget()
        if (!checked) {
          clearSyncBadge()
          return
        }

        const updatedEntries: PearceSavedAsset[] = checked.entries.map((entry, idx) =>
          idx === 0
            ? {
                ...entry,
                kind: 'parametric',
                parametricSpec: refined.spec,
                specSource: 'gemini',
                assetsRevision: 2,
                status: 'ready',
              }
            : entry
        )

        editor.run(
          () =>
            editor.updateShape({
              id,
              type: 'attachment',
              props: {
                title: preset?.title || refined.spec.title,
                preview: refinedPreview,
                assets: JSON.stringify(updatedEntries),
              },
              meta: { ...checked.shape.meta, chalkSync: { status: 'idle', error: '' } },
            }),
          { ignoreShapeLock: true, history: 'ignore' }
        )
      } catch {
        // Keep the already-working offline 3D model and quietly clear the refining indicator.
        clearSyncBadge()
      }
    })()
  }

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

/**
 * Places an AI-summoned or Explore-summoned Pearce 3D spatial widget on the page,
 * routing either to a bundled local CAD assembly or the upgraded 3D sketch pipeline
 * while persisting its initial interaction mode, render style, and exploded state.
 */
export async function addSpatialAttachment(
  editor: Editor,
  selection: DiagramSelection | null,
  preset?: SpatialWidgetPreset | null,
  isCurrent: () => boolean = () => true
) {
  return addSketch3DAttachment(editor, selection, { preset, isCurrent })
}
