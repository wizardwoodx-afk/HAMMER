import { useState } from 'react'

export interface OnboardingWizardProps {
  /** Called on finish. `hasKey` is true only when a provider planner reference was entered. */
  onDone: (hasKey: boolean) => void
  onSkip: () => void
  initialPlannerRef?: string
  /**
   * Optional callback to apply the entered planner reference. Called once on
   * finish, only when the provider option was chosen with a non-empty ref.
   * The wizard itself makes no bridge calls.
   */
  onApplyPlannerRef?: (ref: string) => void
}

type PlannerChoice = 'demo' | 'provider'

const DEMO_REF = 'demo:scripted'

/** The Control-Space keycap motif (mirrors PwKeycaps in ProceederPanel). */
function OnboardKeycaps() {
  return (
    <span className="pw-keycaps" role="img" aria-label="Control Space" title="Hold Control and Space to talk">
      <kbd className="pw-keycap" aria-hidden="true">
        &#8963;
      </kbd>
      <span className="pw-keycap-plus" aria-hidden="true">
        +
      </span>
      <kbd className="pw-keycap pw-keycap--space" aria-hidden="true">
        Space
      </kbd>
    </span>
  )
}

/**
 * Three-step first-run wizard: what Proceeder does, which model to use, and
 * a first dry run. Pure UI — no bridge calls except the optional
 * `onApplyPlannerRef` callback on finish. The provider step collects a planner
 * reference only; the key itself is never entered here.
 */
export function OnboardingWizard({ onDone, onSkip, initialPlannerRef, onApplyPlannerRef }: OnboardingWizardProps) {
  const initialRef = initialPlannerRef?.trim() ?? ''
  const [step, setStep] = useState(0)
  const [choice, setChoice] = useState<PlannerChoice>(
    initialRef && initialRef !== DEMO_REF ? 'provider' : 'demo'
  )
  const [plannerRef, setPlannerRef] = useState(initialRef && initialRef !== DEMO_REF ? initialRef : '')

  const refValue = plannerRef.trim()
  const canContinue = step !== 1 || choice === 'demo' || refValue.length > 0

  const finish = (): void => {
    const hasKey = choice === 'provider' && refValue.length > 0
    if (hasKey) onApplyPlannerRef?.(refValue)
    onDone(hasKey)
  }

  return (
    <section className="pw-onboard" aria-label="Getting started">
      <div className="pw-onboard__header">
        <h3 className="pw-onboard__title">Getting started</h3>
        <button type="button" className="pw-button pw-button--small" onClick={onSkip}>
          Skip
        </button>
      </div>
      <p className="pw-onboard__step" aria-live="polite">
        Step {step + 1} of 3
      </p>

      {step === 0 ? (
        <div className="pw-onboard__body">
          <h4 className="pw-onboard__heading">What Proceeder does</h4>
          <p className="pw-onboard__text">
            Proceeder turns a plain-language task into planned steps, runs them inside the mode you choose, and
            writes every step to a journal you can replay.
          </p>
          <p className="pw-onboard__hint">
            <OnboardKeycaps />
            <span>hold to talk, then describe the task</span>
          </p>
        </div>
      ) : null}

      {step === 1 ? (
        <div className="pw-onboard__body">
          <h4 className="pw-onboard__heading">Choose a model</h4>
          <div className="pw-onboard__options" role="group" aria-label="Model">
            <button
              type="button"
              className="pw-onboard__option"
              aria-pressed={choice === 'demo'}
              onClick={() => setChoice('demo')}
            >
              <span className="pw-onboard__option-tick" aria-hidden="true" />
              <span className="pw-onboard__option-text">
                <span className="pw-onboard__option-title">Demo (offline, recommended first)</span>
                <span className="pw-onboard__option-detail">
                  Scripted planner that runs locally with no account and no key.
                </span>
              </span>
            </button>
            <button
              type="button"
              className="pw-onboard__option"
              aria-pressed={choice === 'provider'}
              onClick={() => setChoice('provider')}
            >
              <span className="pw-onboard__option-tick" aria-hidden="true" />
              <span className="pw-onboard__option-text">
                <span className="pw-onboard__option-title">My provider key</span>
                <span className="pw-onboard__option-detail">
                  Uses your own provider account through a planner reference.
                </span>
              </span>
            </button>
          </div>

          {choice === 'provider' ? (
            <label className="pw-onboard__label" htmlFor="pw-onboard-planner">
              Planner reference
              <input
                id="pw-onboard-planner"
                className="pw-input pw-onboard__input"
                type="text"
                value={plannerRef}
                onChange={(event) => setPlannerRef(event.target.value)}
                placeholder="openai:gpt-4o-mini"
                autoComplete="off"
                spellCheck={false}
              />
              <span className="pw-onboard__hint">
                Reference only, for example openai:gpt-4o-mini. The key itself is set through an environment variable
                in the main process and is never entered here.
              </span>
            </label>
          ) : (
            <p className="pw-onboard__hint">Demo is enough for a first dry run. You can change the model later in settings.</p>
          )}
        </div>
      ) : null}

      {step === 2 ? (
        <div className="pw-onboard__body">
          <h4 className="pw-onboard__heading">Your first task</h4>
          <p className="pw-onboard__text">
            Dry-run logs the steps it would take and never moves the pointer or types. Start there, read the step
            journal, and switch modes only when the plan looks right.
          </p>
        </div>
      ) : null}

      <div className="pw-onboard__actions">
        {step > 0 ? (
          <button type="button" className="pw-button" onClick={() => setStep((current) => Math.max(0, current - 1))}>
            Back
          </button>
        ) : (
          <span aria-hidden="true" />
        )}
        {step < 2 ? (
          <button
            type="button"
            className="pw-button"
            disabled={!canContinue}
            onClick={() => setStep((current) => Math.min(2, current + 1))}
          >
            Continue
          </button>
        ) : (
          <button type="button" className="pw-button pw-button--primary" onClick={finish}>
            Start a practice run
          </button>
        )}
      </div>
    </section>
  )
}
