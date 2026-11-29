import { useEffect, useRef, type ReactNode } from 'react'
import { X } from 'lucide-react'
import './content-library.css'

export function ContentLibrary({ children, onClose }: { children: ReactNode; onClose: () => void }) {
  const panel = useRef<HTMLElement>(null)
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null
    panel.current?.querySelector<HTMLButtonElement>('button')?.focus()
    return () => previous?.focus()
  }, [])
  return <div className="content-library-backdrop" onPointerDown={e => { if (e.target === e.currentTarget) onClose() }}>
    <section ref={panel} className="library-popover content-library" role="dialog" aria-modal="true" aria-label="Add content to notebook" onKeyDown={e => {
      if (e.key === 'Escape') { e.stopPropagation(); onClose() }
      if (e.key === 'Tab') {
        const all = [...panel.current!.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), a[href]')]
        const first = all[0], last = all.at(-1)
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last?.focus() }
        if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus() }
      }
    }}>
      <header className="content-library-heading"><div><small>YOUR NOTEBOOK, YOUR WORKSPACE</small><h2>Add content</h2><p>Bring a model onto this page, or add prepared lesson pages.</p></div><button onClick={onClose} aria-label="Close content library"><X size={20}/></button></header>
      {children}
    </section>
  </div>
}
