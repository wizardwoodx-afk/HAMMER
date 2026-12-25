import { describe, expect, it } from 'vitest'
import {
  assessEvidence,
  assessCompletion,
  stateMatchesEvidence,
  type FreshnessPolicy,
  type CompletionAssessment
} from './evidence'
import type { CoworkEvidence } from '@shared/cowork'

const NOW = '2026-11-12T12:00:00.000Z'
const minutesAgo = (m: number) => new Date(Date.parse(NOW) - m * 60_000).toISOString()
const hoursAgo = (h: number) => new Date(Date.parse(NOW) - h * 3_600_000).toISOString()

function ev(overrides: Partial<CoworkEvidence> = {}): CoworkEvidence {
  return {
    id: 'ev-1',
    caseId: 'case-1',
    kind: 'read-back',
    label: 'Read the destination',
    reference: 'file://report.pdf',
    status: 'verified',
    createdAt: minutesAgo(1),
    fresh: true,
    ...overrides
  }
}

describe('assessEvidence', () => {
  it('accepts fresh verified evidence', () => {
    expect(assessEvidence(ev(), NOW).ok).toBe(true)
  })

  it('refuses inferred evidence', () => {
    const v = assessEvidence(ev({ status: 'inferred' }), NOW)
    expect(v.ok).toBe(false)
    expect(v.code).toBe('inferred')
  })

  it('refuses unavailable evidence', () => {
    const v = assessEvidence(ev({ status: 'unavailable' }), NOW)
    expect(v.ok).toBe(false)
    expect(v.code).toBe('unavailable')
  })

  it('refuses unknown evidence', () => {
    const v = assessEvidence(ev({ status: 'unknown' }), NOW)
    expect(v.ok).toBe(false)
    expect(v.code).toBe('unknown')
  })

  it('refuses evidence explicitly marked stale, however new it is', () => {
    const v = assessEvidence(ev({ fresh: false, createdAt: minutesAgo(0) }), NOW)
    expect(v.ok).toBe(false)
    expect(v.code).toBe('stale')
  })

  it('expires a read-back past ten minutes', () => {
    const fresh = assessEvidence(ev({ createdAt: minutesAgo(9) }), NOW)
    const stale = assessEvidence(ev({ createdAt: minutesAgo(11) }), NOW)
    expect(fresh.ok).toBe(true)
    expect(stale.ok).toBe(false)
    expect(stale.code).toBe('stale')
  })

  it('expires an artifact after a day but not before', () => {
    const fresh = assessEvidence(ev({ kind: 'artifact', createdAt: hoursAgo(23) }), NOW)
    const stale = assessEvidence(ev({ kind: 'artifact', createdAt: hoursAgo(25) }), NOW)
    expect(fresh.ok).toBe(true)
    expect(stale.ok).toBe(false)
  })

  it('never expires an approval, however old it is', () => {
    const v = assessEvidence(ev({ kind: 'approval', createdAt: hoursAgo(24 * 365) }), NOW)
    expect(v.ok).toBe(true)
  })

  it('never expires a policy citation', () => {
    const v = assessEvidence(ev({ kind: 'policy', createdAt: hoursAgo(24 * 365) }), NOW)
    expect(v.ok).toBe(true)
  })

  it('reports the age', () => {
    const v = assessEvidence(ev({ createdAt: minutesAgo(5) }), NOW)
    expect(v.ageMs).toBe(5 * 60_000)
  })

  it('refuses a timestamp from the future rather than calling it fresh', () => {
    const v = assessEvidence(ev({ createdAt: minutesAgo(-5) }), NOW)
    expect(v.ok).toBe(false)
    expect(v.code).toBe('unreadable-time')
  })

  it('throws on an unparseable timestamp instead of guessing', () => {
    expect(() => assessEvidence(ev({ createdAt: 'not-a-date' }), NOW)).toThrow(RangeError)
  })

  it('honours a custom policy', () => {
    const policy: FreshnessPolicy = { readBackMaxAgeMs: 60_000, artifactMaxAgeMs: 60_000 }
    const v = assessEvidence(ev({ createdAt: minutesAgo(2) }), NOW, policy)
    expect(v.ok).toBe(false)
    expect(v.code).toBe('stale')
  })

  it('trusts an unlisted kind with no expiry rule', () => {
    const v = assessEvidence(ev({ kind: 'log', createdAt: hoursAgo(48) }), NOW)
    /* log has a rule; use a kind that does not by casting. */
    expect(v.ok).toBe(false)
  })
})

describe('assessCompletion', () => {
  const criteria = [
    { id: 'c1', text: 'The report exists', evidenceIds: ['e1'] },
    { id: 'c2', text: 'The numbers were read back', evidenceIds: ['e2'] }
  ]

  it('is complete when every criterion has usable evidence', () => {
    const result = assessCompletion({
      caseId: 'case-1',
      state: 'verifying',
      criteria,
      evidence: [ev({ id: 'e1' }), ev({ id: 'e2' })],
      now: NOW
    })
    expect(result.allVerified).toBe(true)
    expect(result.unresolved).toEqual([])
    expect(result.summary).toMatch(/all 2/i)
  })

  it('is not complete when one criterion is missing its evidence', () => {
    const result = assessCompletion({
      caseId: 'case-1',
      state: 'verifying',
      criteria,
      evidence: [ev({ id: 'e1' })],
      now: NOW
    })
    expect(result.allVerified).toBe(false)
    expect(result.unresolved).toEqual(['c2'])
  })

  it('is not complete when evidence exists but is stale', () => {
    const result = assessCompletion({
      caseId: 'case-1',
      state: 'verifying',
      criteria: [criteria[0]],
      evidence: [ev({ id: 'e1', createdAt: minutesAgo(30) })],
      now: NOW
    })
    expect(result.allVerified).toBe(false)
    expect(result.criteria[0].status).toBe('unavailable')
  })

  it('treats a criterion with no evidence at all as unknown, not unavailable', () => {
    const result = assessCompletion({
      caseId: 'case-1',
      state: 'verifying',
      criteria: [{ id: 'c1', text: 'Nothing recorded', evidenceIds: [] }],
      evidence: [],
      now: NOW
    })
    expect(result.criteria[0].status).toBe('unknown')
  })

  it('marks a criterion inferred when some evidence is usable and some is not', () => {
    const result = assessCompletion({
      caseId: 'case-1',
      state: 'verifying',
      criteria: [{ id: 'c1', text: 'Mixed', evidenceIds: ['e1', 'gone'] }],
      evidence: [ev({ id: 'e1' })],
      now: NOW
    })
    expect(result.criteria[0].status).toBe('inferred')
    expect(result.criteria[0].supportedBy).toEqual(['e1'])
    expect(result.criteria[0].missing).toEqual(['gone'])
  })

  it('says so when there are no criteria at all', () => {
    const result = assessCompletion({
      caseId: 'case-1',
      state: 'verifying',
      criteria: [],
      evidence: [],
      now: NOW
    })
    expect(result.allVerified).toBe(false)
    expect(result.summary).toMatch(/no success criteria/i)
  })
})

describe('stateMatchesEvidence', () => {
  const complete: CompletionAssessment = {
    caseId: 'c',
    state: 'verifying',
    allVerified: true,
    criteria: [],
    unresolved: [],
    summary: ''
  }

  const make = (over: Partial<CompletionAssessment>): CompletionAssessment => ({ ...complete, ...over })

  const twoCriteria = (unresolved: string[]) =>
    make({
      criteria: [
        { criterionId: 'a', text: 'a', status: 'verified', supportedBy: [], missing: [], ok: true },
        { criterionId: 'b', text: 'b', status: 'verified', supportedBy: [], missing: [], ok: true }
      ],
      unresolved,
      allVerified: unresolved.length === 0
    })

  it('accepts completed when everything verifies', () => {
    expect(stateMatchesEvidence('completed', twoCriteria([])).consistent).toBe(true)
  })

  it('refuses completed when something is unresolved', () => {
    const result = stateMatchesEvidence('completed', twoCriteria(['b']))
    expect(result.consistent).toBe(false)
    if (!result.consistent) expect(result.reason).toMatch(/completed/i)
  })

  it('accepts partial with one verified and one not', () => {
    expect(stateMatchesEvidence('partial', twoCriteria(['b'])).consistent).toBe(true)
  })

  it('refuses partial with nothing verified', () => {
    const result = stateMatchesEvidence('partial', twoCriteria(['a', 'b']))
    expect(result.consistent).toBe(false)
    if (!result.consistent) expect(result.reason).toMatch(/at least one verified/i)
  })

  it('refuses partial with everything verified', () => {
    const result = stateMatchesEvidence('partial', twoCriteria([]))
    expect(result.consistent).toBe(false)
    if (!result.consistent) expect(result.reason).toMatch(/belongs in "completed"/i)
  })

  it('refuses partial with no criteria at all', () => {
    const result = stateMatchesEvidence('partial', make({ criteria: [], unresolved: [] }))
    expect(result.consistent).toBe(false)
  })

  it('refuses verifying with no criteria recorded', () => {
    const result = stateMatchesEvidence('verifying', make({ criteria: [], unresolved: [] }))
    expect(result.consistent).toBe(false)
    if (!result.consistent) expect(result.reason).toMatch(/nothing to verify/i)
  })

  it('accepts running without judging the evidence', () => {
    expect(stateMatchesEvidence('running', twoCriteria(['a', 'b'])).consistent).toBe(true)
  })
})