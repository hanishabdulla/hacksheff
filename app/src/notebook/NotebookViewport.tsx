import { getAssetUrls } from '@tldraw/assets/selfHosted'
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import { Tldraw, getPointerInfo, useValue, type Editor, type TLPageId } from 'tldraw'
import { WidgetShapeUtil } from '../shapes/WidgetShapeUtil'
import { readWidgetMessage, WIDGET_SCROLL_MESSAGE } from '../shapes/widgetSecurity'
import { ChalkMarkShapeUtil } from './layers/ChalkMarkShape'
import { layerShapeVisibility } from './layers/sessions'
import { AttachmentShapeUtil } from './AttachmentShape'
import { Paper, PagePreviewContext } from './Paper'
import {
  notebookLayout,
  pageAtScroll,
  isOnPaper,
  clampToPaper,
  PAGE_PADDING,
} from './scroll-layout'
const SHAPES = [WidgetShapeUtil, AttachmentShapeUtil, ChalkMarkShapeUtil]
const COMPONENTS = { Background: Paper }
/** Native vertical scrolling owns document position; tldraw only edits the active sheet. */
const localAssetUrls = getAssetUrls({ baseUrl: '/tldraw' })

export function NotebookViewport({
  editor,
  onMount,
  previews,
  children,
}: {
  editor: Editor | null
  onMount: (editor: Editor) => void | (() => void)
  previews: Record<string, string>
  children: ReactNode
}) {
  const scroll = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ w: 1000, h: 700 })
  const [manualZoom, setManualZoom] = useState<number>()
  const pages = useValue('scroll notebook pages', () => editor?.getPages() || [], [editor])
  const layout = notebookLayout(size.w, size.h, pages.length, manualZoom)
  const state = useRef({ layout, pages, size })
  state.current = { layout, pages, size }
  const acceptedScroll = useRef(0)
  const scrollAllowedUntil = useRef(0)
  const selectedByScroll = useRef<TLPageId | null>(null)
  const inkPointer = useRef<number | null>(null)
  const blockedPointers = useRef(new Set<number>())
  const applyPosition = useRef(() => {})
  useLayoutEffect(() => {
    const node = scroll.current
    if (!node) return
    const resize = () => setSize({ w: node.clientWidth, h: node.clientHeight })
    resize()
    const observer = new ResizeObserver(resize)
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  useLayoutEffect(() => {
    if (!editor || !scroll.current) return
    const node = scroll.current
    const index = Math.max(
      0,
      pages.findIndex((p) => p.id === editor.getCurrentPageId())
    )
    node.scrollTop = index * layout.pitch
    acceptedScroll.current = node.scrollTop
    editor.getContainer().dataset.notebookScroll = 'true'
    editor.setCameraOptions({ isLocked: true, wheelBehavior: 'none' })
    const position = () => {
      const { layout, pages } = state.current
      const index = Math.max(
        0,
        pages.findIndex((p) => p.id === editor.getCurrentPageId())
      )
      editor.updateViewportScreenBounds(editor.getContainer())
      editor.setCamera(
        {
          x: layout.left / layout.zoom,
          y: (PAGE_PADDING + index * layout.pitch - node.scrollTop) / layout.zoom,
          z: layout.zoom,
        },
        { force: true, immediate: true }
      )
    }
    applyPosition.current = position
    position()
  }, [editor, size.w, size.h, layout.zoom, pages.length])
  useEffect(() => {
    if (!editor || !scroll.current) return
    const node = scroll.current
    let previous = editor.getCurrentPageId()
    const unsubscribe = editor.store.listen(() => {
      const id = editor.getCurrentPageId()
      if (previous === id) return
      previous = id
      if (selectedByScroll.current === id) selectedByScroll.current = null
      else {
        const index = state.current.pages.findIndex((p) => p.id === id)
        node.scrollTop = Math.max(0, index) * state.current.layout.pitch
        acceptedScroll.current = node.scrollTop
      }
      applyPosition.current()
    })
    const fit = () => {
      setManualZoom(undefined)
      const index = state.current.pages.findIndex((p) => p.id === editor.getCurrentPageId())
      node.scrollTop = Math.max(0, index) * state.current.layout.pitch
      acceptedScroll.current = node.scrollTop
      applyPosition.current()
    }
    editor.getContainer().addEventListener('chalk-fit-page', fit)
    // Capture before tldraw's gesture listeners: ordinary scrolling never pans its camera.
    const wheel = (event: WheelEvent) => {
      if ((event.target as HTMLElement).closest('.context-explore,input,textarea,select')) return
      event.stopPropagation()
      scrollAllowedUntil.current = performance.now() + 600
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault()
        const { layout } = state.current
        setManualZoom(
          Math.max(
            layout.fitZoom * 0.5,
            Math.min(layout.maxZoom, layout.zoom * Math.exp(-event.deltaY * 0.004))
          )
        )
      }
    }
    node.addEventListener('wheel', wheel, { capture: true, passive: false })
    // Wheel/touch inside a sandboxed widget never reaches this document, but the browser still
    // chains an unconsumed scroll to the notebook. The widget bridge reports that intent so the
    // focus-scroll guard in onScroll accepts it instead of snapping the page back.
    const widgetScroll = (event: MessageEvent) => {
      const message = readWidgetMessage(event, WIDGET_SCROLL_MESSAGE, node)
      if (!message) return
      scrollAllowedUntil.current =
        performance.now() + (message.data.kind === 'touch' ? 1800 : 600)
    }
    window.addEventListener('message', widgetScroll)
    // A resting palm must not start native scrolling during an active Pencil stroke.
    const rejectPalm = (event: TouchEvent) => {
      if (
        inkPointer.current !== null &&
        event.target instanceof Node &&
        node.contains(event.target)
      ) {
        event.preventDefault()
        event.stopPropagation()
      } else if (
        event.target instanceof Node &&
        node.contains(event.target) &&
        event.type === 'touchmove'
      ) {
        scrollAllowedUntil.current = performance.now() + 1800
      }
    }
    const ownerDocument = node.ownerDocument
    ownerDocument.addEventListener('touchstart', rejectPalm, { capture: true, passive: false })
    ownerDocument.addEventListener('touchmove', rejectPalm, { capture: true, passive: false })
    return () => {
      unsubscribe()
      editor.getContainer().removeEventListener('chalk-fit-page', fit)
      node.removeEventListener('wheel', wheel, true)
      window.removeEventListener('message', widgetScroll)
      ownerDocument.removeEventListener('touchstart', rejectPalm, true)
      ownerDocument.removeEventListener('touchmove', rejectPalm, true)
      delete editor.getContainer().dataset.notebookScroll
    }
  }, [editor])
  const onScroll = () => {
    if (!editor || !scroll.current) return
    const top = scroll.current.scrollTop
    // Focus/scrollIntoView inside a sticky canvas must not silently navigate the book.
    if (
      Math.abs(top - acceptedScroll.current) > 1 &&
      performance.now() > scrollAllowedUntil.current
    ) {
      scroll.current.scrollTop = acceptedScroll.current
      return
    }
    acceptedScroll.current = top
    const { layout, pages, size } = state.current
    const index = pageAtScroll(scroll.current.scrollTop, size.h, layout.pitch, pages.length)
    const next = pages[index]?.id
    if (next && next !== editor.getCurrentPageId()) {
      if (editor.inputs.isPointing) editor.complete()
      selectedByScroll.current = next
      editor.setCurrentPage(next)
    }
    applyPosition.current()
  }
  const isControl = (target: EventTarget) =>
    target instanceof Element && !!target.closest('button,input,textarea,select,a,.context-explore')
  const touchCanEdit = (target: EventTarget) =>
    target instanceof Element &&
    (!!target.closest('.chalk-explore-lasso-target') ||
      !!target.closest('.notebook-attachment') ||
      (editor?.getCurrentToolId() === 'select' && !!target.closest('.chalk-widget-header')))
  const pointerDown = (event: ReactPointerEvent) => {
    if (!editor || isControl(event.target)) return
    if (event.pointerType === 'touch' && !touchCanEdit(event.target)) {
      event.stopPropagation()
      return
    }
    if (
      event.button !== 0 ||
      (event.target instanceof Element && event.target.closest('.chalk-explore'))
    )
      return
    const point = editor.screenToPage({ x: event.clientX, y: event.clientY })
    if (!isOnPaper(point, 4)) {
      // Clicking another visible sheet selects that sheet without creating a stray mark.
      if (scroll.current) {
        const { layout, pages } = state.current,
          rect = scroll.current.getBoundingClientRect()
        const y = event.clientY - rect.top + scroll.current.scrollTop - PAGE_PADDING
        const index = Math.floor(y / layout.pitch),
          within = y - index * layout.pitch
        if (
          event.clientX - rect.left >= layout.left &&
          event.clientX - rect.left <= layout.left + 960 * layout.zoom &&
          within >= 0 &&
          within < 1320 * layout.zoom &&
          pages[index]
        ) {
          selectedByScroll.current = pages[index].id
          editor.setCurrentPage(pages[index].id)
          applyPosition.current()
          if (['draw', 'highlight', 'eraser', 'text'].includes(editor.getCurrentToolId()))
            inkPointer.current = event.pointerId
          return
        }
      }
      event.stopPropagation()
      blockedPointers.current.add(event.pointerId)
      return
    }
    if (['draw', 'highlight', 'eraser', 'text'].includes(editor.getCurrentToolId()))
      inkPointer.current = event.pointerId
  }
  const pointerMove = (event: ReactPointerEvent) => {
    if (!editor) return
    if (blockedPointers.current.has(event.pointerId)) {
      event.stopPropagation()
      return
    }
    if (inkPointer.current !== event.pointerId) return
    const point = editor.screenToPage({ x: event.clientX, y: event.clientY })
    if (isOnPaper(point, 4)) return
    event.stopPropagation()
    const screen = editor.pageToScreen(clampToPaper(point))
    const info = {
      ...getPointerInfo(editor, event),
      point: { ...screen, z: event.pressure },
      target: 'canvas' as const,
      type: 'pointer' as const,
    }
    editor.dispatch({ ...info, name: 'pointer_move' })
    editor.dispatch({ ...info, button: 0, name: 'pointer_up' })
    editor.complete()
    inkPointer.current = null
    blockedPointers.current.add(event.pointerId)
  }
  const pointerUp = (event: ReactPointerEvent) => {
    blockedPointers.current.delete(event.pointerId)
    if (inkPointer.current === event.pointerId) inkPointer.current = null
  }
  return (
    <div
      ref={scroll}
      className="notebook-scroll"
      role="region"
      tabIndex={0}
      aria-label="Scrollable notebook pages"
      onScroll={onScroll}
      onPointerDownCapture={(event) => {
        const rect = event.currentTarget.getBoundingClientRect()
        if (event.clientX >= rect.right - 18) scrollAllowedUntil.current = performance.now() + 10000
        else if (event.pointerType !== 'touch') scrollAllowedUntil.current = 0
      }}
      onKeyDownCapture={(event) => {
        if (
          !isControl(event.target) &&
          ['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', 'Home', 'End', ' '].includes(event.key)
        )
          scrollAllowedUntil.current = performance.now() + 600
      }}
    >
      <div className="notebook-scroll-content" style={{ height: layout.totalHeight }}>
        <div
          className="notebook-editor"
          style={{ height: size.h }}
          onPointerDownCapture={pointerDown}
          onPointerMoveCapture={pointerMove}
          onPointerUpCapture={pointerUp}
          onPointerCancelCapture={pointerUp}
          onTouchStartCapture={(event) => {
            if (!isControl(event.target) && !touchCanEdit(event.target)) event.stopPropagation()
          }}
          onTouchMoveCapture={(event) => {
            if (!isControl(event.target) && !touchCanEdit(event.target)) event.stopPropagation()
          }}
        >
          <PagePreviewContext.Provider value={previews}>
            <Tldraw
              assetUrls={localAssetUrls}
              hideUi
              getShapeVisibility={layerShapeVisibility}
              persistenceKey="chalk-tutor-v1"
              shapeUtils={SHAPES}
              components={COMPONENTS}
              onMount={onMount}
            />
          </PagePreviewContext.Provider>
          {children}
        </div>
      </div>
    </div>
  )
}
