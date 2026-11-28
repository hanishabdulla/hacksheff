import { createContext, useContext } from 'react'
import { useEditor, useValue } from 'tldraw'
import { PAGE_GAP, PAGE_HEIGHT } from './scroll-layout'
export const PagePreviewContext = createContext<Record<string, string>>({})
export function Paper() {
  const editor = useEditor()
  const previews = useContext(PagePreviewContext)
  const view = useValue(
    'paper stack',
    () => {
      const { x, y } = editor.pageToViewport({ x: 0, y: 0 }),
        pages = editor.getPages()
      return {
        x,
        y,
        z: editor.getZoomLevel(),
        pages,
        current: editor.getCurrentPageId(),
        index: pages.findIndex((p) => p.id === editor.getCurrentPageId()),
      }
    },
    [editor]
  )
  return (
    <>
      {view.pages.map((page, index) => (
        <div
          key={page.id}
          className={page.id === view.current ? 'paper-sheet' : 'paper-preview-sheet'}
          data-page-id={page.id}
          aria-hidden="true"
          style={{
            transform: `translate(${view.x}px,${view.y + (index - view.index) * (PAGE_HEIGHT * view.z + PAGE_GAP)}px) scale(${view.z})`,
          }}
        >
          {page.id !== view.current && previews[page.id] && (
            <img src={previews[page.id]} alt="" draggable={false} />
          )}
        </div>
      ))}
    </>
  )
}
