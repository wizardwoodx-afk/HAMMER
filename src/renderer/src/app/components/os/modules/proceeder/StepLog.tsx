import type { ProceedStepRecord } from '@shared/proceeder/core'

/** Step shape accepted by StepLog; superset of the recorded outcome values. */
export interface StepLogEntry {
  index: number
  label: string
  outcome: ProceedStepRecord['outcome'] | 'started'
  detail?: string
  /** Receipt time in ms since epoch; rendered as a tape timestamp. */
  at?: number
  /** Preformatted timestamp, used when `at` is not supplied. */
  time?: string
  /** Journal hash fragment, shown verbatim (truncated) when supplied. */
  hash?: string
  /** Raw planner line for the step, shown as the tape fragment when no hash is supplied. */
  raw?: string
}

export interface StepLogProps {
  steps: readonly StepLogEntry[]
  title?: string
  /**
   * When supplied, each row renders as a real `<button>` that reports its step
   * index on click. Omit it to keep rows as plain text (backward compatible).
   */
  onSelectStep?: (index: number) => void
  /** Index of the currently selected step, shown with the accent tick. */
  selectedIndex?: number | null
  /** Alias for `selectedIndex`. */
  selectedStep?: number | null
  /** Alias for `selectedIndex`. */
  selectedStepIndex?: number | null
}

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

function formatTime(step: StepLogEntry): string {
  if (step.time) return step.time
  if (typeof step.at === 'number' && Number.isFinite(step.at)) {
    const date = new Date(step.at)
    return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
  }
  return '--:--:--'
}

function formatFragment(step: StepLogEntry): string {
  if (step.hash) return step.hash.length > 10 ? step.hash.slice(0, 10) : step.hash
  if (step.raw) return step.raw.length > 28 ? `${step.raw.slice(0, 28)}…` : step.raw
  return ''
}

/**
 * The step journal as flight-recorder tape: mono timestamps, a state tick per
 * row, and the hash fragment or raw line at the right edge. Rows are separated
 * by hairlines on an inset surface — no cards inside cards.
 */
export function StepLog(
  { steps, title = 'Steps', onSelectStep, selectedIndex, selectedStep, selectedStepIndex }: StepLogProps
) {
  const effectiveSelected = selectedIndex ?? selectedStepIndex ?? selectedStep ?? null
  return (
    <section className="pw-step-log" aria-label="Proceeder steps">
      <h3 className="pw-step-log__title">
        {title}
        {steps.length > 0 && <span className="pw-step-log__count">{steps.length === 1 ? '1 step' : `${steps.length} steps`}</span>}
      </h3>
      {steps.length === 0 ? (
        <p className="pw-step-log__empty">No steps recorded yet. Run a task and each step is written here</p>
      ) : (
        <ol className="pw-step-log__list">
          {steps.map((step) => {
            const fragment = formatFragment(step)
            const selected = effectiveSelected !== null && step.index === effectiveSelected
            const content = (
              <>
                <span className="pw-step-log__time">{formatTime(step)}</span>
                <span
                  className={`pw-step-log__tick pw-step-log__tick--${step.outcome}${
                    selected ? ' pw-step-log__tick--selected' : ''
                  }`}
                  aria-hidden="true"
                />
                <span className="pw-step-log__index">{pad(step.index + 1)}</span>
                <span className="pw-step-log__label">
                  {step.label}
                  {step.detail ? <span className="pw-step-log__detail">{step.detail}</span> : null}
                </span>
                {fragment ? <span className="pw-step-log__fragment">{fragment}</span> : null}
                <span className={`pw-step-log__outcome pw-step-log__outcome--${step.outcome}`}>{step.outcome}</span>
              </>
            )
            return (
              <li
                key={step.index}
                className={`pw-step-log__item${onSelectStep ? ' pw-step-log__item--button' : ''}${
                  selected ? ' pw-step-log__item--selected' : ''
                }`}
              >
                {onSelectStep ? (
                  <button
                    type="button"
                    className={`pw-step-log__row-button${selected ? ' pw-step-log__row-button--selected' : ''}`}
                    aria-label={`Select step ${step.index + 1}, ${step.label}, ${step.outcome}`}
                    aria-current={selected || undefined}
                    onClick={() => onSelectStep(step.index)}
                  >
                    {content}
                  </button>
                ) : (
                  content
                )}
              </li>
            )
          })}
        </ol>
      )}
    </section>
  )
}
