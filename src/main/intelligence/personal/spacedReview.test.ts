import { describe, expect, it } from 'vitest'
import type { CapabilityContext } from '../capability'
import { DAY_MS, SPACED_REVIEW_DEFAULTS, spacedReviewCapability } from './spacedReview'
import type { ReviewScheduleEntry } from './spacedReview'

const context: CapabilityContext = { mode: 'personal', requestText: 'build me a spaced review schedule', now: 1_700_000_000_000 }

const run = async (input: unknown) => spacedReviewCapability.run(context, input)

const scheduleOf = (outcome: Awaited<ReturnType<typeof run>>) => outcome.outputs.schedule as ReviewScheduleEntry[]

describe('feat-spaced-review', () => {
  it('expands intervals for recalled items and keeps missed items on the short interval', async () => {
    const outcome = await run({
      items: [
        { id: 'first', outcome: 'recalled', reviews: 0 },
        { id: 'third', outcome: 'recalled', reviews: 2 },
        { id: 'missed', outcome: 'missed', reviews: 5 },
      ],
    })

    expect(outcome.ok).toBe(true)
    expect(scheduleOf(outcome).map((entry) => [entry.id, entry.intervalDays, entry.reviewsAfter])).toEqual([
      ['first', 1, 1],
      ['third', 4, 3],
      ['missed', 1, 0],
    ])
    expect(scheduleOf(outcome).map((entry) => entry.dueAtMs)).toEqual([
      context.now + 1 * DAY_MS,
      context.now + 4 * DAY_MS,
      context.now + 1 * DAY_MS,
    ])
    expect(scheduleOf(outcome)[2].reason).toContain('reset')
    expect(outcome.outputs.defaultsAreProductDefaults).toBe(true)
    expect(outcome.outputs.defaults).toEqual(SPACED_REVIEW_DEFAULTS)
  })

  it('applies the interval cap and the override', async () => {
    const capped = await run({ items: [{ id: 'a', outcome: 'recalled', reviews: 100 }] })
    expect(scheduleOf(capped)[0].intervalDays).toBe(SPACED_REVIEW_DEFAULTS.maxIntervalDays)

    const overridden = await run({ items: [{ id: 'a', outcome: 'recalled', reviews: 100 }], maxIntervalDays: 7 })
    expect(scheduleOf(overridden)[0].intervalDays).toBe(7)
  })

  it('anchors on the later of now and the last review, so a due date is never in the past', async () => {
    const outcome = await run({ items: [{ id: 'a', outcome: 'recalled', reviews: 1, lastReviewedAt: context.now - 30 * DAY_MS }] })
    expect(scheduleOf(outcome)[0].dueAtMs).toBe(context.now + 2 * DAY_MS)

    const futureReview = await run({ items: [{ id: 'a', outcome: 'recalled', reviews: 1, lastReviewedAt: context.now + 5 * DAY_MS }] })
    expect(scheduleOf(futureReview)[0].dueAtMs).toBe(context.now + 5 * DAY_MS + 2 * DAY_MS)
  })

  it('rejects empty, duplicate or malformed items', async () => {
    const empty = await run({ items: [] })
    expect(empty.ok).toBe(false)
    expect((empty.outputs.errors as string[]).join(' ')).toContain('at least one item')

    const duplicate = await run({ items: [{ id: 'a', outcome: 'recalled' }, { id: 'a', outcome: 'missed' }] })
    expect(duplicate.ok).toBe(false)
    expect((duplicate.outputs.errors as string[]).join(' ')).toContain('duplicate item id')

    const negativeReviews = await run({ items: [{ id: 'a', outcome: 'recalled', reviews: -1 }] })
    expect(negativeReviews.ok).toBe(false)

    const badOutcome = await run({ items: [{ id: 'a', outcome: 'maybe' }] })
    expect(badOutcome.ok).toBe(false)

    const badCap = await run({ items: [{ id: 'a', outcome: 'recalled' }], maxIntervalDays: 0 })
    expect(badCap.ok).toBe(false)
  })

  it('reflects the finding: recalled items are spaced further apart than missed ones, and never closer together as successes accumulate', async () => {
    const outcome = await run({
      items: [
        { id: 'r0', outcome: 'recalled', reviews: 0 },
        { id: 'r1', outcome: 'recalled', reviews: 1 },
        { id: 'r3', outcome: 'recalled', reviews: 3 },
        { id: 'm', outcome: 'missed', reviews: 3 },
      ],
    })
    const byId = new Map(scheduleOf(outcome).map((entry) => [entry.id, entry.intervalDays]))
    expect(byId.get('r0')).toBe(1)
    expect(byId.get('r1')!).toBeGreaterThan(byId.get('r0')!)
    expect(byId.get('r3')!).toBeGreaterThan(byId.get('r1')!)
    expect(byId.get('m')!).toBeLessThan(byId.get('r3')!)
  })

  it('is deterministic', async () => {
    const input = { items: [{ id: 'a', outcome: 'recalled', reviews: 2 }] }
    expect(await run(input)).toEqual(await run(input))
  })
})
