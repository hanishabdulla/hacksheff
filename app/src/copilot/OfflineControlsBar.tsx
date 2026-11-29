import { useEffect, useState } from 'react'
import {
  ChevronLeft,
  ChevronRight,
  Cog,
  Compass,
  Expand,
  Layers,
  Minimize2,
  Pause,
  Play,
  RotateCcw,
  Scissors,
  Square,
  WifiOff,
} from 'lucide-react'
import { isNetworkBlocked, useOffGrid } from '../notebook/offGrid'
import { OFFLINE_QUICK_CHIPS, type OfflineQuickChipId } from './offlineFallback'
import './copilot-ui.css'

export type OfflineTourStatus = 'idle' | 'playing' | 'paused' | 'interrupted' | 'completed'

export interface OfflineControlsBarProps {
  offGrid?: boolean
  darkSurface?: boolean
  tourActive?: boolean
  tourStatus?: OfflineTourStatus
  tourStepIndex?: number
  tourTotalSteps?: number
  tourStepTitle?: string
  onStartTour?: () => void
  onTourBack?: () => void
  onTourNext?: () => void
  onTourPauseResume?: () => void
  onTourStop?: () => void
  onRunChip: (chipId: string) => void
}

function renderChipIcon(chipId: OfflineQuickChipId) {
  switch (chipId) {
    case 'tour':
      return <Compass size={13} aria-hidden="true" />
    case 'explode':
      return <Expand size={13} aria-hidden="true" />
    case 'assemble':
      return <Minimize2 size={13} aria-hidden="true" />
    case 'section':
      return <Scissors size={13} aria-hidden="true" />
    case 'crankshaft':
    case 'camshaft':
      return <Cog size={13} aria-hidden="true" />
    case 'pistons':
      return <Layers size={13} aria-hidden="true" />
    case 'reset':
      return <RotateCcw size={13} aria-hidden="true" />
  }
}

export function OfflineControlsBar({
  offGrid: offGridProp,
  darkSurface = false,
  tourActive = false,
  tourStatus = 'idle',
  tourStepIndex = 0,
  tourTotalSteps = 0,
  tourStepTitle,
  onStartTour,
  onTourBack,
  onTourNext,
  onTourPauseResume,
  onTourStop,
  onRunChip,
}: OfflineControlsBarProps) {
  const [offGridFromStore] = useOffGrid()
  const [, setConnectivityTick] = useState(0)

  useEffect(() => {
    if (typeof window === 'undefined') return
    const handleConnectivityChange = () => {
      setConnectivityTick((tick) => tick + 1)
    }
    window.addEventListener('online', handleConnectivityChange)
    window.addEventListener('offline', handleConnectivityChange)
    return () => {
      window.removeEventListener('online', handleConnectivityChange)
      window.removeEventListener('offline', handleConnectivityChange)
    }
  }, [])

  const effectiveOffGrid = offGridProp ?? (offGridFromStore || isNetworkBlocked())
  const darkClass = darkSurface ? 'is-dark' : ''

  const totalSteps = Math.max(0, tourTotalSteps)
  const rawStepIndex = Math.max(0, tourStepIndex)
  const displayStep = totalSteps > 0 ? Math.min(totalSteps, rawStepIndex + 1) : rawStepIndex + 1
  const isPlaying = tourStatus === 'playing'
  const canGoBack = Boolean(onTourBack) && rawStepIndex > 0
  const canGoNext = Boolean(onTourNext) && (totalSteps === 0 || rawStepIndex < totalSteps - 1)
  const trimmedStepTitle = tourStepTitle?.trim() ?? ''

  const handleStartTour = () => {
    if (onStartTour) {
      onStartTour()
    } else {
      onRunChip('tour')
    }
  }

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'flex-start',
        gap: 8,
        maxWidth: '100%',
        pointerEvents: 'none',
      }}
    >
      {effectiveOffGrid ? (
        <div
          className={`cp-offline-bar ${darkClass}`.trim()}
          role="status"
          aria-live="polite"
        >
          <WifiOff size={13} aria-hidden="true" />
          <span>Off the grid</span>
        </div>
      ) : (
        !tourActive && (
          <div
            className={`cp-tour-bar ${darkClass}`.trim()}
            role="region"
            aria-label="Guided tour controls"
          >
            <button
              type="button"
              className="cp-chip cp-chip-primary"
              onClick={handleStartTour}
            >
              <Compass size={12} aria-hidden="true" />
              <span>Break it down</span>
            </button>
          </div>
        )
      )}

      {tourActive && (
        <div
          className={`cp-tour-bar ${darkClass}`.trim()}
          role="region"
          aria-label="Guided tour controls"
        >
          <span
            style={{
              fontVariantNumeric: 'tabular-nums',
              padding: '0 4px',
              whiteSpace: 'nowrap',
            }}
          >
            {totalSteps > 0 ? `Step ${displayStep} / ${totalSteps}` : `Step ${displayStep}`}
          </span>

          {trimmedStepTitle && (
            <span
              style={{
                maxWidth: 200,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
                opacity: 0.78,
                paddingRight: 2,
              }}
              title={trimmedStepTitle}
            >
              {trimmedStepTitle}
            </span>
          )}

          <button
            type="button"
            className="cp-chip"
            onClick={onTourBack}
            disabled={!canGoBack}
            aria-label="Previous tour step"
          >
            <ChevronLeft size={12} aria-hidden="true" />
            <span>Back</span>
          </button>

          <button
            type="button"
            className={isPlaying ? 'cp-chip' : 'cp-chip cp-chip-primary'}
            onClick={onTourPauseResume}
            disabled={!onTourPauseResume}
            aria-label={isPlaying ? 'Pause guided tour' : 'Carry on guided tour'}
          >
            {isPlaying ? (
              <>
                <Pause size={12} aria-hidden="true" />
                <span>Pause</span>
              </>
            ) : (
              <>
                <Play size={12} aria-hidden="true" />
                <span>Carry on</span>
              </>
            )}
          </button>

          <button
            type="button"
            className="cp-chip"
            onClick={onTourNext}
            disabled={!canGoNext}
            aria-label="Next tour step"
          >
            <span>Next</span>
            <ChevronRight size={12} aria-hidden="true" />
          </button>

          <button
            type="button"
            className="cp-chip"
            onClick={onTourStop}
            disabled={!onTourStop}
            aria-label="Stop guided tour"
          >
            <Square size={11} aria-hidden="true" />
            <span>Stop</span>
          </button>
        </div>
      )}

      {effectiveOffGrid && (
        <div
          className={`cp-offline-bar ${darkClass}`.trim()}
          role="toolbar"
          aria-label="Offline CAD quick actions"
          style={{
            flexWrap: 'wrap',
            borderRadius: 14,
            padding: '8px 10px',
            gap: 6,
          }}
        >
          {OFFLINE_QUICK_CHIPS.map((chip) => (
            <button
              key={chip.id}
              type="button"
              className={chip.primary ? 'cp-chip cp-chip-primary' : 'cp-chip'}
              title={chip.description}
              style={{ minHeight: 36, padding: '0 13px' }}
              onClick={() => {
                if (chip.id === 'tour') {
                  handleStartTour()
                } else {
                  onRunChip(chip.id)
                }
              }}
            >
              {renderChipIcon(chip.id)}
              <span>{chip.label}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
