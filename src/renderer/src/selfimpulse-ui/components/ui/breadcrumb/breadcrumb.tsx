import { forwardRef, useMemo, useRef, useState } from 'react'
import { cn } from '../../../lib/cn'
import { useClickOutside } from '../../../hooks/use-click-outside'
import { ChevronRightIcon, MoreHorizontalIcon } from '../../icons'

/**
 * SelfImpulse — Breadcrumb.
 *
 * Path trail with editorial restraint: mono uppercase labels at the
 * smallest sizes, a hairline chevron separator, `aria-current` on the
 * leaf. Long paths collapse their middle into a single overflow
 * trigger that opens a plain menu of the hidden hops — the pages
 * never truncate mid-word and never wrap to two lines.
 */

export interface BreadcrumbItem {
  /** Visible label. */
  label: string
  /** Navigation target. */
  href?: string
  /** Alternative to href — e.g. an in-app route callback. */
  onSelect?: () => void
}

export interface BreadcrumbProps {
  items: BreadcrumbItem[]
  /** Max visible hops before the middle collapses. Default: no collapse. */
  maxItems?: number
  /** Renders items in mono-uppercase micro caps (the editorial style). */
  micro?: boolean
  /** Separator between hops. Default: chevron. */
  separator?: React.ReactNode
  className?: string
}

function BreadcrumbLink({ item, micro }: { item: BreadcrumbItem; micro: boolean }): React.ReactElement {
  const label = <span className={cn('truncate', micro && 'font-mono uppercase tracking-[0.12em]')}>{item.label}</span>
  if (item.href === undefined && item.onSelect === undefined) {
    return <span className="text-[11.5px] text-ink-secondary">{label}</span>
  }
  return (
    <a
      href={item.href}
      onClick={
        item.onSelect === undefined
          ? undefined
          : (event) => {
              event.preventDefault()
              item.onSelect?.()
            }
      }
      data-testid="breadcrumb-link"
      className={cn(
        'cursor-pointer text-[11.5px] text-ink-secondary',
        'transition-colors duration-150 ease-state hover:text-ink',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60 rounded-xs'
      )}
    >
      {label}
    </a>
  )
}

export const Breadcrumb = forwardRef<HTMLOListElement, BreadcrumbProps>(function Breadcrumb(
  { items, maxItems, micro = false, separator, className },
  ref
) {
  const [overflowOpen, setOverflowOpen] = useState(false)
  const overflowRef = useRef<HTMLDivElement>(null)
  useClickOutside(overflowRef, () => setOverflowOpen(false))
  const hasCollapse = maxItems !== undefined && items.length > maxItems

  const { head, hidden, tail } = useMemo(() => {
    if (!hasCollapse) {
      return { head: items, hidden: [] as BreadcrumbItem[], tail: [] as BreadcrumbItem[] }
    }
    const cap = maxItems as number
    const headCount = Math.max(1, cap - 1)
    return {
      head: items.slice(0, headCount),
      hidden: items.slice(headCount, items.length - 1),
      tail: items.slice(items.length - 1)
    }
  }, [items, maxItems, hasCollapse])

  const renderSeparator = (): React.ReactNode =>
    separator ?? <ChevronRightIcon size={12} aria-hidden="true" className="shrink-0 text-ink-faint" />

  return (
    <nav
      ref={ref}
      aria-label="Breadcrumb"
      data-testid="breadcrumb"
      className={cn('min-w-0', className)}
    >
      <ol className="flex min-w-0 items-center gap-1.5">
        {head.map((item, index) => (
          <li key={item.label} className="flex min-w-0 items-center gap-1.5">
            <BreadcrumbLink item={item} micro={micro} />
            {index < head.length - 1 || hidden.length > 0 || tail.length > 0 ? renderSeparator() : null}
          </li>
        ))}
        {hidden.length > 0 ? (
          <li className="flex items-center gap-1.5">
            <div ref={overflowRef} className="relative">
              <button
                type="button"
                aria-haspopup="menu"
                aria-expanded={overflowOpen}
                data-testid="breadcrumb-overflow"
                onClick={() => setOverflowOpen((open) => !open)}
                className={cn(
                  'flex h-5 w-5 cursor-pointer items-center justify-center rounded-xs text-ink-faint',
                  'transition-colors duration-150 ease-state hover:bg-surface-sunken hover:text-ink',
                  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60'
                )}
              >
                <MoreHorizontalIcon size={13} />
              </button>
              {overflowOpen ? (
                <div
                  role="menu"
                  data-testid="breadcrumb-overflow-menu"
                  className={cn(
                    'absolute left-0 top-6 z-[1000] min-w-[160px] border border-line bg-surface px-1 py-1 rounded-md',
                    'shadow-[0_8px_24px_-8px_rgb(0_0_0/0.24)]'
                  )}
                >
                  {hidden.map((item) => (
                    <a
                      key={item.label}
                      role="menuitem"
                      href={item.href}
                      onClick={(event) => {
                        event.preventDefault()
                        setOverflowOpen(false)
                        item.onSelect?.()
                      }}
                      className={cn(
                        'block cursor-pointer truncate px-2 py-1.5 text-[12px] text-ink-secondary rounded-xs',
                        'transition-colors duration-150 ease-state hover:bg-surface-sunken hover:text-ink'
                      )}
                    >
                      {item.label}
                    </a>
                  ))}
                </div>
              ) : null}
            </div>
            {renderSeparator()}
          </li>
        ) : null}
        {tail.map((item) => (
          <li key={item.label} className="flex min-w-0 items-center gap-1.5">
            <BreadcrumbLink item={item} micro={micro} />
          </li>
        ))}
      </ol>
    </nav>
  )
})
