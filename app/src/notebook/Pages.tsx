import { useEffect, useState } from 'react'
import { Plus, X } from 'lucide-react'
import { Box, useValue, type Editor, type TLPageId } from 'tldraw'
export function Pages({
  editor,
  onClose,
  onAdd,
  onSwitch,
}: {
  editor: Editor
  onClose: () => void
  onAdd: () => void
  onSwitch: (id: TLPageId) => void
}) {
  const pages = useValue('notebook pages', () => editor.getPages(), [editor])
  const current = useValue('current notebook page', () => editor.getCurrentPageId(), [editor])
  const [images, setImages] = useState<Record<string, string>>({})
  useEffect(() => {
    let cancelled = false
    const timer = setTimeout(async () => {
      for (const page of pages) {
        const ids = [...editor.getPageShapeIds(page.id)]
        if (!ids.length) continue
        try {
          const { blob } = await editor.toImage(ids, {
            format: 'png',
            bounds: new Box(0, 0, 960, 1320),
            background: false,
            scale: 0.2,
            pixelRatio: 1,
            padding: 0,
          })
          const reader = new FileReader()
          reader.onload = () => {
            if (!cancelled) setImages((v) => ({ ...v, [page.id]: String(reader.result) }))
          }
          reader.readAsDataURL(blob)
        } catch {
          /* Blank thumbnail remains usable. */
        }
      }
    }, 350)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [editor, current, pages])
  return (
    <aside className="page-sidebar" aria-label="Notebook pages">
      <header>
        <span>Pages</span>
        <button aria-label="Close pages" onClick={onClose}>
          <X size={17} />
        </button>
      </header>
      <div className="page-list">
        {pages.map((p, i) => (
          <button
            key={p.id}
            className={`page-thumbnail ${p.id === current ? 'selected' : ''}`}
            onClick={() => onSwitch(p.id)}
            aria-label={`Page ${i + 1}: ${p.name}`}
            aria-current={p.id === current ? 'page' : undefined}
          >
            <div className="thumbnail-paper">
              {images[p.id] && <img src={images[p.id]} alt="" />}
            </div>
            <span>
              {i + 1}
              <span>{p.name.split(' · ')[0]}</span>
            </span>
          </button>
        ))}
      </div>
      <button className="add-page" onClick={onAdd}>
        <Plus size={17} /> Add page
      </button>
    </aside>
  )
}
