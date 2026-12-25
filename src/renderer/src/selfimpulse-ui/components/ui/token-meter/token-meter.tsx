import { forwardRef } from 'react'
import { cn } from '../../../lib/cn'

/**
 * SelfImpulse — TokenMeter.
 *
 * The context-window budget instrument. `TokenMeter` is a segmented
 * bar — one tick per chunk of tokens — so a model eating its window
 * reads as discrete quanta, not an abstract smear: the ticks fill in
 * the accent until the run crosses 70% of the budget (ticks turn
 * warning), and 90% (danger). The whole figure is `role="meter"` with
 * `aria-valuenow` carrying the raw token count, and the tabular mono
 * readout ("12.4k / 200k") plus the ≈ cost estimate sit on the header
 * line where an operator glances first. `TokenBreakdown` is the same
 * telemetry split by role — system / prompt / completion / tools — as
 * mono stacked rows with count and share, the ledger under the meter.
 *
 * The SELFIMPULSE bug designed out: a percentage bar that silently overflows
 * its budget. `used` is clamped to [0, total] on every render, the
 * segment count is derived from the total (never from the usage), and
 * an over-budget run reads as a full danger bar, not a rail escaping
 * its track.
 */

/** Segment fill semantics: quiet accent, warning at 70%, danger at 90%. */
export type TokenThreshold = 'ok' | 'warning' | 'danger'

/** One rendered tick of the meter. */
export interface TokenSegment {
  /** Zero-based position in the row. */
  readonly index: number
  /** Token count at the segment's low edge (`index * chunk`). */
  readonly start: number
  /** Whether usage has reached into this segment (`start < used`). */
  readonly filled: boolean
  /** Which semantic zone the segment sits in. */
  readonly threshold: TokenThreshold
}

/** Base granularity: one segment per 1k tokens. */
const BASE_CHUNK = 1000
/** Ticks rendered before the chunk coarsens to the next 1k multiple. */
const MAX_SEGMENTS = 60
/** Budget fraction where the meter enters the warning zone. */
const WARNING_FRACTION = 0.7
/** Budget fraction where the meter enters the danger zone. */
const DANGER_FRACTION = 0.9

/** Token counts in telemetry figures: `840`, `12.4k`, `200k`. */
export function formatTokenCount(value: number): string {
  const safe = Math.max(0, Math.round(value))
  if (safe < 1000) return String(safe)
  const k = safe / 1000
  if (k >= 100) return `${Math.round(k)}k`
  const one = Math.round(k * 10) / 10
  return Number.isInteger(one) ? `${one}k` : `${one.toFixed(1)}k`
}

/**
 * Cost of a token run: `tokens / 1e6 * pricePerMillion`, in the
 * currency of the price. Non-finite or negative inputs read as zero —
 * a cost estimate must never be NaN on a dashboard.
 */
export function tokenCost(tokens: number, pricePerMillion: number): number {
  if (!Number.isFinite(tokens) || !Number.isFinite(pricePerMillion)) return 0
  if (tokens <= 0 || pricePerMillion <= 0) return 0
  return (tokens / 1_000_000) * pricePerMillion
}

/**
 * The meter's ticks. Chunks are `chunkSize` tokens each (default 1k);
 * the last chunk may be partial when `total` is not a whole multiple.
 * Usage is clamped into [0, total]; a segment counts as filled the
 * moment usage reaches into it. The threshold zone is the segment's
 * position on the bar: the tick that starts at ≥70% of the budget
 * warns, ≥90% is danger — so the bar's leading edge changes color as
 * it enters the expensive zones instead of flashing wholesale.
 */
export function tokenSegments(used: number, total: number, chunkSize = BASE_CHUNK): TokenSegment[] {
  const safeChunk = Math.max(1, chunkSize)
  const safeTotal = Math.max(0, total)
  if (safeTotal === 0) return []
  const count = Math.ceil(safeTotal / safeChunk)
  const safeUsed = Math.min(Math.max(used, 0), safeTotal)
  const segments: TokenSegment[] = []
  for (let index = 0; index < count; index += 1) {
    const start = index * safeChunk
    const fraction = index / count
    segments.push({
      index,
      start,
      filled: start < safeUsed,
      threshold: fraction >= DANGER_FRACTION ? 'danger' : fraction >= WARNING_FRACTION ? 'warning' : 'ok'
    })
  }
  return segments
}

/** Cost figure: two decimals above a dollar, three below, `<$0.01` for dust. */
function formatCost(cost: number): string {
  if (cost >= 1) return `$${cost.toFixed(2)}`
  if (cost >= 0.01) return `$${cost.toFixed(3)}`
  return '<$0.01'
}

const SEGMENT_FILL: Record<TokenThreshold, string> = {
  ok: 'bg-accent',
  warning: 'bg-status-warning',
  danger: 'bg-status-danger'
}

export interface TokenMeterProps {
  /** Tokens consumed so far. Clamped to [0, total]. Default 0. */
  used?: number
  /** The budget — the meter's ceiling, and 100% of the thresholds. */
  total: number
  /** Price per million tokens for the ≈ cost estimate; omit to hide it. */
  pricePerMillion?: number
  /** Accessible name of the meter. Default 'context'. */
  label?: string
  /**
   * Tokens per segment. Default: 1k, coarsened to the next 1k multiple
   * whenever the budget would exceed 60 ticks (a 200k window renders
   * 50 chunks of 4k — a ruler, not a smear).
   */
  chunkSize?: number
  /** Layout-only class pass-through. */
  className?: string
}

/**
 * `<TokenMeter>` — the segmented budget bar with its tabular readout
 * and optional cost estimate. `role="meter"` exposes the raw clamped
 * count through `aria-valuenow` and the compact figure through
 * `aria-valuetext`; the tick row itself is `aria-hidden` (the readout
 * is the accessible truth, the ticks are the glanceable one).
 */
export const TokenMeter = forwardRef<HTMLDivElement, TokenMeterProps>(function TokenMeter(
  { used = 0, total, pricePerMillion, label = 'context', chunkSize, className },
  ref
) {
  const safeTotal = Math.max(0, total)
  const clampedUsed = Math.min(Math.max(used, 0), safeTotal)
  const resolvedChunk =
    chunkSize ?? Math.max(BASE_CHUNK, Math.ceil(safeTotal / MAX_SEGMENTS / BASE_CHUNK) * BASE_CHUNK)
  const segments = tokenSegments(clampedUsed, safeTotal, resolvedChunk)
  const fraction = safeTotal === 0 ? 0 : clampedUsed / safeTotal
  const state: TokenThreshold =
    fraction >= DANGER_FRACTION ? 'danger' : fraction >= WARNING_FRACTION ? 'warning' : 'ok'
  const cost = pricePerMillion !== undefined ? tokenCost(clampedUsed, pricePerMillion) : undefined

  return (
    <div
      ref={ref}
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={safeTotal}
      aria-valuenow={clampedUsed}
      aria-valuetext={`${formatTokenCount(clampedUsed)} of ${formatTokenCount(safeTotal)} tokens`}
      data-testid="token-meter"
      data-state={state}
      className={cn('flex w-full min-w-0 flex-col gap-1.5', className)}
    >
      <div className="flex min-w-0 items-baseline justify-between gap-3">
        <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-ink-faint">{label}</span>
        <span className="flex min-w-0 items-baseline gap-2">
          <span
            data-testid="token-meter-value"
            className="font-mono text-[11px] tabular-nums text-ink-secondary"
          >
            {formatTokenCount(clampedUsed)} / {formatTokenCount(safeTotal)}
          </span>
          {cost !== undefined ? (
            <span
              data-testid="token-meter-cost"
              className="shrink-0 font-mono text-[10px] tabular-nums text-ink-faint"
            >
              ≈ {formatCost(cost)}
            </span>
          ) : null}
        </span>
      </div>
      <div
        aria-hidden="true"
        data-testid="token-meter-segments"
        className="flex h-1.5 w-full items-stretch gap-px"
      >
        {segments.map((segment) => (
          <span
            key={segment.index}
            data-testid="token-meter-segment"
            data-filled={segment.filled ? 'true' : 'false'}
            data-threshold={segment.threshold}
            className={cn(
              'h-full min-w-[1px] flex-1 rounded-[1px] transition-colors duration-150 ease-state',
              segment.filled ? SEGMENT_FILL[segment.threshold] : 'bg-surface-sunken'
            )}
          />
        ))}
      </div>
    </div>
  )
})

/* ----------------------------------------------------------- breakdown ---- */

/** The ledger roles, in canonical order. */
const BREAKDOWN_ROLES = ['system', 'prompt', 'completion', 'tools'] as const

export interface TokenBreakdownProps {
  /** Tokens burned by the system role; omit to leave the row out. */
  system?: number
  /** Tokens burned by the user prompt; omit to leave the row out. */
  prompt?: number
  /** Tokens generated by the model; omit to leave the row out. */
  completion?: number
  /** Tokens consumed by tool calls and their payloads; omit to leave the row out. */
  tools?: number
  /** Layout-only class pass-through. */
  className?: string
}

/**
 * `<TokenBreakdown>` — mono stacked ledger rows for the meter's
 * siblings: one row per provided role, each with its exact count, its
 * share of the run, and a hairline share bar. Color carries no meaning
 * here by design — share is length, not hue; the semantic thresholds
 * belong to the meter above, not the ledger below.
 */
export const TokenBreakdown = forwardRef<HTMLDivElement, TokenBreakdownProps>(
  function TokenBreakdown({ className, ...counts }, ref) {
    const rows = BREAKDOWN_ROLES.filter((role) => counts[role] !== undefined).map((role) => ({
      role,
      count: Math.max(0, counts[role] ?? 0)
    }))
    const total = rows.reduce((sum, row) => sum + row.count, 0)

    return (
      <div
        ref={ref}
        data-testid="token-breakdown"
        className={cn('flex w-full min-w-0 flex-col gap-1.5', className)}
      >
        {rows.map((row) => {
          const share = total === 0 ? 0 : (row.count / total) * 100
          return (
            <div
              key={row.role}
              data-testid="token-breakdown-row"
              data-role={row.role}
              className="flex min-w-0 items-center gap-3"
            >
              <span className="w-[72px] shrink-0 truncate font-mono text-[10px] uppercase tracking-[0.14em] text-ink-faint">
                {row.role}
              </span>
              <div
                data-testid="token-breakdown-share"
                className="h-1 min-w-0 flex-1 overflow-hidden rounded-pill bg-surface-sunken"
              >
                <div className="h-full rounded-pill bg-accent" style={{ width: `${share}%` }} />
              </div>
              <span className="w-14 shrink-0 text-right font-mono text-[11px] tabular-nums text-ink-secondary">
                {row.count.toLocaleString('en-US')}
              </span>
              <span className="w-9 shrink-0 text-right font-mono text-[10px] tabular-nums text-ink-faint">
                {Math.round(share)}%
              </span>
            </div>
          )
        })}
        <div
          data-testid="token-breakdown-total"
          className="mt-1 flex items-baseline justify-between gap-3 border-t border-line pt-1.5"
        >
          <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-ink-faint">total</span>
          <span className="font-mono text-[11px] tabular-nums text-ink-secondary">
            {formatTokenCount(total)}
          </span>
        </div>
      </div>
    )
  }
)
