import { Check, Hand, LockKeyhole, Touchpad, X } from 'lucide-react'
import './copilot-ui.css'

export interface OnboardingSteps { grabTurn: boolean; openMenu: boolean; pullApart: boolean }
export interface JudgeOnboardingProps {
  visible: boolean; handsActive: boolean; cameraUnavailable?: boolean; steps: OnboardingSteps
  onEnableHands?: () => void; onDismiss: () => void
}
export function JudgeOnboarding({ visible, handsActive, cameraUnavailable, steps, onEnableHands, onDismiss }: JudgeOnboardingProps) {
  if (!visible) return null
  const items = [
    { label: 'Pinch to grab and turn', hint: 'Pinch + move · release to stop', done: steps.grabTurn },
    { label: 'Choose a mode', hint: 'Use View, Explode, Section or Inspect on the left', done: steps.openMenu },
    { label: 'Pinch both hands & pull apart', hint: 'In Explode mode, or two pinches to zoom in View', done: steps.pullApart },
  ]
  return <aside className="cp-onboarding engine-welcome" role="region" aria-label="Gesture quick start">
    <div className="engine-welcome-eyebrow"><span className="markr-section-label">HAND CONTROL · OPTIONAL</span><button className="engine-icon-button" aria-label="Dismiss guide" onClick={onDismiss}><X size={16}/></button></div>
    <h1>{handsActive ? 'You’re in control.' : 'Raise your hand.'}</h1>
    <p>Explore the engine in mid-air. Three moves to learn, with mouse and touch always available.</p>
    <ol>{items.map(item => <li key={item.label} data-done={item.done}><span className="engine-step-dot">{item.done && <Check size={14}/>}</span><div><strong>{item.label}</strong><small>{item.hint}</small></div></li>)}</ol>
    {cameraUnavailable ? <p role="status">Camera unavailable. You can use the mode buttons and sliders.</p> : !handsActive && <button className="markr-pill markr-ink engine-enable" onClick={onEnableHands}><Hand size={18}/>Enable hands</button>}
    <p className="engine-camera-note"><LockKeyhole size={15}/><span>Camera permission comes first. Hand tracking stays on this device; the preview stays hidden.</span></p>
    <div className="engine-touch"><strong><Touchpad size={16}/>No camera? Keep exploring.</strong><div><span>drag<br/>orbit</span><span>scroll<br/>zoom</span><span>buttons<br/>modes</span></div></div>
    <button className="engine-skip" onClick={onDismiss}>Use mouse or touch</button>
  </aside>
}
