import { Box, createShapeId, type Editor, type TLShapeId } from 'tldraw'
import type { DiagramSelection, WorldScene } from '../worlds/contracts'
import type { SpatialWidgetPreset } from '../pearce/spatialPresets'
import type { AttachmentShape } from './AttachmentShape'
import { placeAttachment, type Rect } from './placement'

export interface ModelAssetRequest {
  version: 1
  kind?: 'diagram2d' | 'catalog' | 'cad'
  destination: 'new' | TLShapeId
  catalogId?: string
  spatialPreset?: SpatialWidgetPreset
  diagramParams?: { mode?: 'extrude' | 'revolve' | 'relief' }
  assets: Array<{ name: string; mimeType: string; dataUrl: string }>
  status: 'ready' | 'pending_integration'
}

export function attachmentsOnPage(editor: Editor) {
  return editor.getCurrentPageShapes().filter((s): s is AttachmentShape => s.type === 'attachment')
}

export async function addAttachment(
  editor: Editor,
  selection: DiagramSelection | null,
  scene: WorldScene | null,
  previewOverride?: string,
  isCurrent: () => boolean = () => true,
  anchorOnly = false
) {
  const page = editor.getCurrentPageId()
  const mode = scene ? 'simulation' : 'inspection'
  const existing = scene
    ? attachmentsOnPage(editor).find((s) => {
        try {
          return !!s.props.scene && JSON.parse(s.props.scene).id === scene.id
        } catch {
          return false
        }
      })
    : undefined

  let preview = previewOverride || ''
  let sourceCropDataUrl = ''

  if (scene) {
    try {
      const { renderPreview } = await import('./preview')
      preview = await renderPreview(scene)
    } catch {
      throw new Error('Could not render a transparent preview. Try enabling WebGL.')
    }
  } else if (!anchorOnly && !preview && selection && selection.shapeIds.length > 0) {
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
    // Synthesize a live transparent 3D preview from the circled notebook diagram
    try {
      const { synthesizeDiagramFromDataUrl, renderObjectToTransparentPng } = await import(
        '../pearce/load'
      )
      const synth = await synthesizeDiagramFromDataUrl(sourceCropDataUrl, 'Selected model')
      preview = renderObjectToTransparentPng(synth.group)
    } catch {
      // Keep crisp cropped notebook sketch if WebGL or closed contour isn't available
    }
  }

  if (page !== editor.getCurrentPageId() || !isCurrent()) return
  if (existing) {
    editor.run(
      () =>
        editor.updateShape({
          id: existing.id,
          type: 'attachment',
          props: { scene: JSON.stringify(scene), preview },
        }),
      { ignoreShapeLock: true }
    )
    return existing.id
  }

  const occupied = editor
    .getCurrentPageShapes()
    .map((s) => editor.getShapePageBounds(s))
    .filter((b) => !!b)
  const position = placeAttachment(selection?.bounds || { x: 64, y: 160, w: 240, h: 40 }, occupied)
  if (!position)
    throw new Error(
      'There is no clear space for this model. Add a blank page or move some notes, then try again.'
    )

  const id = createShapeId()
  const initialAssets: ModelAssetRequest[] = sourceCropDataUrl
    ? [
        {
          version: 1,
          kind: 'diagram2d',
          destination: 'new',
          assets: [
            { name: 'Selected model', mimeType: 'image/png', dataUrl: sourceCropDataUrl },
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
      mode,
      preview,
      scene: scene ? JSON.stringify(scene) : '',
      sourceIds: JSON.stringify(selection?.shapeIds || []),
      status: 'ready',
      assets: JSON.stringify(initialAssets),
    },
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
  const { MODEL_CATALOG, loadModelFromUrl, renderObjectToTransparentPng } = await import(
    '../pearce/load'
  )
  const item = MODEL_CATALOG.find((m) => m.id === catalogId) ?? MODEL_CATALOG[0]
  let preview = ''
  try {
    const res = await loadModelFromUrl(item.url, item.name)
    preview = renderObjectToTransparentPng(res.root)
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
                  ? { diagramParams: { ...(entry.diagramParams || {}), mode: preset.convertMode } }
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
