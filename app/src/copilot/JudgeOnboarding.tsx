import { Check, Circle, Hand, Touchpad, X } from 'lucide-react'
import './copilot-ui.css'

export interface OnboardingSteps {
  grabTurn: boolean
  openMenu: boolean
  pullApart: boolean
}

export interface JudgeOnboardingProps {
  visible: boolean
  handsActive: boolean
  cameraUnavailable?: boolean
  steps: OnboardingSteps
  onEnableHands?: () => void
  onDismiss: () => void
}

export function JudgeOnboarding({
  visible,
  handsActive,
  cameraUnavailable = false,
  steps,
  onEnableHands,
  onDismiss,
}: JudgeOnboardingProps) {
  if (!visible) return null

  const items = [
    { key: 'grabTurn', label: 'Rotate the view', hint: 'Drag with touch or mouse, or pinch and move a hand', done: steps.grabTurn },
    { key: 'openMenu', label: 'Choose a mode', hint: 'Use View, Explode, Section or Inspect below', done: steps.openMenu },
    { key: 'pullApart', label: 'Pull the assembly apart', hint: 'Use the Explode slider, or pinch with both hands', done: steps.pullApart },
  ] as const

  const completedCount = items.filter((item) => item.done).length
  const allDone = completedCount === items.length
  const nextStep = items.find(item => !item.done)?.key

  return (
    <aside className={`cp-onboarding ${allDone ? 'is-complete' : ''}`} role="region" aria-label="Gesture quick start">
      <div className="cp-onboarding-head">
        <div className="cp-onboarding-title">
          <Hand size={15} aria-hidden="true" />
          <strong>{allDone ? 'You’re ready to explore' : handsActive ? 'Gesture controls' : 'Explore your model'}</strong>
        </div>
        <div className="cp-onboarding-meta">
          <span className="cp-onboarding-progress">{completedCount}/3</span>
          <button
            type="button"
            className="cp-onboarding-dismiss"
            aria-label="Dismiss guide"
            onClick={onDismiss}
          >
            <X size={14} aria-hidden="true" />
          </button>
        </div>
      </div>

      {cameraUnavailable ? (
        <div className="cp-onboarding-fallback" role="status">
          <Touchpad size={13} aria-hidden="true" />
          <span>Touch fallback ready: 1-finger orbit · pinch zoom · 2-finger twist</span>
        </div>
      ) : !handsActive ? (
        <div className="cp-onboarding-actions">
          <p className="cp-onboarding-sub">Hold one hand in view for hands-free control.</p>
          {onEnableHands && (
            <button
              type="button"
              className="cp-chip cp-chip-primary"
              onClick={onEnableHands}
            >
              <Hand size={12} aria-hidden="true" />
              <span>Enable hands</span>
            </button>
          )}
        </div>
      ) : (
        <p className="cp-onboarding-sub">
          {allDone
            ? 'All gestures checked — ready to inspect.'
            : 'Hand tracking live · follow the steps below.'}
        </p>
      )}

      <ol className="cp-step-list">
        {items.map((step) => (
          <li
            key={step.key}
            className={step.done ? 'cp-step-item cp-step-done' : 'cp-step-item'}
            data-done={step.done ? 'true' : 'false'}
            data-active={step.key === nextStep ? 'true' : 'false'}
          >
            <span className="cp-step-check" aria-hidden="true">
              {step.done ? <Check size={12} strokeWidth={2.5} /> : <Circle size={12} />}
            </span>
            <span className="cp-step-copy">
              <span>{step.label}</span>
              {step.key === nextStep && <small>{step.hint}</small>}
            </span>
          </li>
        ))}
      </ol>
    </aside>
  )
}
