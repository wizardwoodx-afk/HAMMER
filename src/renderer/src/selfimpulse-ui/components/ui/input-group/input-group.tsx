import { Children, cloneElement, forwardRef } from 'react'
import { cn } from '../../../lib/cn'
import type { InputProps } from '../input'

/**
 * SelfImpulse — InputGroup.
 *
 * The composite text field: the catalog Input as the core, wrapped
 * in a shell that owns the border, the focus ring and the addon
 * hairlines. Addons are of two kinds — inset icons (furniture, no
 * divider) and fixed chrome (text prefixes like `https://`, unit
 * suffixes like `.si`, action buttons like Copy/Browse) which sit
 * behind hairlines so the field reads as one bar, never a stack of
 * boxes. The shell carries `focus-within`, so wherever the user
 * clicks — addon, input or action — the ring stays on the whole
 * control (SELFIMPULSE bug 21 — rings on the input only — designed out).
 */

type InputGroupSize = 'sm' | 'md' | 'lg'

const GROUP_SIZE: Record<InputGroupSize, string> = {
  sm: 'h-[30px] text-[12px]',
  md: 'h-9 text-[13px]',
  lg: 'h-[42px] text-[14px]'
}

const TEXT_ADDON = 'font-mono text-[11px] tabular-nums text-ink-muted'

export interface InputGroupProps {
  /** Fixed prefix addon (`https://`), behind a right hairline. */
  leadingText?: string
  /** Fixed suffix addon (`.si`, a unit), behind a left hairline. */
  trailingText?: string
  /** Inset leading glyph — furniture, no divider. */
  leadingIcon?: React.ReactNode
  /** Inset trailing glyph — furniture, no divider. */
  trailingIcon?: React.ReactNode
  /** Trailing action slot (Copy/Browse) behind a left hairline. */
  action?: React.ReactNode
  /** Height scale, matching Input sizes. Default: 'md'. */
  size?: InputGroupSize
  className?: string
  /** The `<Input />` core; it is rendered frameless inside the shell. */
  children: React.ReactElement<InputProps>
}

export const InputGroup = forwardRef<HTMLDivElement, InputGroupProps>(function InputGroup(
  {
    leadingText,
    trailingText,
    leadingIcon,
    trailingIcon,
    action,
    size = 'md',
    className,
    children
  },
  ref
) {
  const core = cloneElement(Children.only(children), {
    frameless: true,
    className: 'h-full min-w-0 flex-1'
  })

  return (
    <div
      ref={ref}
      role="group"
      data-testid="input-group"
      className={cn(
        'inline-flex w-full min-w-0 items-stretch rounded-md border border-line bg-surface',
        'transition-colors duration-150 ease-state hover:border-line-strong',
        'focus-within:outline-none focus-within:ring-2 focus-within:ring-accent/60',
        GROUP_SIZE[size],
        className
      )}
    >
      {leadingText !== undefined ? (
        <span
          data-testid="input-group-leading-text"
          className={cn(
            'flex select-none items-center border-r border-line pl-2.5 pr-2',
            TEXT_ADDON
          )}
        >
          {leadingText}
        </span>
      ) : null}
      {leadingIcon !== undefined && leadingIcon !== null ? (
        <span
          aria-hidden="true"
          className="pointer-events-none flex items-center pl-2.5 text-ink-faint"
        >
          {leadingIcon}
        </span>
      ) : null}
      {core}
      {trailingIcon !== undefined && trailingIcon !== null ? (
        <span
          aria-hidden="true"
          className="pointer-events-none flex items-center pr-2.5 text-ink-faint"
        >
          {trailingIcon}
        </span>
      ) : null}
      {trailingText !== undefined ? (
        <span
          data-testid="input-group-trailing-text"
          className={cn(
            'flex select-none items-center border-l border-line pl-2 pr-2.5',
            TEXT_ADDON
          )}
        >
          {trailingText}
        </span>
      ) : null}
      {action !== undefined && action !== null ? (
        <span
          data-testid="input-group-action"
          className="flex items-stretch border-l border-line"
        >
          {action}
        </span>
      ) : null}
    </div>
  )
})
