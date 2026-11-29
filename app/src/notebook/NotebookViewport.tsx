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
  persistenceKey = 'chalk-tutor-v1',
  children,
}: {
  editor: Editor | null
  onMount: (editor: Editor) => void | (() => void)
  previews: Record<string, string>
  persistenceKey?: string
  children: ReactNode
}) {
  const scroll = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ w: 1000, h: 700 })
  const [manualZoom, setManualZoom] = useState<number>()
  const pages = useValue('scroll notebook pages', () => editor?.getPages() || [], [editor])
  const layout = notebookLayout(size.w, size.h, pages.length, manualZoom)
  const state = useRef({ layout, pages, size })
  state.current = { layout, pages, size }
  const prevPitch = useRef<number | null>(null)
  const acceptedScroll = useRef(0)
  const scrollAllowedUntil = useRef(0)
  const lastAllowedScrollAt = useRef(Number.NEGATIVE_INFINITY)
  const selectedByScroll = useRef<TLPageId | null>(null)
  const inkPointer = useRef<number | null>(null)
  const blockedPointers = useRef(new Set<number>())
  const enforcingCamera = useRef(false)
  const gestureBaseZoom = useRef<number | null>(null)
  const applyPosition = useRef(() => {})

  useLayoutEffect(() => {
    const node = scroll.current
    if (!node) return
    const resize = () => {
      const w = node.clientWidth
      const h = node.clientHeight
      if (w <= 0 || h <= 0) return
      setSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }))
    }
    resize()
    const observer = new ResizeObserver(resize)
    observer.observe(node)
    return () => observer.disconnect()
  }, [])

  useLayoutEffect(() => {
    if (!editor || !scroll.current) return
    const node = scroll.current
    const livePages = editor.getPages()
    const index = Math.max(
      0,
      livePages.findIndex((p) => p.id === editor.getCurrentPageId())
    )
    const maxScroll = Math.max(0, layout.totalHeight - size.h)
    if (prevPitch.current !== null && prevPitch.current > 0 && prevPitch.current !== layout.pitch) {
      // Preserve relative document scroll position smoothly when zooming or resizing.
      scrollAllowedUntil.current = 0
      lastAllowedScrollAt.current = Number.NEGATIVE_INFINITY
      const ratio = acceptedScroll.current / prevPitch.current
      node.scrollTop = Math.max(0, Math.min(maxScroll, ratio * layout.pitch))
    } else {
      node.scrollTop = Math.max(0, Math.min(maxScroll, index * layout.pitch))
    }
    prevPitch.current = layout.pitch
    acceptedScroll.current = node.scrollTop
    editor.getContainer().dataset.notebookScroll = 'true'
    editor.setCameraOptions({ isLocked: true, wheelBehavior: 'none' })

    const position = () => {
      if (enforcingCamera.current) return
      const { layout: currentLayout, size: currentSize } = state.current
      if (!Number.isFinite(currentLayout.zoom) || currentLayout.zoom <= 0) return
      const currentPages = editor.getPages()
      const currentIndex = Math.max(
        0,
        currentPages.findIndex((p) => p.id === editor.getCurrentPageId())
      )
      const currentMaxScroll = Math.max(0, currentLayout.totalHeight - currentSize.h)
      const clampedTop = Math.max(0, Math.min(currentMaxScroll, node.scrollTop))
      if (Math.abs(node.scrollTop - clampedTop) > 1) {
        node.scrollTop = clampedTop
        acceptedScroll.current = clampedTop
      }
      const targetX = currentLayout.left / currentLayout.zoom
      const targetY = (PAGE_PADDING + currentIndex * currentLayout.pitch - clampedTop) / currentLayout.zoom
      const targetZ = currentLayout.zoom
      enforcingCamera.current = true
      try {
        editor.updateViewportScreenBounds(editor.getContainer())
        const cam = editor.getCamera()
        if (
          Math.abs(cam.x - targetX) > 0.01 ||
          Math.abs(cam.y - targetY) > 0.01 ||
          Math.abs(cam.z - targetZ) > 0.0001
        ) {
          editor.setCamera(
            { x: targetX, y: targetY, z: targetZ },
            { force: true, immediate: true }
          )
        }
      } finally {
        enforcingCamera.current = false
      }
    }
    applyPosition.current = position
    position()
  }, [editor, size.w, size.h, layout.zoom, layout.pitch, layout.totalHeight, pages.length])

  useEffect(() => {
    if (!editor || !scroll.current) return
    const node = scroll.current
    let previous = editor.getCurrentPageId()

    const unsubscribe = editor.store.listen(() => {
      const id = editor.getCurrentPageId()
      const livePages = editor.getPages()
      if (previous !== id) {
        previous = id
        if (selectedByScroll.current === id) selectedByScroll.current = null
        else {
          scrollAllowedUntil.current = 0
          lastAllowedScrollAt.current = Number.NEGATIVE_INFINITY
          const { layout: curLayout, size: curSize } = state.current
          const nextLayout = notebookLayout(curSize.w, curSize.h, livePages.length, curLayout.zoom)
          const index = livePages.findIndex((p) => p.id === id)
          const maxScroll = Math.max(0, nextLayout.totalHeight - curSize.h)
          node.scrollTop = Math.max(0, Math.min(maxScroll, Math.max(0, index) * nextLayout.pitch))
          acceptedScroll.current = node.scrollTop
        }
        applyPosition.current()
        return
      }
      // Self-heal if IndexedDB hydration, BroadcastChannel sync, search, or a gesture mutates the camera.
      if (!enforcingCamera.current) {
        const { layout: curLayout } = state.current
        const index = Math.max(0, livePages.findIndex((p) => p.id === id))
        const expectedX = curLayout.left / curLayout.zoom
        const expectedY = (PAGE_PADDING + index * curLayout.pitch - node.scrollTop) / curLayout.zoom
        const cam = editor.getCamera()
        if (
          !Number.isFinite(cam.x) ||
          !Number.isFinite(cam.y) ||
          !Number.isFinite(cam.z) ||
          Math.abs(cam.x - expectedX) > 0.5 ||
          Math.abs(cam.y - expectedY) > 0.5 ||
          Math.abs(cam.z - curLayout.zoom) > 0.002
        ) {
          applyPosition.current()
        }
      }
    })

    const fit = () => {
      setManualZoom(undefined)
      const { size: curSize } = state.current
      const livePages = editor.getPages()
      const fitLayout = notebookLayout(curSize.w, curSize.h, livePages.length, undefined)
      const index = Math.max(0, livePages.findIndex((p) => p.id === editor.getCurrentPageId()))
      const maxScroll = Math.max(0, fitLayout.totalHeight - curSize.h)
      node.scrollTop = Math.max(0, Math.min(maxScroll, index * fitLayout.pitch))
      prevPitch.current = fitLayout.pitch
      acceptedScroll.current = node.scrollTop
      applyPosition.current()
    }
    editor.getContainer().addEventListener('chalk-fit-page', fit)
    const followLesson = (event: Event) => {
      const detail = (event as CustomEvent<{ pageId: TLPageId; point: { x: number; y: number } }>).detail
      if (!detail || detail.pageId !== editor.getCurrentPageId() || !Number.isFinite(detail.point.x) || !Number.isFinite(detail.point.y)) return
      const screen = editor.pageToScreen(detail.point), bounds = node.getBoundingClientRect()
      const caption = document.querySelector('.guided-caption')?.getBoundingClientRect()
      const top = bounds.top + 60
      // Keep the full line of active handwriting above the floating sentence caption.
      const bottom = Math.max(top, Math.min(bounds.bottom - 125, caption ? caption.top - 45 : bounds.bottom - 125))
      if (screen.y < top || screen.y > bottom) {
        scrollAllowedUntil.current = 0
        lastAllowedScrollAt.current = Number.NEGATIVE_INFINITY
        node.scrollTop += screen.y - Math.max(top, Math.min(bottom, screen.y))
        acceptedScroll.current = node.scrollTop
        applyPosition.current()
      }
    }
    editor.getContainer().addEventListener('markr-follow-lesson', followLesson)

    // Capture before tldraw's gesture listeners: ordinary scrolling never pans its camera.
    const wheel = (event: WheelEvent) => {
      if ((event.target as HTMLElement).closest('.context-explore,input,textarea,select')) return
      event.stopPropagation()
      const now = performance.now()
      scrollAllowedUntil.current = now + 2500
      lastAllowedScrollAt.current = now
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault()
        const { layout: curLayout } = state.current
        const delta = Math.max(-120, Math.min(120, event.deltaY))
        setManualZoom(
          Math.max(
            curLayout.fitZoom * 0.5,
            Math.min(curLayout.maxZoom, curLayout.zoom * Math.exp(-delta * 0.004))
          )
        )
      }
    }
    node.addEventListener('wheel', wheel, { capture: true, passive: false })

    // Capture WebKit/macOS trackpad GestureEvents before tldraw's useGestureEvents can hijack camera (x, y, z).
    const onGestureStart = (event: Event) => {
      event.preventDefault()
      event.stopPropagation()
      gestureBaseZoom.current = state.current.layout.zoom
    }
    const onGestureChange = (event: Event) => {
      event.preventDefault()
      event.stopPropagation()
      const scale = Number((event as Event & { scale?: number }).scale)
      if (!Number.isFinite(scale) || scale <= 0) return
      const { layout: curLayout } = state.current
      const base = gestureBaseZoom.current ?? curLayout.zoom
      setManualZoom(
        Math.max(curLayout.fitZoom * 0.5, Math.min(curLayout.maxZoom, base * scale))
      )
    }
    const onGestureEnd = (event: Event) => {
      event.preventDefault()
      event.stopPropagation()
      gestureBaseZoom.current = null
    }
    node.addEventListener('gesturestart', onGestureStart, { capture: true, passive: false })
    node.addEventListener('gesturechange', onGestureChange, { capture: true, passive: false })
    node.addEventListener('gestureend', onGestureEnd, { capture: true, passive: false })

    // Wheel/touch inside a sandboxed widget never reaches this document, but the browser still
    // chains an unconsumed scroll to the notebook. The widget bridge reports that intent so the
    // focus-scroll guard in onScroll accepts it instead of snapping the page back.
    const widgetScroll = (event: MessageEvent) => {
      const message = readWidgetMessage(event, WIDGET_SCROLL_MESSAGE, node)
      if (!message) return
      const now = performance.now()
      scrollAllowedUntil.current = now + (message.data.kind === 'touch' ? 2500 : 1200)
      lastAllowedScrollAt.current = now
    }
    window.addEventListener('message', widgetScroll)

    // Re-sync camera whenever tab regains focus or visibility so GPU/compositor states never stay blank.
    const resync = () => {
      if (!document.hidden) requestAnimationFrame(() => applyPosition.current())
    }
    document.addEventListener('visibilitychange', resync)
    window.addEventListener('focus', resync)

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
        const now = performance.now()
        scrollAllowedUntil.current = now + 2500
        lastAllowedScrollAt.current = now
      }
    }
    const ownerDocument = node.ownerDocument
    ownerDocument.addEventListener('touchstart', rejectPalm, { capture: true, passive: false })
    ownerDocument.addEventListener('touchmove', rejectPalm, { capture: true, passive: false })
    return () => {
      unsubscribe()
      editor.getContainer().removeEventListener('chalk-fit-page', fit)
      editor.getContainer().removeEventListener('markr-follow-lesson', followLesson)
      node.removeEventListener('wheel', wheel, true)
      node.removeEventListener('gesturestart', onGestureStart, true)
      node.removeEventListener('gesturechange', onGestureChange, true)
      node.removeEventListener('gestureend', onGestureEnd, true)
      window.removeEventListener('message', widgetScroll)
      document.removeEventListener('visibilitychange', resync)
      window.removeEventListener('focus', resync)
      ownerDocument.removeEventListener('touchstart', rejectPalm, true)
      ownerDocument.removeEventListener('touchmove', rejectPalm, true)
      delete editor.getContainer().dataset.notebookScroll
    }
  }, [editor])

  const onScroll = () => {
    if (!editor || !scroll.current) return
    const now = performance.now()
    const top = scroll.current.scrollTop
    const withinAllowedWindow =
      now <= scrollAllowedUntil.current || now - lastAllowedScrollAt.current <= 220
    // Focus/scrollIntoView inside a sticky canvas must not silently navigate the book while drawing.
    if (!withinAllowedWindow) {
      // Page selection, fitting and ResizeObserver updates own their chosen page.
      // Their queued native scroll events must not reselect a neighbouring sheet by its centre.
      if (Math.abs(top - acceptedScroll.current) > 1) scroll.current.scrollTop = acceptedScroll.current
      applyPosition.current()
      return
    }
    lastAllowedScrollAt.current = now
    acceptedScroll.current = top
    const { layout: curLayout, pages: curPages, size: curSize } = state.current
    const index = pageAtScroll(scroll.current.scrollTop, curSize.h, curLayout.pitch, curPages.length)
    const next = curPages[index]?.id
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
        const { layout: curLayout, pages: curPages } = state.current,
          rect = scroll.current.getBoundingClientRect()
        const y = event.clientY - rect.top + scroll.current.scrollTop - PAGE_PADDING
        const index = Math.floor(y / curLayout.pitch),
          within = y - index * curLayout.pitch
        if (
          event.clientX - rect.left >= curLayout.left &&
          event.clientX - rect.left <= curLayout.left + 960 * curLayout.zoom &&
          within >= 0 &&
          within < 1320 * curLayout.zoom &&
          curPages[index]
        ) {
          selectedByScroll.current = curPages[index].id
          editor.setCurrentPage(curPages[index].id)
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
        // Allow scrollbar dragging anywhere near the right gutter (macOS overlay scrollbars can be up to 24px).
        if (event.clientX >= rect.right - 26) {
          const now = performance.now()
          scrollAllowedUntil.current = now + 15000
          lastAllowedScrollAt.current = now
        } else if (event.pointerType !== 'touch' && inkPointer.current !== null) {
          scrollAllowedUntil.current = 0
        }
      }}
      onKeyDownCapture={(event) => {
        if (
          !isControl(event.target) &&
          ['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', 'Home', 'End', ' '].includes(event.key)
        ) {
          const now = performance.now()
          scrollAllowedUntil.current = now + 1200
          lastAllowedScrollAt.current = now
        }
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
              licenseKey={import.meta.env.VITE_TLDRAW_LICENSE_KEY}
              assetUrls={localAssetUrls}
              hideUi
              getShapeVisibility={layerShapeVisibility}
              persistenceKey={persistenceKey}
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
