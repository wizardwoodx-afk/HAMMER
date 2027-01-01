/**
 * feat-spaced-review (P14 + P15, distributed practice) - deterministic algorithm.
 *
 * Computes the next review time for each item from its last recall outcome:
 * recalled items get an expanding interval, missed items get the short interval
 * and their successful-review count resets.
 *
 * The interval constants below are PRODUCT DEFAULTS chosen for a usable
 * scheduler - they are NOT research coefficients. The papers support spacing
 * practice over massing it and note that the right gap depends on how long the
 * material must be retained; they do not license these exact numbers. Callers
 * may override the cap, and every response echoes the constants it used.
 *
 * Deterministic: the only clock is the injected `context.now` (or an explicit
 * `asOf`); no randomness, no I/O. It grants no permissions.
 */
import { z } from 'zod'
import type { CapabilityContext, CapabilityOutcome, ExecutableCapability } from '../capability'

export const DAY_MS = 86_400_000

/**
 * Heuristic product defaults, not findings:
 * - start at a 1-day gap after the first successful review,
 * - double the gap per prior success (expanding retrieval),
 * - drop back to 1 day after a miss,
 * - never schedule further than 180 days out.
 * These are ordinary spaced-repetition defaults; the evidence does not
 * establish them as optimal.
 */
export const SPACED_REVIEW_DEFAULTS = {
  baseIntervalDays: 1,
  expansionFactor: 2,
  missedIntervalDays: 1,
  maxIntervalDays: 180,
} as const

const ReviewItemSchema = z.object({
  id: z.string().min(1),
  outcome: z.enum(['recalled', 'missed']),
  /** Prior successful reviews; ignored (and reset) when the outcome is a miss. */
  reviews: z.number().int().min(0).optional(),
  /** Epoch ms of the last review; the schedule never starts in the past. */
  lastReviewedAt: z.number().int().min(0).optional(),
})

const SpacedReviewInputSchema = z.object({
  items: z.array(ReviewItemSchema),
  asOf: z.number().int().min(0).optional(),
  maxIntervalDays: z.number().positive().optional(),
})
export type SpacedReviewInput = z.input<typeof SpacedReviewInputSchema>

export interface ReviewScheduleEntry {
  id: string
  outcome: 'recalled' | 'missed'
  priorReviews: number
  reviewsAfter: number
  intervalDays: number
  dueAtMs: number
  dueAtIso: string
  reason: string
}

function runSpacedReview(context: CapabilityContext, input: unknown): CapabilityOutcome {
  const parsed = SpacedReviewInputSchema.safeParse(input)
  if (!parsed.success) {
    const errors = parsed.error.issues.map((issue) => `${issue.path.join('.') || 'input'}: ${issue.message}`)
    return {
      ok: false,
      outputs: { errors },
      rationale: 'The scheduler needs a list of items, each with an id and a recall outcome of recalled or missed.',
      verification: [{ check: 'input-parses', ok: false, detail: errors.join('; ') }],
    }
  }

  const { items, asOf: explicitAsOf, maxIntervalDays } = parsed.data
  const errors: string[] = []
  if (items.length === 0) errors.push('items: at least one item is required')
  const ids = new Set<string>()
  for (const item of items) {
    if (ids.has(item.id)) errors.push(`${item.id}: duplicate item id`)
    ids.add(item.id)
  }
  const asOf = explicitAsOf ?? context.now
  if (!Number.isFinite(asOf)) errors.push('asOf/context.now: a finite epoch timestamp is required')
  const cap = maxIntervalDays ?? SPACED_REVIEW_DEFAULTS.maxIntervalDays
  if (!Number.isFinite(cap) || cap <= 0) errors.push('maxIntervalDays: must be a positive number')

  if (errors.length > 0) {
    return {
      ok: false,
      outputs: { errors },
      rationale: `The schedule was rejected: ${errors.join('; ')}`,
      verification: [{ check: 'items-are-unique', ok: ids.size === items.length, detail: 'item ids must be unique' }],
    }
  }

  const schedule: ReviewScheduleEntry[] = items.map((item) => {
    const priorReviews = item.outcome === 'recalled' ? (item.reviews ?? 0) : 0
    const reviewsAfter = item.outcome === 'recalled' ? priorReviews + 1 : 0
    const rawInterval =
      item.outcome === 'missed' ? SPACED_REVIEW_DEFAULTS.missedIntervalDays : SPACED_REVIEW_DEFAULTS.baseIntervalDays * SPACED_REVIEW_DEFAULTS.expansionFactor ** priorReviews
    const intervalDays = Math.min(cap, rawInterval)
    const anchor = Math.max(asOf, item.lastReviewedAt ?? asOf)
    const dueAtMs = anchor + intervalDays * DAY_MS
    return {
      id: item.id,
      outcome: item.outcome,
      priorReviews,
      reviewsAfter,
      intervalDays,
      dueAtMs,
      dueAtIso: new Date(dueAtMs).toISOString(),
      reason:
        item.outcome === 'missed'
          ? 'missed: reset to the short interval'
          : `recalled: interval expanded from ${priorReviews} prior successful review(s)`,
    }
  })

  return {
    ok: true,
    outputs: {
      asOf,
      asOfIso: new Date(asOf).toISOString(),
      schedule,
      defaults: SPACED_REVIEW_DEFAULTS,
      maxIntervalDays: cap,
      defaultsAreProductDefaults: true,
      formula: 'recalled: min(cap, base * factor ^ priorSuccessfulReviews); missed: short interval with the successful-review count reset to 0',
    },
    rationale: `Scheduled ${schedule.length} item(s) from ${new Date(asOf).toISOString()}; the interval constants are product defaults, not research coefficients.`,
    verification: [
      {
        check: 'items-scheduled',
        ok: schedule.length === items.length,
        detail: 'every item produced exactly one schedule entry',
      },
      {
        check: 'intervals-within-bounds',
        ok: schedule.every((entry) => entry.intervalDays > 0 && entry.intervalDays <= cap),
        detail: `every interval is positive and at most the ${cap}-day cap`,
      },
      {
        check: 'missed-items-reset',
        ok: schedule.filter((entry) => entry.outcome === 'missed').every((entry) => entry.reviewsAfter === 0),
        detail: 'a missed item restarts from zero successful reviews',
      },
    ],
  }
}

export const spacedReviewCapability: ExecutableCapability = {
  id: 'feat-spaced-review',
  researchId: 'ev-p15-distributed-practice',
  capability: 'Compute a spaced review schedule from recall outcomes',
  implementationType: 'deterministic-algorithm',
  modes: ['personal'],
  executionConditions: ['spaced review', 'spaced repetition', 'review schedule'],
  requiredInputs: ['items with a recall outcome', 'current time'],
  expectedOutputs: ['per-item interval', 'per-item next review time'],
  validationTests: [
    'recalled items receive expanding intervals',
    'missed items reset to the short interval',
    'the interval cap is applied',
    'invalid items and duplicate ids are rejected',
    'the same input always produces the same schedule',
  ],
  limitations: [
    'The interval constants are product defaults, not research coefficients; the papers support spacing, not these exact numbers.',
    'The schedule is a planning aid, not a measurement of memory.',
  ],
  run: runSpacedReview,
}
