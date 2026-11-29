import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, Bookmark, Box, Camera, Check, CircleHelp, Ellipsis, Expand, Hand, Layers, Orbit, RotateCcw, Scissors, Upload, Volume2, X } from 'lucide-react'
import type { Appearance } from './appearance'
import type { InteractionMode, RenderMode } from './types'

interface Props {
  title: string;
  partCount: number;
  verifiedCount?: number;
  offline: boolean;
  tracking: "off" | "loading" | "live" | "error";
  hands: number;
  appearance: Appearance;
  setAppearance: (value: Appearance) => void;
  renderMode: RenderMode;
  setRenderMode: (value: RenderMode) => void;
  interactionMode: InteractionMode;
  setInteractionMode: (value: InteractionMode) => void;
  shareView: boolean;
  onShareView: () => void;
  sfx: boolean;
  onSfx: () => void;
  partsOpen: boolean;
  onParts: () => void;
  onHands: () => void;
  onReset: () => void;
  onClose: () => void;
  onImport: () => void;
  onSave?: () => void;
  saved: boolean;
  onExplode: () => void;
  onRebuild: () => void;
  rebuildActive: boolean;
  onConvert: () => void;
  modelId: string;
  onModel: (id: string) => void;
  onHelp: () => void;
}

const STYLES: [RenderMode, string][] = [['graphite', 'Graphite'], ['paper', 'Paper'], ['machined', 'Machined'], ['blueprint', 'Blueprint'], ['xray', 'X-Ray']]
const MODES = [
  { id: 'VIEW', label: 'View', Icon: Orbit },
  { id: 'INSPECT', label: 'Parts', Icon: Layers },
  { id: 'EXPLODE', label: 'Explode', Icon: Expand },
  { id: 'SECTION', label: 'Section', Icon: Scissors },
] as const

/** Engine workspace: every visible control calls the same actions as the palm menu. */
export function WorkspaceChrome(p: Props) {
  const [menu, setMenu] = useState<'more' | 'style' | null>(null)
  const panel = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!menu) return
    const outside = (e: PointerEvent) => {
      if (!panel.current?.contains(e.target as Node) && !(e.target as Element).closest('[data-workspace-menu]')) setMenu(null)
    }
    const escape = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); setMenu(null) } }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', escape, true)
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', escape, true) }
  }, [menu])
  const run = (action: () => void) => { action(); setMenu(null) }
  return <>
    <header className="markr-header">
      <div className="markr-heading">
        <button className="markr-pill markr-back" onClick={p.onClose} aria-label="Close viewer"><ArrowLeft size={17}/><span>Back to notebook</span></button>
        <div className="markr-model-heading"><small>ENGINE LAB / SAVED IN YOUR NOTEBOOK</small><strong>{p.title}</strong><span>{p.partCount} parts</span></div>
      </div>
      <div className="markr-header-actions">
        <span className="markr-pill markr-connectivity" role="status"><i data-online={!p.offline}/>{p.offline ? 'Off the grid' : 'Online'}</span>
        <button className="markr-pill" onClick={p.onHands} disabled={p.tracking === 'loading'} aria-pressed={p.tracking === 'live'}><Hand size={17}/><span>{p.tracking === 'live' ? `Hands · ${p.hands} tracked` : p.tracking === 'loading' ? 'Starting…' : 'Enable hands'}</span></button>
        <button className="markr-pill markr-ink" onClick={p.onReset}><RotateCcw size={17}/><span>Reset</span></button>
      </div>
    </header>
    <nav className="markr-rail" aria-label="CAD tools">
      <div className="markr-brand" aria-label="markr"><span/><span/><span/><i/></div>
      {MODES.map(({id, label, Icon}) => <button key={id} data-pearce-mode={id.toLowerCase()} data-lesson-control={id === 'INSPECT' ? 'cad-parts' : undefined} aria-pressed={p.interactionMode === id} onClick={() => id === 'INSPECT' ? p.onParts() : p.setInteractionMode(id)} title={`${label} mode`}><Icon size={21}/><span>{label}</span></button>)}
      <button data-workspace-menu aria-label="Display style" aria-expanded={menu === 'style'} onClick={() => setMenu(menu === 'style' ? null : 'style')}><Box size={21}/><span>{STYLES.find(([id]) => id === p.renderMode)?.[1]}</span></button>
      <button data-workspace-menu aria-expanded={menu === 'more'} onClick={() => setMenu(menu === 'more' ? null : 'more')}><Ellipsis size={21}/><span>More</span></button>
    </nav>
    {menu && <div ref={panel} className="markr-tools-popover" role="region" aria-label={menu === 'style' ? 'Display style' : 'More tools'}>
      <div className="engine-popover-heading"><span className="markr-section-label">{menu === 'style' ? 'DISPLAY STYLE' : 'ENGINE WORKSPACE'}</span><button className="engine-icon-button" aria-label="Close tools" onClick={() => setMenu(null)}><X size={16}/></button></div>
      {menu === 'style' ? STYLES.map(([id,label]) => <button className="markr-menu-row" key={id} aria-pressed={p.renderMode === id} onClick={() => run(() => p.setRenderMode(id))}><span>{label}</span>{p.renderMode === id && <Check size={17}/>}</button>) : <>
        <button className="markr-menu-row" aria-pressed={p.rebuildActive} onClick={() => run(p.onRebuild)}><span><RotateCcw size={17}/>{p.rebuildActive ? 'End rebuild' : 'Rebuild the engine'}</span></button>
        {p.onSave && <button className="markr-menu-row" onClick={() => run(p.onSave!)}><span><Bookmark size={17}/>{p.saved ? 'View saved' : 'Save view to notebook'}</span></button>}
        <button className="markr-menu-row" onClick={() => run(p.onImport)}><span><Upload size={17}/>Import CAD file</span></button>
        <button className="markr-menu-row" onClick={() => run(p.onHelp)}><span><CircleHelp size={17}/>Gesture guide</span></button>
        <label className="markr-field">Appearance<select aria-label="Appearance" value={p.appearance} onChange={e => p.setAppearance(e.target.value as Appearance)}><option value="system">System</option><option value="light">Light</option><option value="dark">Dark</option></select></label>
        <button className="markr-menu-row" role="switch" aria-checked={p.shareView} onClick={p.onShareView}><span><Camera size={17}/>Share view with AI</span><i className="markr-switch" data-on={p.shareView}/></button>
        <p className="markr-privacy">{p.shareView ? 'Low-resolution images of this model may be shared during live voice.' : 'AI receives part data and scene state. Camera tracking stays on this device.'}</p>
        <button className="markr-menu-row" role="switch" aria-checked={p.sfx} onClick={p.onSfx}><span><Volume2 size={17}/>Interaction sounds</span><i className="markr-switch" data-on={p.sfx}/></button>
      </>}
    </div>}
  </>
}
