import { getAssetUrls } from '@tldraw/assets/selfHosted'
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import {
  DefaultColorStyle,
  DefaultSizeStyle,
  Tldraw,
  getPointerInfo,
  useValue,
  type Editor,
  type TLPageId,
} from 'tldraw'
import {
  MultiFingerTapRecognizer,
  hoverDotDiameter,
  isPalmContact,
  withinPenGrace,
  type TouchPoint,
} from './pencil'
import { useFingerDraw } from './fingerDraw'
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
const INK_HEX: Record<string, string> = { black: '#30343b', blue: '#436a9d', red: '#be5657', green: '#567966' }
const INK_TOOLS = ['draw', 'highlight', 'eraser']

type TouchWithType = Touch & { touchType?: 'direct' | 'stylus' }
const isStylusTouch = (t: Touch) => (t as TouchWithType).touchType === 'stylus'
const toPoints = (list: TouchList): TouchPoint[] =>
  Array.from(list)
    .filter((t) => !isStylusTouch(t))
    .map((t) => ({ id: t.identifier, x: t.clientX, y: t.clientY }))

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
  const prevContentWidth = useRef(0)
  const acceptedScroll = useRef(0)
  const scrollAllowedUntil = useRef(0)
  const lastAllowedScrollAt = useRef(Number.NEGATIVE_INFINITY)
  const selectedByScroll = useRef<TLPageId | null>(null)
  const inkPointer = useRef<number | null>(null)
  const blockedPointers = useRef(new Set<number>())
  const enforcingCamera = useRef(false)
  const gestureBaseZoom = useRef<number | null>(null)
  const applyPosition = useRef(() => {})
  const hoverDot = useRef<HTMLDivElement>(null)
  const barrelEraser = useRef<{ pointerId: number; previous: string } | null>(null)
  // Finger drawing (phones / no Pencil): one finger writes, two fingers scroll or pinch.
  const fingerDraw = useFingerDraw()
  const fingerDrawRef = useRef(fingerDraw)
  fingerDrawRef.current = fingerDraw
  const activeTouches = useRef(new Set<number>())
  /** Abandons a finger stroke that turned out to be the start of a two-finger gesture. */
  const abandonFingerStroke = useRef(() => {})
  const [gestureHud, setGestureHud] = useState<{ label: string; key: number; ms?: number } | null>(null)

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
      // Keep the same horizontal spot centred when zooming past the page width.
      const prevWidth = prevContentWidth.current || layout.contentWidth
      const centreRatio = (node.scrollLeft + size.w / 2) / prevWidth
      node.scrollLeft = Math.max(0, centreRatio * layout.contentWidth - size.w / 2)
    } else {
      node.scrollTop = Math.max(0, Math.min(maxScroll, index * layout.pitch))
    }
    prevPitch.current = layout.pitch
    prevContentWidth.current = layout.contentWidth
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
      const targetX = (currentLayout.left - node.scrollLeft) / currentLayout.zoom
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
  }, [editor, size.w, size.h, layout.zoom, layout.pitch, layout.totalHeight, layout.contentWidth, pages.length])

  useEffect(() => {
    if (!editor || !scroll.current) return
    const node = scroll.current
    let previous = editor.getCurrentPageId()

    // Session scope only (current page, camera): ink points never need this camera check.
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
        const expectedX = (curLayout.left - node.scrollLeft) / curLayout.zoom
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
    }, { scope: 'session' })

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

    // Palm rejection + multi-finger tap gestures. Finger scrolling stays native; only contacts that
    // are clearly a hand (big contact, during a stroke, or right after the Pencil lifts) are blocked.
    let lastPenAt = Number.NEGATIVE_INFINITY
    let twoFingerPan: { x: number; y: number } | null = null
    const tap = new MultiFingerTapRecognizer()
    abandonFingerStroke.current = () => {
      if (inkPointer.current !== null) {
        // tldraw's cancel() keeps the partial stroke; roll back to the stroke's own history mark.
        const drawing = editor.root.getCurrent()?.getCurrent() as { markId?: string } | undefined
        if (drawing?.markId && /\.drawing$/.test(editor.getPath())) editor.bailToMark(drawing.markId)
        editor.cancel()
        inkPointer.current = null
      }
      for (const id of activeTouches.current) blockedPointers.current.add(id)
    }
    let hudTimer: ReturnType<typeof setTimeout> | null = null
    const showHud = (label: string) => {
      if (hudTimer) clearTimeout(hudTimer)
      setGestureHud({ label, key: performance.now() })
      hudTimer = setTimeout(() => setGestureHud(null), 750)
    }
    const rejectPalm = (event: TouchEvent) => {
      if (!(event.target instanceof Node) || !node.contains(event.target)) return
      const now = performance.now()
      const changed = Array.from(event.changedTouches)
      if (changed.some(isStylusTouch)) {
        // Apple Pencil also emits touch events (touchType "stylus"): never a finger gesture. Claim
        // them so Safari can't turn a vertical stroke into a scroll, open the magnifier loupe,
        // double-tap zoom, swipe back, or hand the ink to Scribble. Text fields keep Scribble.
        lastPenAt = now
        tap.cancel()
        const editable =
          event.target instanceof Element &&
          !!event.target.closest('button,input,textarea,select,a,[contenteditable="true"]')
        if (event.type !== 'touchend' && event.type !== 'touchcancel' && event.cancelable && !editable) {
          event.preventDefault()
        }
        return
      }
      if (event.type === 'touchend' || event.type === 'touchcancel') {
        if (toPoints(event.touches).length < 2) twoFingerPan = null
        const fingers = tap.end(toPoints(event.touches).length, now, event.type === 'touchcancel')
        if (fingers && !withinPenGrace(lastPenAt, now) && !editor.getEditingShapeId()) {
          if (fingers === 2) {
            if (editor.getCanUndo()) {
              editor.undo()
              showHud('Undo')
            }
          } else if (editor.getCanRedo()) {
            editor.redo()
            showHud('Redo')
          }
        }
        return
      }
      if (event.type === 'touchstart') tap.start(toPoints(event.changedTouches), now)
      else tap.move(toPoints(event.touches))

      if (fingerDrawRef.current) {
        const fingers = toPoints(event.touches)
        if (fingers.length >= 2) {
          // Second finger landed: this is a scroll/pinch, not ink. Drop the first finger's stroke.
          const midY = (fingers[0].y + fingers[1].y) / 2
          const midX = (fingers[0].x + fingers[1].x) / 2
          if (!twoFingerPan) {
            twoFingerPan = { x: midX, y: midY }
            abandonFingerStroke.current()
          } else {
            node.scrollTop -= midY - twoFingerPan.y
            node.scrollLeft -= midX - twoFingerPan.x
            twoFingerPan.x = midX
            twoFingerPan.y = midY
          }
          scrollAllowedUntil.current = now + 2500
          lastAllowedScrollAt.current = now
          if (event.cancelable) event.preventDefault()
          return
        }
        if (Array.from(event.touches).some((t) => !isStylusTouch(t) && isPalmContact(t)) && event.cancelable) {
          event.preventDefault()
          tap.cancel()
        }
        return
      }

      const onControl = event.target instanceof Element && !!event.target.closest('button,input,textarea,select,a')
      const palm = Array.from(event.touches).some((t) => !isStylusTouch(t) && isPalmContact(t))
      const handAfterPen = event.touches.length === 1 && withinPenGrace(lastPenAt, now)
      if (inkPointer.current !== null || (!onControl && (palm || handAfterPen))) {
        event.preventDefault()
        event.stopPropagation()
        tap.cancel()
      } else if (event.type === 'touchmove') {
        scrollAllowedUntil.current = now + 2500
        lastAllowedScrollAt.current = now
      }
    }
    const touchEndListener = (event: TouchEvent) => rejectPalm(event)

    // Pencil hover preview (iPad Pro with Apple Pencil hover): a dot showing where and how wide the
    // ink will land. Updated directly on the DOM node so 120 Hz hover never re-renders React.
    let hoverHideTimer: ReturnType<typeof setTimeout> | null = null
    let hostRect: DOMRect | null = null
    const forgetHostRect = () => {
      hostRect = null
    }
    window.addEventListener('resize', forgetHostRect)
    const hideHover = () => {
      if (hoverDot.current) hoverDot.current.style.opacity = '0'
    }
    const penPointer = (event: PointerEvent) => {
      if (event.pointerType !== 'pen') return
      lastPenAt = performance.now()
      const dot = hoverDot.current
      if (!dot) return
      const tool = editor.getCurrentToolId()
      if (event.type !== 'pointermove' || event.buttons !== 0 || !INK_TOOLS.includes(tool)) {
        hideHover()
        return
      }
      const color = INK_HEX[editor.getStyleForNextShape(DefaultColorStyle)] ?? INK_HEX.black
      const size = hoverDotDiameter(tool, editor.getStyleForNextShape(DefaultSizeStyle), editor.getZoomLevel())
      dot.dataset.tool = tool
      dot.style.setProperty('--hover-ink', color)
      dot.style.width = dot.style.height = `${size}px`
      // .notebook-editor is transformed (it is the containing block), so position relative to it.
      // Its rect only changes on resize, so measure once instead of at 120 Hz.
      hostRect ??= (dot.parentElement ?? node).getBoundingClientRect()
      const host = hostRect
      dot.style.transform = `translate(${event.clientX - host.left - size / 2}px, ${event.clientY - host.top - size / 2}px)`
      dot.style.opacity = '1'
      if (hoverHideTimer) clearTimeout(hoverHideTimer)
      hoverHideTimer = setTimeout(hideHover, 900)
    }
    node.addEventListener('pointermove', penPointer, { passive: true })
    node.addEventListener('pointerdown', penPointer, { passive: true })
    node.addEventListener('pointerup', penPointer, { passive: true })
    node.addEventListener('pointerleave', penPointer, { passive: true })

    const ownerDocument = node.ownerDocument
    ownerDocument.addEventListener('touchstart', rejectPalm, { capture: true, passive: false })
    ownerDocument.addEventListener('touchmove', rejectPalm, { capture: true, passive: false })
    ownerDocument.addEventListener('touchend', touchEndListener, { capture: true, passive: true })
    ownerDocument.addEventListener('touchcancel', touchEndListener, { capture: true, passive: true })
    return () => {
      if (hudTimer) clearTimeout(hudTimer)
      if (hoverHideTimer) clearTimeout(hoverHideTimer)
      window.removeEventListener('resize', forgetHostRect)
      node.removeEventListener('pointermove', penPointer)
      node.removeEventListener('pointerdown', penPointer)
      node.removeEventListener('pointerup', penPointer)
      node.removeEventListener('pointerleave', penPointer)
      ownerDocument.removeEventListener('touchend', touchEndListener, true)
      ownerDocument.removeEventListener('touchcancel', touchEndListener, true)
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

  // tldraw's pen mode ignores fingers entirely; finger drawing needs it off.
  useEffect(() => {
    if (editor && fingerDraw && editor.getInstanceState().isPenMode) editor.updateInstanceState({ isPenMode: false })
  }, [editor, fingerDraw])

  // Explain the gesture model whenever the mode is switched (not on first load).
  const fingerDrawShown = useRef(fingerDraw)
  useEffect(() => {
    if (fingerDrawShown.current === fingerDraw) return
    fingerDrawShown.current = fingerDraw
    setGestureHud({
      label: fingerDraw ? 'Finger drawing · two fingers scroll' : 'Pencil only · fingers scroll',
      key: performance.now(),
      ms: 1600,
    })
    const timer = setTimeout(() => setGestureHud(null), 1600)
    return () => clearTimeout(timer)
  }, [fingerDraw])

  const isControl = (target: EventTarget) =>
    target instanceof Element && !!target.closest('button,input,textarea,select,a,.context-explore')
  const touchCanEdit = (target: EventTarget) =>
    target instanceof Element &&
    (!!target.closest('.chalk-explore-lasso-target') ||
      !!target.closest('.notebook-attachment') ||
      (editor?.getCurrentToolId() === 'select' && !!target.closest('.chalk-widget-header')))

  const pointerDown = (event: ReactPointerEvent) => {
    if (!editor || isControl(event.target)) return
    if (event.pointerType === 'pen' && scroll.current) {
      // The Pencil landed: no page movement may continue under it (a leftover flick's momentum
      // would otherwise carry the page and end the stroke mid-word).
      scrollAllowedUntil.current = 0
      lastAllowedScrollAt.current = Number.NEGATIVE_INFINITY
      const node = scroll.current
      acceptedScroll.current = node.scrollTop
      node.style.overflowY = 'hidden'
      requestAnimationFrame(() => {
        node.style.overflowY = ''
      })
    }
    if (event.pointerType === 'touch') {
      activeTouches.current.add(event.pointerId)
      if (fingerDraw) {
        // Palm (broad contact) or an extra finger: never ink. An extra finger starts a scroll/pinch.
        const palm = (event.width || 0) >= 48 || (event.height || 0) >= 48
        if (palm || activeTouches.current.size > 1) {
          event.stopPropagation()
          blockedPointers.current.add(event.pointerId)
          if (activeTouches.current.size > 1) abandonFingerStroke.current()
          return
        }
      }
    }
    // Stylus barrel/eraser button (Surface, Wacom, Samsung, Logitech Crayon-class pens report it;
    // Apple Pencil's double-tap/squeeze is not exposed to the web): erase while it is held.
    if (
      event.pointerType === 'pen' &&
      (event.button === 5 || (event.buttons & 32) !== 0) &&
      ['draw', 'highlight'].includes(editor.getCurrentToolId())
    ) {
      barrelEraser.current = { pointerId: event.pointerId, previous: editor.getCurrentToolId() }
      editor.setCurrentTool('eraser')
    }
    if (event.pointerType === 'touch' && !fingerDraw && !touchCanEdit(event.target)) {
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
          event.clientX - rect.left + scroll.current.scrollLeft >= curLayout.left &&
          event.clientX - rect.left + scroll.current.scrollLeft <= curLayout.left + 960 * curLayout.zoom &&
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
    activeTouches.current.delete(event.pointerId)
    blockedPointers.current.delete(event.pointerId)
    const barrel = barrelEraser.current
    if (editor && barrel && barrel.pointerId === event.pointerId) {
      barrelEraser.current = null
      // Restore after tldraw finishes the erase gesture for this pointer.
      requestAnimationFrame(() => editor.setCurrentTool(barrel.previous))
    }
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
      <div className="notebook-scroll-content" style={{ height: layout.totalHeight, width: layout.contentWidth }}>
        <div
          className="notebook-editor"
          style={{ height: size.h, width: size.w }}
          onPointerDownCapture={pointerDown}
          onPointerMoveCapture={pointerMove}
          onPointerUpCapture={pointerUp}
          onPointerCancelCapture={pointerUp}
          data-finger-draw={fingerDraw ? 'true' : undefined}
          onTouchStartCapture={(event) => {
            if (!fingerDraw && !isControl(event.target) && !touchCanEdit(event.target)) event.stopPropagation()
          }}
          onTouchMoveCapture={(event) => {
            if (!fingerDraw && !isControl(event.target) && !touchCanEdit(event.target)) event.stopPropagation()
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
          <div ref={hoverDot} className="pencil-hover-dot" aria-hidden="true" />
          {gestureHud && (
            <div
              key={gestureHud.key}
              className="pencil-gesture-hud"
              role="status"
              style={{ animationDuration: `${gestureHud.ms ?? 750}ms` }}
            >
              {gestureHud.label}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
