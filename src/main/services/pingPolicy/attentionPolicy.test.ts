/**
 * Attention policy contract: quiet-hour derivation (evidence floors, adjacent
 * merging, midnight wrap, hard bounds), per-kind rate scaling with acceptance,
 * bounded exponential backoff, wrap-aware window membership and determinism.
 */
import { describe, expect, it } from 'vitest'
import {
  BACKOFF_MAX_LEVEL,
  POLICY_MAX_PER_DAY,
  POLICY_MAX_PER_HOUR,
  QUIET_MAX_HOURS_TOTAL,
  QUIET_MAX_WINDOW_HOURS,
  QUIET_EVIDENCE_TTL_MS,
  backoffMsForLevel,
  deriveAttentionPolicy,
  inQuietWindow,
  quietWindowAt,
  type QuietWindow
} from './attentionPolicy'
import { PING_KINDS, type PingHourStats, type PingKindStats, type PingPolicyState } from './types'

const T0 = Date.UTC(2026, 0, 5, 14, 0, 0)

function hourRow(overrides: Partial<PingHourStats> = {}): PingHourStats {
  return { pings: 0, accepted: 0, ignored: 0, dismissed: 0, snoozed: 0, lastAt: T0, ...overrides }
}

function kindRow(overrides: Partial<PingKindStats> = {}): PingKindStats {
  return {
    pings: 0,
    accepted: 0,
    ignored: 0,
    dismissed: 0,
    snoozed: 0,
    consecutiveNotAccepted: 0,
    lastResponseAt: 0,
    dayKey: '2026-01-05',
    pingsToday: 0,
    hourKey: '2026-01-05-14',
    pingsThisHour: 0,
    ...overrides
  }
}

function makeState(parts: Partial<PingPolicyState> = {}): PingPolicyState {
  return { version: 1, cells: {}, kindStats: {}, hourStats: {}, decisions: 0, recent: [], ...parts }
}

function hourMap(rows: Record<number, Partial<PingHourStats>>): Record<string, PingHourStats> {
  const out: Record<string, PingHourStats> = {}
  for (const [hour, row] of Object.entries(rows)) out[hour] = hourRow(row)
  return out
}

describe('quiet-hour derivation', () => {
  it('learns nothing from a fresh state', () => {
    const policy = deriveAttentionPolicy(makeState(), T0)
    expect(policy.quietHours).toEqual([])
    expect(policy.maxPerHour).toBe(POLICY_MAX_PER_HOUR)
    expect(policy.maxPerDay).toBe(POLICY_MAX_PER_DAY)
    expect(policy.reasons.length).toBeGreaterThan(0)
  })

  it('does not call a busy but accepted hour quiet', () => {
    const state = makeState({ hourStats: hourMap({ 14: { pings: 5, accepted: 5 } }) })
    expect(deriveAttentionPolicy(state, T0).quietHours).toEqual([])
  })

  it('needs real evidence: pings and non-accepted responses', () => {
    const thin = makeState({ hourStats: hourMap({ 14: { pings: 2, ignored: 2 } }) })
    expect(deriveAttentionPolicy(thin, T0).quietHours).toEqual([])
    const noPings = makeState({ hourStats: hourMap({ 14: { ignored: 3 } }) })
    expect(deriveAttentionPolicy(noPings, T0).quietHours).toEqual([])
    const ready = makeState({ hourStats: hourMap({ 14: { pings: 3, ignored: 3 } }) })
    const windows = deriveAttentionPolicy(ready, T0).quietHours
    expect(windows).toHaveLength(1)
    expect(windows[0]).toMatchObject({ startHourUtc: 14, endHourUtc: 15, hours: 1 })
    expect(windows[0]?.reason).toContain('0 accepted')
  })

  it('lets stale quiet evidence expire instead of ratcheting forever', () => {
    const fresh = makeState({ hourStats: hourMap({ 14: { pings: 3, ignored: 3 } }) })
    expect(deriveAttentionPolicy(fresh, T0).quietHours).toHaveLength(1)
    const stale = makeState({
      hourStats: hourMap({ 14: { pings: 3, ignored: 3, lastAt: T0 - QUIET_EVIDENCE_TTL_MS - 1 } })
    })
    expect(deriveAttentionPolicy(stale, T0).quietHours).toEqual([])
    // A single accepted ping in the hour clears the candidate immediately.
    const accepted = makeState({ hourStats: hourMap({ 14: { pings: 4, ignored: 3, accepted: 1 } }) })
    expect(deriveAttentionPolicy(accepted, T0).quietHours).toEqual([])
  })

  it('merges adjacent hours across midnight into one window', () => {
    const state = makeState({
      hourStats: hourMap({
        22: { pings: 3, dismissed: 3 },
        23: { pings: 3, snoozed: 3 },
        0: { pings: 4, ignored: 4 },
        1: { pings: 3, ignored: 3 }
      })
    })
    const windows = deriveAttentionPolicy(state, T0).quietHours
    expect(windows).toHaveLength(1)
    expect(windows[0]).toMatchObject({ startHourUtc: 22, endHourUtc: 2, hours: 4 })
    expect(windows[0]?.pings).toBe(13)
  })

  it('stays bounded: at most 8 hours per window and 10 hours in total', () => {
    const rows: Record<number, Partial<PingHourStats>> = {}
    for (let hour = 0; hour < 8; hour += 1) rows[hour] = { pings: 3, ignored: 3 }
    for (let hour = 10; hour < 18; hour += 1) rows[hour] = { pings: 3, ignored: 3 }
    const policy = deriveAttentionPolicy(makeState({ hourStats: hourMap(rows) }), T0)
    expect(policy.quietHours).toHaveLength(2)
    expect(policy.quietHours[0]).toMatchObject({ startHourUtc: 0, hours: 8 })
    // The total cap trims the second window to the two hours that remain.
    expect(policy.quietHours[1]).toMatchObject({ startHourUtc: 10, hours: 2 })
    for (const window of policy.quietHours) expect(window.hours).toBeLessThanOrEqual(QUIET_MAX_WINDOW_HOURS)
    expect(policy.quietHours.reduce((sum, window) => sum + window.hours, 0)).toBe(QUIET_MAX_HOURS_TOTAL)
  })

  it('is wrap-aware and end-exclusive', () => {
    const window: QuietWindow = {
      startHourUtc: 22,
      endHourUtc: 2,
      hours: 4,
      pings: 0,
      accepted: 0,
      ignored: 0,
      dismissed: 0,
      snoozed: 0,
      reason: 'fixture'
    }
    for (const hour of [22, 23, 0, 1]) expect(inQuietWindow(window, hour)).toBe(true)
    expect(inQuietWindow(window, 2)).toBe(false)
    expect(inQuietWindow(window, 21)).toBe(false)
    const policy = deriveAttentionPolicy(
      makeState({ hourStats: hourMap({ 22: { pings: 3, ignored: 3 }, 23: { pings: 3, ignored: 3 } }) }),
      T0
    )
    expect(quietWindowAt(policy, 23)).toBeDefined()
    expect(quietWindowAt(policy, 12)).toBeUndefined()
  })
})

describe('per-kind rates', () => {
  it('keeps the base rate with no evidence and expands every kind', () => {
    const policy = deriveAttentionPolicy(makeState(), T0)
    for (const kind of PING_KINDS) {
      const rate = policy.kindRates[kind]
      expect(rate).toBeDefined()
      expect(rate?.perDay).toBeGreaterThanOrEqual(1)
      expect(rate?.perHour).toBeGreaterThanOrEqual(1)
      expect(rate?.perHour).toBeLessThanOrEqual(POLICY_MAX_PER_HOUR)
      expect(rate?.reason.length).toBeGreaterThan(0)
    }
    expect(policy.kindRates['approval']?.perDay).toBe(20)
    expect(policy.kindRates['budget']?.perDay).toBe(4)
  })

  it('scales with the acceptance ratio and stays inside the bounds', () => {
    const liked = deriveAttentionPolicy(makeState({ kindStats: { approval: kindRow({ accepted: 10 }) } }), T0)
    expect(liked.kindRates['approval']?.perDay).toBe(POLICY_MAX_PER_DAY) // 20 * 1.5 capped at 30
    const disliked = deriveAttentionPolicy(makeState({ kindStats: { approval: kindRow({ ignored: 10 }) } }), T0)
    expect(disliked.kindRates['approval']?.perDay).toBe(10) // 20 * 0.5
    const mixed = deriveAttentionPolicy(
      makeState({ kindStats: { approval: kindRow({ accepted: 4, ignored: 4 }) } }),
      T0
    )
    expect(mixed.kindRates['approval']?.perDay).toBe(20) // ratio 0.5 -> 1.0x
  })

  it('derives bounded exponential backoff from consecutive non-accepted responses', () => {
    expect(backoffMsForLevel(0)).toBe(0)
    expect(backoffMsForLevel(-1)).toBe(0)
    expect(backoffMsForLevel(1)).toBe(5 * 60_000)
    expect(backoffMsForLevel(2)).toBe(10 * 60_000)
    expect(backoffMsForLevel(3)).toBe(20 * 60_000)
    expect(backoffMsForLevel(BACKOFF_MAX_LEVEL)).toBe(80 * 60_000)
    expect(backoffMsForLevel(99)).toBe(80 * 60_000) // level clamps at the cap
    const policy = deriveAttentionPolicy(
      makeState({ kindStats: { nudge: kindRow({ consecutiveNotAccepted: 2 }) } }),
      T0
    )
    expect(policy.kindRates['nudge']?.backoffMs).toBe(10 * 60_000)
    expect(policy.kindRates['nudge']?.reason).toContain('backoff')
  })
})

describe('determinism', () => {
  it('same state and clock produce an identical policy', () => {
    const state = makeState({
      hourStats: hourMap({ 22: { pings: 3, ignored: 3 }, 14: { pings: 4, accepted: 1, dismissed: 3 } }),
      kindStats: { approval: kindRow({ accepted: 2, ignored: 1 }), nudge: kindRow({ snoozed: 4 }) }
    })
    const first = deriveAttentionPolicy(state, T0)
    const second = deriveAttentionPolicy(state, T0)
    expect(JSON.stringify(first)).toBe(JSON.stringify(second))
    expect(first.generatedAt).toBe(T0)
  })
})
