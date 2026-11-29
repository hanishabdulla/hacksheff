import { useEffect, useState } from 'react'
import { Box, type Editor, type TLPageId } from 'tldraw'
/** Passive pages and the sidebar share actual notebook exports; only one live editor is mounted. */
export function usePagePreviews(editor: Editor | null) {
  const [previews, setPreviews] = useState<Record<string, string>>({})
  useEffect(() => {
    if (!editor) return
    let disposed = false,
      timer: ReturnType<typeof setTimeout>
    const dirty = new Set<TLPageId>(editor.getPages().map((p) => p.id))
    const revisions = new Map<TLPageId, number>()
    const render = async () => {
      if (disposed) return
      if (editor.inputs.isPointing) {
        timer = setTimeout(render, 250)
        return
      }
      const pages = [...dirty]
      dirty.clear()
      for (const id of pages) {
        if (disposed) return
        const revision = (revisions.get(id) || 0) + 1
        revisions.set(id, revision)
        const ids = [...editor.getPageShapeIds(id)]
        if (!ids.length) {
          setPreviews((v) => ({ ...v, [id]: '' }))
          continue
        }
        try {
          const { blob } = await editor.toImage(ids, {
            format: 'png',
            bounds: new Box(0, 0, 960, 1320),
            background: false,
            padding: 0,
            scale: 0.75,
            pixelRatio: 1,
          })
          const reader = new FileReader()
          reader.onload = () => {
            if (!disposed && revisions.get(id) === revision && !dirty.has(id))
              setPreviews((v) => ({ ...v, [id]: String(reader.result) }))
          }
          reader.readAsDataURL(blob)
        } catch {
          /* Keep the last complete image while an uploaded asset finishes loading. */
        }
      }
    }
    const schedule = () => {
      clearTimeout(timer)
      // Wait for a real pause: rendering thumbnails between handwritten words makes the next
      // Pencil stroke stutter.
      timer = setTimeout(render, 1500)
    }
    schedule()
    const unsubscribe = editor.store.listen(
      ({ changes }) => {
        for (const record of [
          ...Object.values(changes.added),
          ...Object.values(changes.removed),
          ...Object.values(changes.updated).flat(),
        ]) {
          if (record.typeName === 'page') editor.getPages().forEach((p) => dirty.add(p.id))
          else if (record.typeName === 'shape') {
            const id =
              editor.getAncestorPageId(record) ||
              (record.parentId.startsWith('page:') ? (record.parentId as TLPageId) : undefined)
            if (id) dirty.add(id)
          }
        }
        if (dirty.size) schedule()
      },
      { scope: 'document' }
    )
    return () => {
      disposed = true
      clearTimeout(timer)
      unsubscribe()
    }
  }, [editor])
  return previews
}
