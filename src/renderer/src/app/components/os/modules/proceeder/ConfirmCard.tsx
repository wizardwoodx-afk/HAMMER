import { useEffect, useId, useRef } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent } from 'react'
import type { ConfirmRequest } from '@shared/proceeder/core'
import { AlertIcon } from './icons'

export type ConfirmCardRequest = ConfirmRequest & {
  id: string
  /** Risk class from main, when the round-trip provides one. */
  risk?: 'high' | 'critical'
}

export interface ConfirmCardProps {
  request: ConfirmCardRequest
  /** Seconds remaining before the default (deny) applies. */
  secondsLeft: number
  onAnswer: (id: string, approved: boolean) => void | Promise<void>
  disabled?: boolean
}

export function ConfirmCard({ request, secondsLeft, onAnswer, disabled = false }: ConfirmCardProps) {
  const cancelRef = useRef<HTMLButtonElement | null>(null)
  const rawId = useId()
  const titleId = `pw-confirm-title-${rawId.replace(/[^a-zA-Z0-9_-]/g, '')}`
  const summaryId = `pw-confirm-summary-${rawId.replace(/[^a-zA-Z0-9_-]/g, '')}`

  // Safe default: focus lands on Cancel so Enter/Space cannot approve by accident.
  useEffect(() => {
    cancelRef.current?.focus()
  }, [request.id])

  const total = request.countdownSeconds
  const percent = total > 0 ? Math.max(0, Math.min(100, (secondsLeft / total) * 100)) : 100
  const expired = total > 0 && secondsLeft <= 0

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'Escape') {
      event.preventDefault()
      void onAnswer(request.id, false)
    }
  }

  return (
    <div
      className="pw-confirm-card"
      role="alertdialog"
      aria-modal="false"
      aria-labelledby={titleId}
      aria-describedby={summaryId}
      tabIndex={-1}
      onKeyDown={handleKeyDown}
    >
      <h3 className="pw-confirm-card__title" id={titleId}>
        <AlertIcon size={15} />
        Confirm before proceeding
      </h3>
      <p className="pw-confirm-card__summary" id={summaryId}>
        <span className="pw-confirm-card__kind">
          {request.kind}
          {request.risk ? ` · ${request.risk} risk` : ''}
        </span>
        {request.summary}
      </p>
      <div className="pw-confirm-card__bar" aria-hidden="true">
        <div className="pw-confirm-card__bar-fill" style={{ transform: `scaleX(${percent / 100})` }} />
      </div>
      <p className="pw-confirm-card__countdown" role="status" aria-live="polite">
        {total > 0
          ? expired
            ? 'Countdown finished — this action is denied unless it is asked again'
            : `${Math.ceil(secondsLeft)}s remaining — if nobody answers, the answer is no`
          : 'Waiting for your answer. Cancelling denies this action'}
      </p>
      <div className="pw-confirm-card__actions">
        <button
          ref={cancelRef}
          type="button"
          className="pw-button"
          disabled={disabled}
          autoFocus
          onClick={() => void onAnswer(request.id, false)}
        >
          Cancel
        </button>
        <button
          type="button"
          className="pw-button pw-button--primary"
          disabled={disabled || expired}
          onClick={() => void onAnswer(request.id, true)}
        >
          Proceed now
        </button>
      </div>
    </div>
  )
}
