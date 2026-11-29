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
        pages = editor.getPages(),
        bounds = editor.getViewportScreenBounds()
      return {
        x,
        y,
        z: editor.getZoomLevel(),
        viewportH: bounds.h || 1000,
        pages,
        current: editor.getCurrentPageId(),
        index: pages.findIndex((p) => p.id === editor.getCurrentPageId()),
      }
    },
    [editor]
  )
  const pitch = PAGE_HEIGHT * view.z + PAGE_GAP
  const sheetHeight = PAGE_HEIGHT * view.z

  return (
    <>
      {view.pages.map((page, index) => {
        const isCurrent = page.id === view.current
        const top = view.y + (index - view.index) * pitch
        // Cull distant off-screen preview sheets so zoomed multi-page notebooks never exceed GPU tile limits.
        if (!isCurrent && (top + sheetHeight < -view.viewportH || top > view.viewportH * 2)) {
          return null
        }
        return (
          <div
            key={page.id}
            className={isCurrent ? 'paper-sheet' : 'paper-preview-sheet'}
            data-page-id={page.id}
            aria-hidden="true"
            style={{
              transform: `translate3d(${view.x}px, ${top}px, 0) scale(${view.z})`,
            }}
          >
            {!isCurrent && previews[page.id] && (
              <img src={previews[page.id]} alt="" draggable={false} />
            )}
          </div>
        )
      })}
    </>
  )
}
