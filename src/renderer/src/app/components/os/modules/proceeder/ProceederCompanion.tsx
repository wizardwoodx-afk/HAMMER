import type { ProceedRunState } from '@shared/proceeder/core'
import { AlertIcon, CheckIcon } from './icons'

export interface CompanionPresentation {
  label: string
  /** Shape hint kept for existing consumers; styling lives in proceeder.css. */
  shape: 'hollow-circle' | 'filled-circle' | 'dashed-circle' | 'filled-square' | 'bars' | 'diamond'
  /** Colour token name kept for existing consumers. */
  color: 'slate' | 'red' | 'amber' | 'sky' | 'green'
}

const NEUTRAL: CompanionPresentation['color'] = 'slate'

export const COMPANION_PRESENTATIONS: Record<ProceedRunState, CompanionPresentation> = {
  idle: { label: 'Idle', shape: 'hollow-circle', color: NEUTRAL },
  listening: { label: 'Listening', shape: 'filled-square', color: 'amber' },
  thinking: { label: 'Thinking', shape: 'hollow-circle', color: NEUTRAL },
  working: { label: 'Working', shape: 'filled-square', color: 'amber' },
  paused: { label: 'Paused', shape: 'bars', color: NEUTRAL },
  done: { label: 'Done', shape: 'filled-circle', color: NEUTRAL },
  error: { label: 'Error', shape: 'diamond', color: NEUTRAL }
}

export interface ProceederCompanionProps {
  state: ProceedRunState
  /** Overrides the default label for `state`. */
  label?: string
  detail?: string
}

/**
 * Instrument readout for a run: one state tick, the state word, and a mono
 * detail figure. The tick is static — state changes are shown by the tick and
 * label changing, never by looping motion.
 */
export function ProceederCompanion({ state, label, detail }: ProceederCompanionProps) {
  const presentation = COMPANION_PRESENTATIONS[state]
  const live = state === 'listening' || state === 'working'
  return (
    <div
      className={`pw-companion pw-companion--${state}${live ? ' pw-companion--live' : ''}`}
      role="status"
      aria-live="polite"
      data-shape={presentation.shape}
      data-color={presentation.color}
    >
      <span className="pw-companion__readout">
        <span className="pw-companion__tick" aria-hidden="true" />
        <span className="pw-companion__label">{label ?? presentation.label}</span>
      </span>
      {state === 'done' ? (
        <span className="pw-companion__glyph" aria-hidden="true">
          <CheckIcon size={14} />
        </span>
      ) : state === 'error' ? (
        <span className="pw-companion__glyph" aria-hidden="true">
          <AlertIcon size={14} />
        </span>
      ) : null}
      {detail ? <span className="pw-companion__detail">{detail}</span> : null}
    </div>
  )
}
