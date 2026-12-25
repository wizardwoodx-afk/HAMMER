/**
 * Work Intelligence contract: the eight business functions and the two work
 * profiles are routed from the request text by deterministic rules, the same
 * text always gives the same answer, confidence stays inside its bounds, and
 * the prompt hint fails open and never touches Home.
 */
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_FUNCTION_CONFIDENCE,
  DEFAULT_PROFILE_CONFIDENCE,
  DEFAULT_WORK_FUNCTION,
  DEFAULT_WORK_PROFILE,
  WORK_FUNCTIONS,
  WORK_PROFILES,
  classifyWorkFunction,
  decideWorkProfile,
  renderWorkHint,
  selectWorkProfile,
  workIntelligenceHint,
  type WorkFunction,
  type WorkProfile
} from './workCapabilities'

const classify = (text: string): ReturnType<typeof classifyWorkFunction> =>
  classifyWorkFunction({ text, engineId: 'work' })

const decide = (text: string, userRoleHint?: string): ReturnType<typeof decideWorkProfile> =>
  decideWorkProfile({ text, userRoleHint })

/* ── Business function ─────────────────────────────────────────────────── */

const FUNCTION_CASES: ReadonlyArray<[text: string, fn: WorkFunction]> = [
  // Discover
  ['find competitors', 'Discover'],
  ['research the market', 'Discover'],
  ['competitive analysis for the new segment', 'Discover'],
  ['map out the customer segments', 'Discover'],
  // Decide
  ['should we raise prices', 'Decide'],
  ['decide between two vendors', 'Decide'],
  ['compare these proposals', 'Decide'],
  ['which option should we pick', 'Decide'],
  // Build
  ['draft the launch plan', 'Build'],
  ['write the board deck', 'Build'],
  ['create an SOP for onboarding', 'Build'],
  ['outline the project brief', 'Build'],
  // Market
  ['write ads', 'Market'],
  ['brand messaging for the new product', 'Market'],
  ['plan the launch campaign', 'Market'],
  ['write a newsletter', 'Market'],
  // Sell
  ['follow up with leads', 'Sell'],
  ['negotiate the contract renewal', 'Sell'],
  ['update the deal stage for the pipeline', 'Sell'],
  // Operate
  ['reconcile invoices', 'Operate'],
  ['process the support tickets', 'Operate'],
  ['our revenue is down', 'Operate'],
  // Organize
  ['hire an engineer', 'Organize'],
  ['write the job description for a designer', 'Organize'],
  ['onboard the new analyst', 'Organize'],
  // Scale
  ['open a second branch', 'Scale'],
  ['how do we scale to 50 employees', 'Scale'],
  ['raise a seed round', 'Scale'],
  // Defaults
  ['hello there', 'Operate'],
  ['', 'Operate'],
  ['help me with this', 'Operate']
]

describe('classifyWorkFunction', () => {
  it.each(FUNCTION_CASES)('%s -> %s', (text, fn) => {
    expect(classify(text).fn).toBe(fn)
  })

  it('covers every business function in the table', () => {
    expect(new Set(FUNCTION_CASES.map(([, fn]) => fn))).toEqual(new Set(WORK_FUNCTIONS))
  })

  it('is deterministic: the same text always classifies the same way', () => {
    for (const [text] of FUNCTION_CASES) {
      expect(classify(text)).toEqual(classify(text))
    }
    expect(classify('FIND COMPETITORS')).toEqual(classify('find competitors'))
  })

  it('keeps confidence inside [0, 1] for every case', () => {
    for (const [text] of FUNCTION_CASES) {
      const { confidence } = classify(text)
      expect(confidence).toBeGreaterThanOrEqual(0)
      expect(confidence).toBeLessThanOrEqual(1)
    }
  })

  it('reports the rule labels that fired, in rule order', () => {
    expect(classify('find competitors').matched).toEqual(['competitors', 'find'])
  })

  it('breaks ties by the canonical function order', () => {
    // "decide" (Decide, 2) vs "vendors" (Operate, 2).
    expect(classify('decide between two vendors').fn).toBe('Decide')
    // "compare" (Decide, 2) vs "proposals" (Sell, 2).
    expect(classify('compare these proposals').fn).toBe('Decide')
    // Discover is the first entry, so it keeps a tie against every other.
    expect(classify('data and revenue').fn).toBe('Discover')
  })

  it('separates a clear multi-cue match from the no-signal default', () => {
    const clear = classify('reconcile the invoices')
    const none = classify('hello there')
    expect(clear.confidence).toBeGreaterThan(none.confidence)
    expect(none).toEqual({
      fn: DEFAULT_WORK_FUNCTION,
      confidence: DEFAULT_FUNCTION_CONFIDENCE,
      matched: []
    })
  })

  it('falls back to the documented default on empty text', () => {
    expect(classify('')).toEqual({
      fn: DEFAULT_WORK_FUNCTION,
      confidence: DEFAULT_FUNCTION_CONFIDENCE,
      matched: []
    })
  })

  it('answers the neutral default outside the work engine (fail-open)', () => {
    const personal = {
      text: 'find competitors',
      engineId: 'personal'
    } as unknown as Parameters<typeof classifyWorkFunction>[0]
    expect(classifyWorkFunction(personal)).toEqual({
      fn: DEFAULT_WORK_FUNCTION,
      confidence: 0,
      matched: []
    })
  })
})

/* ── Work profile ──────────────────────────────────────────────────────── */

const PROFILE_CASES: ReadonlyArray<{
  text: string
  userRoleHint?: string
  profile: WorkProfile
}> = [
  // Ownership and company-building language -> Business Operator.
  { text: 'should we raise prices', profile: 'business_operator' },
  { text: 'our revenue is down, what should I do', profile: 'business_operator' },
  { text: "I'm the founder - should we acquire this competitor", profile: 'business_operator' },
  { text: 'the board wants a fundraising memo', profile: 'business_operator' },
  { text: 'open a second branch for our store', profile: 'business_operator' },
  { text: 'my company needs a hiring plan', profile: 'business_operator' },
  { text: 'we should expand to Europe', profile: 'business_operator' },
  { text: "we're recruiting an accountant for our startup", profile: 'business_operator' },
  // Assigned-task and team language -> Professional Coworker.
  { text: 'my manager asked me to screen accountants', profile: 'professional_coworker' },
  { text: 'prepare a status report for my manager', profile: 'professional_coworker' },
  { text: 'as an analyst, summarize this dataset', profile: 'professional_coworker' },
  { text: 'help me prep my 1:1 with my manager', profile: 'professional_coworker' },
  { text: 'update the sprint backlog tickets', profile: 'professional_coworker' },
  { text: 'review this contract for the client', profile: 'professional_coworker' },
  { text: 'summarize this meeting for the team', profile: 'professional_coworker' },
  { text: 'invoice this client', profile: 'professional_coworker' },
  { text: 'my boss wants the deck by Friday', profile: 'professional_coworker' },
  // An explicit role hint is the strongest single signal.
  { text: 'what should we do next?', userRoleHint: 'CEO', profile: 'business_operator' },
  { text: 'what should we do next?', userRoleHint: 'employee', profile: 'professional_coworker' },
  { text: 'grow the company', userRoleHint: 'owner', profile: 'business_operator' },
  { text: 'help me plan my week', userRoleHint: 'freelance designer', profile: 'professional_coworker' },
  // Ambiguous text without any signal -> documented default.
  { text: 'draft the launch plan', profile: 'professional_coworker' },
  { text: 'prepare the quarterly review', profile: 'professional_coworker' },
  { text: '', profile: 'professional_coworker' }
]

describe('decideWorkProfile', () => {
  it.each(PROFILE_CASES)('$text (role: $userRoleHint) -> $profile', ({ text, userRoleHint, profile }) => {
    expect(decide(text, userRoleHint).profile).toBe(profile)
  })

  it('covers both profiles in the table', () => {
    expect(new Set(PROFILE_CASES.map((c) => c.profile))).toEqual(new Set(WORK_PROFILES))
  })

  it('is deterministic: the same request always gives the same profile', () => {
    for (const { text, userRoleHint } of PROFILE_CASES) {
      expect(decide(text, userRoleHint)).toEqual(decide(text, userRoleHint))
    }
  })

  it('keeps confidence inside [0, 1] for every case', () => {
    for (const { text, userRoleHint } of PROFILE_CASES) {
      const { confidence } = decide(text, userRoleHint)
      expect(confidence).toBeGreaterThanOrEqual(0)
      expect(confidence).toBeLessThanOrEqual(1)
    }
  })

  it('falls back to the documented default with no signal', () => {
    expect(decide('')).toEqual({
      profile: DEFAULT_WORK_PROFILE,
      confidence: DEFAULT_PROFILE_CONFIDENCE,
      matched: []
    })
  })

  it('ignores a role hint that matches nothing', () => {
    expect(decide('reconcile invoices', 'wizard')).toEqual(decide('reconcile invoices'))
  })

  it('records the role label it matched', () => {
    expect(decide('plan the week', 'founder').matched).toEqual(['role:owner'])
    expect(decide('plan the week', 'HR manager').matched).toEqual(['role:employee'])
  })

  it('exposes the profile alone through selectWorkProfile', () => {
    for (const { text, userRoleHint, profile } of PROFILE_CASES) {
      expect(selectWorkProfile({ text, userRoleHint })).toBe(profile)
    }
  })

  /*
   * The product-plan example: "recruiting an accountant" is genuinely two
   * jobs - a founder hiring for their company (owner of the outcome) and an
   * HR specialist or recruiter doing an assigned brief. The text alone says
   * nothing about who is asking, so the documented default is the narrower
   * professional posture at low confidence; an explicit role hint or
   * ownership language decides the split.
   */
  describe('the "recruiting an accountant" split', () => {
    it('defaults to the professional posture when nothing says who is asking', () => {
      const decision = decide('recruiting an accountant')
      expect(decision.profile).toBe('professional_coworker')
      expect(decision.confidence).toBe(DEFAULT_PROFILE_CONFIDENCE)
      expect(decision.matched).toEqual([])
    })

    it('flips to the operator when the person owns the company', () => {
      expect(decide('recruiting an accountant', 'founder').profile).toBe('business_operator')
      expect(decide("we're recruiting an accountant for our startup").profile).toBe(
        'business_operator'
      )
    })

    it('stays professional for the specialist doing the recruiting', () => {
      expect(decide('recruiting an accountant', 'HR manager').profile).toBe(
        'professional_coworker'
      )
      expect(decide('recruiting an accountant', 'recruiter').profile).toBe(
        'professional_coworker'
      )
    })
  })
})

/* ── The prompt hint ───────────────────────────────────────────────────── */

describe('workIntelligenceHint', () => {
  it('never steers Home', () => {
    expect(workIntelligenceHint({ text: 'find competitors', engineId: 'personal' })).toBe('')
    expect(workIntelligenceHint({ text: 'reconcile invoices', engineId: 'personal' })).toBe('')
  })

  it('renders one line with the function, the profile, and guidance', () => {
    const hint = workIntelligenceHint({
      text: 'find competitors',
      engineId: 'work',
      userRoleHint: 'founder'
    })
    expect(hint).toContain('Discover')
    expect(hint).toContain('Business Operator')
    expect(hint).toContain('Gather and verify evidence')
    expect(hint).not.toContain('\n')
  })

  it('uses the documented defaults for a neutral work message', () => {
    const hint = workIntelligenceHint({ text: 'hello', engineId: 'work' })
    expect(hint).toContain('Operate')
    expect(hint).toContain('Professional Coworker')
  })

  it('is deterministic', () => {
    const input = { text: 'draft the launch plan', engineId: 'work' } as const
    expect(workIntelligenceHint(input)).toBe(workIntelligenceHint(input))
  })

  it('fails open: unreadable text returns no hint instead of throwing', () => {
    const hostile = {
      toString: () => {
        throw new Error('boom')
      }
    } as unknown as string
    expect(workIntelligenceHint({ text: hostile, engineId: 'work' })).toBe('')
  })

  it('renders from an explicit classification pair', () => {
    const fn = classify('write ads')
    const profile = decide('write ads', 'marketer')
    const hint = renderWorkHint(fn, profile)
    expect(hint).toContain('Market')
    expect(hint).toContain('Professional Coworker')
  })
})
