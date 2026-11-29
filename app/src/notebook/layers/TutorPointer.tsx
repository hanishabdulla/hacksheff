import { useEffect, useRef } from 'react'
import type { Editor, TLPageId } from 'tldraw'
export interface TutorPoint { x: number; y: number }
/** A transient explanation pointer. It never becomes a notebook shape or captures student gestures. */
export function TutorPointer({ editor, pageId, target, visible, speaking, color }: { editor: Editor; pageId: TLPageId; target: { current: TutorPoint | null }; visible: boolean; speaking: boolean; color: string }) {
  const node = useRef<HTMLDivElement>(null)
  const current = useRef<{ x: number; y: number; at: number } | null>(null)
  const state = useRef({ target, visible, speaking, color })
  state.current = { target, visible, speaking, color }
  useEffect(() => {
    let frame = 0
    const stopAfter = performance.now() + 1400
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
    const tick = (now: number) => {
      const host = node.current, point = state.current.target.current
      if (host && point && editor.getCurrentPageId() === pageId) {
        const screen = editor.pageToScreen(point)
        const bounds = editor.getContainer().getBoundingClientRect()
        const x = Math.max(bounds.left + 12, Math.min(bounds.right - 22, screen.x))
        const y = Math.max(bounds.top + 12, Math.min(bounds.bottom - 38, screen.y))
        const previous = current.current
        const amount = reduced.matches || !previous ? 1 : 1 - Math.exp(-Math.min(48, now - previous.at) / 105)
        const next = { x: previous ? previous.x + (x - previous.x) * amount : x, y: previous ? previous.y + (y - previous.y) * amount : y, at: now }
        current.current = next
        host.style.transform = `translate3d(${(next.x - 3).toFixed(2)}px,${(next.y - 2).toFixed(2)}px,0)`
      }
      if (state.current.speaking || now < stopAfter) frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [editor, pageId, visible, speaking])
  return <div ref={node} className={`chalk-tutor-pointer ${speaking && visible ? 'is-explaining' : ''}`} style={{ '--pointer-glow': color } as React.CSSProperties} aria-hidden="true">
    <span className="chalk-pointer-aura" />
    <svg width="28" height="34" viewBox="0 0 28 34"><path d="M3 2L3 25L9 19L14 30L19 27.5L13.5 17H24Z" fill="white" stroke="#39434d" strokeWidth="1.5" strokeLinejoin="round" /></svg>
  </div>
}
