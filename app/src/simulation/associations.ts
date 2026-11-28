import type { Editor, JsonObject, TLPageId, TLShapeId } from 'tldraw'
import type { DiagramSelection } from '../worlds/contracts'
import type { AttachmentShape } from '../notebook/AttachmentShape'
import type { ParameterValue, ScientificScene } from './contracts'
import { normalizeScene } from './validation'

export interface AttachmentLink {
  version: 1
  pageId: TLPageId
  live: boolean
  sourceBounds: DiagramSelection['bounds']
  originalBounds: DiagramSelection['bounds']
  originalSourceIds: string[]
  sourceScene: ScientificScene
  sourceFingerprint: string
  overrides: Record<string, ParameterValue>
}
export type AttachmentSyncStatus = 'idle' | 'waiting' | 'syncing' | 'preview' | 'error' | 'paused'
export interface AttachmentAssociation {
  attachmentId: TLShapeId
  pageId: TLPageId
  selection: DiagramSelection
  link: AttachmentLink
  scene: ScientificScene
}
const finiteBounds = (input: unknown): input is DiagramSelection['bounds'] => {
  const b = input as DiagramSelection['bounds'] | undefined
  return !!b && [b.x, b.y, b.w, b.h].every(Number.isFinite) && b.w > 0 && b.h > 0
}
function idsFromJson(text: string): string[] {
  try {
    const value = JSON.parse(text)
    return Array.isArray(value)
      ? [
          ...new Set(
            value.filter((id): id is string => typeof id === 'string' && id.startsWith('shape:'))
          ),
        ]
      : []
  } catch {
    return []
  }
}
export function sourceFingerprint(editor: Editor, ids: string[]) {
  const records = [...ids]
    .sort()
    .map((id) => editor.getShape(id as TLShapeId))
    .filter(Boolean)
    .filter((shape) => shape!.type !== 'attachment' && !shape!.meta.ai)
    .map((shape) => ({
      id: shape!.id,
      parentId: shape!.parentId,
      x: shape!.x,
      y: shape!.y,
      rotation: shape!.rotation,
      opacity: shape!.opacity,
      props: shape!.props,
    }))
  const text = JSON.stringify(records)
  let hash = 2166136261
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0).toString(36)
}
export function sourceBounds(
  editor: Editor,
  ids: string[]
): DiagramSelection['bounds'] | undefined {
  const boxes = ids.map((id) => editor.getShapePageBounds(id as TLShapeId)).filter((b) => !!b)
  if (!boxes.length) return
  const x = Math.min(...boxes.map((b) => b!.x)),
    y = Math.min(...boxes.map((b) => b!.y))
  const right = Math.max(...boxes.map((b) => b!.x + b!.w)),
    bottom = Math.max(...boxes.map((b) => b!.y + b!.h))
  return { x, y, w: Math.max(1, right - x), h: Math.max(1, bottom - y) }
}
export function makeAttachmentLink(
  editor: Editor,
  pageId: TLPageId,
  selection: DiagramSelection,
  scene: ScientificScene
): AttachmentLink {
  return {
    version: 1,
    pageId,
    live: true,
    sourceBounds: { ...selection.bounds },
    originalBounds: { ...selection.bounds },
    originalSourceIds: [...selection.shapeIds],
    sourceScene: scene,
    sourceFingerprint: sourceFingerprint(editor, selection.shapeIds),
    overrides: {},
  }
}
export function linkMetadata(link: AttachmentLink): JsonObject {
  // Strip optional undefined descriptor fields before passing data to tldraw's JSON validator.
  return JSON.parse(JSON.stringify(link)) as JsonObject
}
export function readAttachmentAssociation(
  editor: Editor,
  shape: AttachmentShape
): AttachmentAssociation | undefined {
  if (shape.props.mode !== 'simulation' || !shape.props.scene) return
  let scene: ScientificScene
  try {
    scene = normalizeScene(JSON.parse(shape.props.scene))
  } catch {
    return
  }
  const pageId =
    editor.getAncestorPageId(shape) ||
    (String(shape.parentId).startsWith('page:') ? (shape.parentId as TLPageId) : undefined)
  if (!pageId) return
  const ids = idsFromJson(shape.props.sourceIds).filter((id) => {
    const source = editor.getShape(id as TLShapeId)
    return (
      !!source &&
      source.type !== 'attachment' &&
      !source.meta.ai &&
      editor.isShapeInPage(source, pageId)
    )
  })
  const raw = shape.meta.chalkLink as unknown as Partial<AttachmentLink> | undefined
  let link: AttachmentLink
  if (raw?.version === 1) {
    if (
      raw.live !== true ||
      raw.pageId !== pageId ||
      !finiteBounds(raw.sourceBounds) ||
      !finiteBounds(raw.originalBounds) ||
      !Array.isArray(raw.originalSourceIds)
    )
      return
    let baseline: ScientificScene
    try {
      baseline = normalizeScene(raw.sourceScene)
    } catch {
      baseline = scene
    }
    const overrides: Record<string, ParameterValue> = {}
    if (raw.overrides && typeof raw.overrides === 'object')
      for (const [id, value] of Object.entries(raw.overrides)) {
        if (id === '__proto__' || id === 'constructor' || id === 'prototype') continue
        if (
          typeof value === 'boolean' ||
          (typeof value === 'string' && value.length < 160) ||
          (typeof value === 'number' && Number.isFinite(value))
        )
          overrides[id] = value
      }
    link = {
      version: 1,
      pageId,
      live: true,
      sourceBounds: { ...raw.sourceBounds },
      originalBounds: { ...raw.originalBounds },
      originalSourceIds: raw.originalSourceIds.filter((id) => typeof id === 'string'),
      sourceScene: baseline,
      sourceFingerprint:
        typeof raw.sourceFingerprint === 'string'
          ? raw.sourceFingerprint
          : sourceFingerprint(editor, ids),
      overrides,
    }
  } else {
    // Existing saved AI attachments restore automatically; explicit local reference scenes do not.
    if (
      !ids.length ||
      /^reference[-:]/i.test(scene.id) ||
      /reference experiment|reference pendulum|not AI recognition/i.test(scene.title)
    )
      return
    const bounds = sourceBounds(editor, ids)
    if (!bounds) return
    link = makeAttachmentLink(editor, pageId, { shapeIds: ids, bounds, imageDataUrl: '' }, scene)
  }
  return {
    attachmentId: shape.id,
    pageId,
    selection: { shapeIds: ids, bounds: { ...link.sourceBounds }, imageDataUrl: '' },
    scene,
    link,
  }
}
export function setAttachmentSyncStatus(
  editor: Editor,
  id: TLShapeId,
  status: AttachmentSyncStatus,
  error = ''
) {
  const shape = editor.getShape<AttachmentShape>(id)
  if (shape?.type !== 'attachment') return
  const current = shape.meta.chalkSync as { status?: string; error?: string } | undefined
  if (current?.status === status && (current.error || '') === error) return
  editor.run(
    () =>
      editor.updateShape({
        id,
        type: 'attachment',
        meta: { ...shape.meta, chalkSync: { status, error } },
      }),
    { ignoreShapeLock: true, history: 'ignore' }
  )
}
export function persistAttachmentLink(
  editor: Editor,
  id: TLShapeId,
  link: AttachmentLink,
  selection?: DiagramSelection
) {
  const shape = editor.getShape<AttachmentShape>(id)
  if (shape?.type !== 'attachment') return
  editor.run(
    () =>
      editor.updateShape({
        id,
        type: 'attachment',
        meta: { ...shape.meta, chalkLink: linkMetadata(link) },
        ...(selection ? { props: { sourceIds: JSON.stringify(selection.shapeIds) } } : {}),
      }),
    { ignoreShapeLock: true, history: 'ignore' }
  )
}
export function recordAttachmentParameterOverride(
  editor: Editor,
  id: TLShapeId,
  parameterId: string,
  value: ParameterValue
) {
  const shape = editor.getShape<AttachmentShape>(id)
  if (shape?.type !== 'attachment') return
  const association = readAttachmentAssociation(editor, shape)
  if (!association || !association.scene.parameters.some((p) => p.id === parameterId)) return
  if (
    (typeof value === 'number' && !Number.isFinite(value)) ||
    (typeof value === 'string' && value.length > 160)
  )
    return
  const link = {
    ...association.link,
    overrides: { ...association.link.overrides, [parameterId]: value },
  }
  persistAttachmentLink(editor, id, link)
}
