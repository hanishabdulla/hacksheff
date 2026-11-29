import type { Editor, TLPageId } from 'tldraw'
import { notebookHandwriting, notebookPen } from './notebookHandwriting'
import { getPageShapes, ownsLayerMark } from './sessions'
import type { ChalkMarkShape } from './ChalkMarkShape'

/** Upgrade only completed AI-owned notes; retain student ink, IDs, colours and conversation history. */
export async function refreshLayerLettering(editor: Editor, pageId: TLPageId, signal: AbortSignal) {
  for (const record of getPageShapes(editor, pageId)) {
    const shape = record as ChalkMarkShape
    const owner = shape.meta.chalkLayer as { sessionId?: string } | undefined
    if (!owner?.sessionId || !ownsLayerMark(shape, pageId, owner.sessionId) || shape.props.progress !== 1 || shape.meta.markKind !== 'note' || shape.meta.chalkPenVersion === 3 || typeof shape.meta.text !== 'string') continue
    if (signal.aborted) return
    const bounds = editor.getShapePageBounds(shape)!
    const lettering = await notebookHandwriting(shape.meta.text, 3, 3, Math.max(174, shape.props.w - 6), notebookPen(editor, bounds))
    if (signal.aborted || editor.getCurrentPageId() !== pageId) return
    const current = editor.getShape<ChalkMarkShape>(shape.id)
    if (!current || current.props.paths !== shape.props.paths || !lettering.paths.length) continue
    const points = lettering.paths.flat()
    editor.run(() => editor.updateShape<ChalkMarkShape>({
      id: shape.id, type: 'chalk-mark',
      props: { paths: JSON.stringify(lettering.paths), width: lettering.width, w: Math.max(...points.map(p => p[0])) + 3, h: Math.max(...points.map(p => p[1])) + 3 },
      meta: { ...current.meta, chalkPenVersion: 3 },
    }), { ignoreShapeLock: true, history: 'ignore' })
  }
}
