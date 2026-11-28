import { Box, createShapeId, type Editor, type TLShapeId } from 'tldraw'
import type { DiagramSelection, WorldScene } from '../worlds/contracts'
import type { AttachmentShape } from './AttachmentShape'
import { placeAttachment } from './placement'
export interface ModelAssetRequest {
  version: 1
  destination: 'new' | TLShapeId
  assets: Array<{ name: string; mimeType: string; dataUrl: string }>
  status: 'pending_integration'
}
export function attachmentsOnPage(editor: Editor) {
  return editor.getCurrentPageShapes().filter((s): s is AttachmentShape => s.type === 'attachment')
}
export async function addAttachment(
  editor: Editor,
  selection: DiagramSelection | null,
  scene: WorldScene | null,
  previewOverride?: string,
  isCurrent: () => boolean = () => true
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
  if (scene) {
    try {
      const { renderPreview } = await import('./preview')
      preview = await renderPreview(scene)
    } catch {
      throw new Error('Could not render a transparent preview. Try enabling WebGL.')
    }
  } else if (!preview && selection) {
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
    preview = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result))
      reader.onerror = reject
      reader.readAsDataURL(blob)
    })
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
      status: scene ? 'ready' : 'pending',
      assets: '[]',
    },
  })
  return id
}
