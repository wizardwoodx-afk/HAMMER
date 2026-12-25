import { forwardRef } from 'react'
import { cn } from '../../../lib/cn'

/**
 * SelfImpulse — EmptyState.
 *
 * The still-life of the console: zero runs, zero results, zero tool
 * calls. A dashed hairline frame on surface says "intentionally
 * empty, awaiting input" without shouting — no illustration fill, no
 * gradient panel. Glyph, title and description stack centered; an
 * optional action (the thing that fills the emptiness) closes the
 * composition at the bottom.
 */

export interface EmptyStateProps {
  /** Leading glyph — an icon from the house library. */
  glyph?: React.ReactNode
  /** One-line headline for the empty region. */
  title: string
  /** Supporting copy one step quieter than the title. */
  description?: string
  /** The escape hatch from emptiness — usually a button. */
  action?: React.ReactNode
  className?: string
}

export const EmptyState = forwardRef<HTMLDivElement, EmptyStateProps>(function EmptyState(
  { glyph, title, description, action, className },
  ref
) {
  return (
    <div
      ref={ref}
      data-testid="empty-state"
      className={cn(
        'flex w-full flex-col items-center justify-center gap-4 rounded-lg border border-dashed border-line bg-surface p-10 text-center',
        className
      )}
    >
      {glyph !== undefined ? (
        <div aria-hidden="true" data-testid="empty-state-glyph" className="text-ink-faint">
          {glyph}
        </div>
      ) : null}
      <div className="max-w-[46ch]">
        <p className="text-[13px] font-medium text-ink">{title}</p>
        {description !== undefined ? (
          <p className="mt-1 text-[12.5px] leading-[1.6] text-ink-secondary">{description}</p>
        ) : null}
      </div>
      {action !== undefined ? (
        <div data-testid="empty-state-action" className="mt-1">
          {action}
        </div>
      ) : null}
    </div>
  )
})
