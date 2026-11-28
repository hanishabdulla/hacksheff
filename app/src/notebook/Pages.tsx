import { Plus, X } from 'lucide-react'
import { useValue, type Editor, type TLPageId } from 'tldraw'
export function Pages({
  editor,
  images,
  onClose,
  onAdd,
  onSwitch,
}: {
  editor: Editor
  images: Record<string, string>
  onClose: () => void
  onAdd: () => void
  onSwitch: (id: TLPageId) => void
}) {
  const pages = useValue('notebook pages', () => editor.getPages(), [editor])
  const current = useValue('current notebook page', () => editor.getCurrentPageId(), [editor])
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
