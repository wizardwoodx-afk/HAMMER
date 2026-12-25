import { forwardRef, useState } from 'react'
import { cn } from '../../../lib/cn'
import { useControllableState } from '../../../hooks/use-controllable-state'
import { XIcon } from '../../icons'

/**
 * SelfImpulse — TagInput.
 *
 * The chip row with an inline input: Enter or comma commits the draft
 * (trimmed), Backspace on an empty input removes the trailing chip, and
 * Escape clears only the draft — the row is never damaged by a cancel.
 * The commit gate is ordered so nothing silently mutates: empty drafts
 * are dropped, duplicates are refused unless `allowDuplicates`, and the
 * `max` cap disables the input the moment it is reached (the SELFIMPULSE bug
 * where a capped input keeps accepting text and then eats it on commit
 * is designed out — the affordance itself disappears). Chips sit on
 * surface-raised with a hairline; the frame carries focus via
 * `focus-within` so the ring is one continuous shape.
 */

export interface TagInputProps {
  /** Controlled tag list — while defined, the parent owns the row. */
  value?: string[]
  /** Initial tags when uncontrolled. Default: []. */
  defaultValue?: string[]
  /** Reports the full tag list on every accepted change. */
  onChange?: (tags: string[]) => void
  /** Maximum tag count; the input disables at the cap. Default: unlimited. */
  max?: number
  /** Accept duplicate tags. Default: false. */
  allowDuplicates?: boolean
  /** Draft input placeholder. Default: 'Add tag'. */
  placeholder?: string
  /** Accessible name for the draft input. Default: 'Add tag'. */
  'aria-label'?: string
  className?: string
}

export const TagInput = forwardRef<HTMLDivElement, TagInputProps>(function TagInput(
  {
    value,
    defaultValue = [],
    onChange,
    max,
    allowDuplicates = false,
    placeholder = 'Add tag',
    'aria-label': ariaLabel = 'Add tag',
    className
  },
  ref
) {
  const [tags, setTags] = useControllableState<string[]>({
    value,
    defaultValue,
    onChange
  })
  const [draft, setDraft] = useState('')

  const atCap = max !== undefined && tags.length >= max

  /** Commit the draft: trim, drop empties, refuse duplicates, clamp at max. */
  const commit = (raw: string): void => {
    const candidate = raw.trim()
    if (candidate === '') return
    if (!allowDuplicates && tags.includes(candidate)) {
      setDraft('')
      return
    }
    if (max !== undefined && tags.length >= max) return
    setTags([...tags, candidate])
    setDraft('')
  }

  const removeAt = (index: number): void => {
    setTags(tags.filter((_, position) => position !== index))
  }

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'Enter' || event.key === ',') {
      event.preventDefault()
      commit(draft)
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      setDraft('')
      return
    }
    if (event.key === 'Backspace' && draft === '' && tags.length > 0) {
      event.preventDefault()
      setTags(tags.slice(0, -1))
    }
  }

  return (
    <div
      ref={ref}
      data-testid="tag-input"
      data-disabled={atCap || undefined}
      role="group"
      aria-label="Tags"
      className={cn(
        'flex min-h-9 w-full min-w-0 flex-wrap items-center gap-1.5 rounded-md border bg-surface',
        'px-1.5 py-1.5 transition-colors duration-150 ease-state',
        atCap ? 'border-line opacity-60' : 'border-line hover:border-line-strong',
        'focus-within:outline-none focus-within:ring-2 focus-within:ring-accent/60',
        className
      )}
    >
      {tags.map((tag, index) => (
        <span
          key={`${tag}-${index}`}
          data-testid="tag-chip"
          className="inline-flex h-6 max-w-full items-center gap-1 rounded-sm border border-line bg-surface-raised pl-2 pr-1 text-[12px] text-ink"
        >
          <span className="min-w-0 truncate">{tag}</span>
          <button
            type="button"
            aria-label={`Remove ${tag}`}
            data-testid="tag-chip-remove"
            onClick={(): void => removeAt(index)}
            className={cn(
              'flex h-4 w-4 shrink-0 cursor-pointer items-center justify-center rounded-xs text-ink-faint',
              'transition-colors duration-150 ease-state hover:bg-surface-sunken hover:text-ink',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60'
            )}
          >
            <XIcon size={11} />
          </button>
        </span>
      ))}
      <input
        data-testid="tag-input-field"
        value={draft}
        disabled={atCap}
        aria-label={ariaLabel}
        placeholder={placeholder}
        onChange={(event): void => setDraft(event.target.value)}
        onKeyDown={handleKeyDown}
        className={cn(
          'h-6 min-w-[80px] flex-1 bg-transparent font-sans text-[12.5px] text-ink outline-none',
          'placeholder:text-ink-faint disabled:cursor-default'
        )}
      />
    </div>
  )
})
