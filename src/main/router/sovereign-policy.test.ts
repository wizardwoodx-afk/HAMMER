/**
 * SelfImpulse — the sovereign router policy engine tests: the privacy
 * gate matrix, the complexity scorer's monotonicity in every dimension,
 * cost estimation and the lane decision tree.
 */

import { describe, expect, it } from 'vitest'
import {
  DEFAULT_COMPLEXITY_WEIGHTS,
  DEFAULT_LENGTH_BANDS,
  QUESTION_SATURATION,
  REASONING_VERB_SATURATION,
  TOOL_SATURATION,
  computeBudgetHeadroom,
  complexitySignals,
  decide,
  estimateCostMicros,
  estimateTokens,
  privacyAllowsCloud,
  scoreComplexity,
  validatePolicy,
  DEFAULT_COST_ASSUMPTIONS
} from './index'
import type {
  ComplexityBreakdown,
  LengthBand,
  PolicyDecisionContext,
  RouterModelOffering,
  RouterPolicy,
  PrivacyClass
} from './index'
import { isSelfImpulseError } from '@shared/sovereign'
import type { SelfImpulseError } from '@shared/sovereign'

/** Assert a sync call throws a SelfImpulseError with the given code. */
function expectCode(fn: () => unknown, code: string): void {
  let caught: unknown = null
  try {
    fn()
  } catch (e) {
    caught = e
  }
  expect(caught, 'expected the call to throw').not.toBeNull()
  expect(isSelfImpulseError(caught)).toBe(true)
  expect((caught as SelfImpulseError).code).toBe(code)
}

// ---------------------------------------------------------------------------
// Fixtures: offerings and contexts
// ---------------------------------------------------------------------------

const LOCAL: RouterModelOffering = {
  provider: 'local',
  model: 'phi-4-mini',
  lane: 'local',
  inputCostMicrosPerMTok: 0,
  outputCostMicrosPerMTok: 0,
  maxOutputTokens: 4_096
}

const CHEAP_CLOUD: RouterModelOffering = {
  provider: 'openai',
  model: 'gpt-4.1-mini',
  lane: 'cloud',
  inputCostMicrosPerMTok: 400_000,
  outputCostMicrosPerMTok: 1_600_000,
  maxOutputTokens: 16_384
}

const PREMIUM_CLOUD: RouterModelOffering = {
  provider: 'anthropic',
  model: 'claude-sonnet-4-5',
  lane: 'cloud',
  inputCostMicrosPerMTok: 3_000_000,
  outputCostMicrosPerMTok: 15_000_000,
  maxOutputTokens: 64_000
}

const ALL_MODELS: readonly RouterModelOffering[] = [LOCAL, CHEAP_CLOUD, PREMIUM_CLOUD]

/** A decision context with generous headroom by default. */
function ctx(overrides: Partial<PolicyDecisionContext> = {}): PolicyDecisionContext {
  return {
    privacy: 'public',
    availableModels: ALL_MODELS,
    budgetHeadroomMicros: 1_000_000_000,
    policy: {
      cloudEnabled: true,
      confidentialCloudOptIn: false,
      complexityCloudThreshold: 0.55,
      premiumThreshold: 0.75,
      cloudHeadroomFloorMicros: 0,
      pins: {},
      weights: DEFAULT_COMPLEXITY_WEIGHTS,
      cost: DEFAULT_COST_ASSUMPTIONS
    },
    ...overrides
  }
}

/** A prompt that scores complex (artifacts + reasoning + length). */
const COMPLEX_PROMPT = `Analyze the following deployment pipeline failure and derive the root cause.

\`\`\`
Error: ingress controller crashed (exit 1)
\`\`\`

| stage | status |
| ----- | ------ |
| build | ok |
| deploy | failed |

{"incident": "ingress-crash", "attempts": 2}

Compare the two candidate mitigations, evaluate their blast radius, and
plan the rollback sequence. Also investigate the recent release notes and
diagnose whether the API surface changed.`
const SIMPLE_PROMPT = 'hi'

/** A context that also declares four required tools (a complexity signal). */
function decideCtx(overrides: Partial<PolicyDecisionContext> = {}): PolicyDecisionContext {
  return ctx({ toolsRequired: ['fs.read', 'fs.write', 'web.fetch', 'notes.search'], ...overrides })
}

// ---------------------------------------------------------------------------
// Privacy gates
// ---------------------------------------------------------------------------

describe('privacyAllowsCloud — the gating matrix', () => {
  it('restricted NEVER reaches the cloud, regardless of any policy flag or pin', () => {
    for (const policy of [
      ctx().policy,
      { ...ctx().policy, confidentialCloudOptIn: true },
      { ...ctx().policy, cloudEnabled: true, pins: { restricted: { provider: 'anthropic', model: 'claude-sonnet-4-5' } } }
    ]) {
      expect(privacyAllowsCloud('restricted', policy)).toBe(false)
    }
  })

  it('confidential reaches the cloud only behind the explicit opt-in', () => {
    const policy = ctx().policy
    expect(privacyAllowsCloud('confidential', policy)).toBe(false)
    expect(
      privacyAllowsCloud('confidential', { ...policy, confidentialCloudOptIn: true })
    ).toBe(true)
  })

  it('public and internal may always cloud (privacy-wise)', () => {
    for (const privacy of ['public', 'internal'] as const) {
      expect(privacyAllowsCloud(privacy, ctx().policy)).toBe(true)
    }
  })

  it('rejects unknown privacy classes', () => {
    expectCode(() => privacyAllowsCloud('secret' as PrivacyClass, ctx().policy), 'INVALID_INPUT')
  })

  it('rejects malformed policies', () => {
    expectCode(() => privacyAllowsCloud('public', { ...ctx().policy, complexityCloudThreshold: 5 }), 'INVALID_INPUT')
    expectCode(() => privacyAllowsCloud('public', { ...ctx().policy, cloudEnabled: 'yes' as unknown as boolean }), 'INVALID_INPUT')
    expectCode(
      () =>
        privacyAllowsCloud('public', {
          ...ctx().policy,
          pins: { restricted: { provider: 'p', model: 42 as unknown as string } }
        }),
      'INVALID_INPUT'
    )
  })
})

// ---------------------------------------------------------------------------
// Complexity scorer
// ---------------------------------------------------------------------------

describe('scoreComplexity — signals', () => {
  it('extracts raw signal counts from the prompt', () => {
    const prompt = 'Compare?\n\n```\ncode\n```\n\n| a | b |\n| - | - |\n\n```json\n{"k": 1}\n```\n\nanalyze plan?'
    const signals = complexitySignals(prompt, 3)
    expect(signals.chars).toBe(prompt.length)
    expect(signals.codeFencePairs).toBeGreaterThanOrEqual(1)
    expect(signals.tableLines).toBeGreaterThanOrEqual(2)
    expect(signals.jsonBlock).toBe(true)
    expect(signals.questionMarks).toBe(2)
    expect(signals.toolCount).toBe(3)
    expect(signals.reasoningVerbs).toBeGreaterThanOrEqual(2)
  })

  it('detects bare top-level JSON and rejects non-JSON lookalikes', () => {
    expect(complexitySignals('{"a": 1}', 0).jsonBlock).toBe(true)
    expect(complexitySignals('[1, 2, 3]', 0).jsonBlock).toBe(true)
    expect(complexitySignals('this { is not } json', 0).jsonBlock).toBe(false)
    expect(complexitySignals('{ "unterminated": ', 0).jsonBlock).toBe(false)
  })

  it('counts table lines only for trimmed pipe-delimited rows', () => {
    const signals = complexitySignals(
      '| a | b |\n  | c | d |  \nnot a table | x\n| alone',
      0
    )
    // Both ends must be pipes: the prose line and the dangling pipe are out.
    expect(signals.tableLines).toBe(2)
  })
})

describe('scoreComplexity — monotonicity in every dimension', () => {
  it('length bands step up monotonically with prompt length', () => {
    const samples = [
      'x'.repeat(50), // < 120
      'x'.repeat(200), // < 400
      'x'.repeat(800), // < 1200
      'x'.repeat(2_000), // < 4000
      'x'.repeat(6_000) // >= 4000
    ]
    let prevFactor = -1
    let prevScore = -1
    for (const sample of samples) {
      const breakdown = scoreComplexity(sample)
      expect(breakdown.factors.length).toBeGreaterThanOrEqual(prevFactor)
      expect(breakdown.score).toBeGreaterThanOrEqual(prevScore)
      prevFactor = breakdown.factors.length
      prevScore = breakdown.score
    }
    // Exact band factors per the default bands.
    expect(scoreComplexity('x'.repeat(50)).factors.length).toBe(0.1)
    expect(scoreComplexity('x'.repeat(119)).factors.length).toBe(0.1)
    expect(scoreComplexity('x'.repeat(120)).factors.length).toBe(0.3)
    expect(scoreComplexity('x'.repeat(399)).factors.length).toBe(0.3)
    expect(scoreComplexity('x'.repeat(400)).factors.length).toBe(0.55)
    expect(scoreComplexity('x'.repeat(1_200)).factors.length).toBe(0.75)
    expect(scoreComplexity('x'.repeat(4_000)).factors.length).toBe(0.9)
  })

  it('code fences raise the artifact factor in steps (0, 1/3 with one pair)', () => {
    const none = scoreComplexity('plain text about code', { toolCount: 0 })
    const fenced = scoreComplexity('```\ncode here\n```', { toolCount: 0 })
    expect(none.factors.artifacts).toBe(0)
    expect(fenced.factors.artifacts).toBeCloseTo(1 / 3, 10)
    // More fences do not add further (the factor is boolean per signal).
    const twice = scoreComplexity('```\na\n```\n\n```\nb\n```', { toolCount: 0 })
    expect(twice.factors.artifacts).toBeCloseTo(1 / 3, 10)
  })

  it('markdown tables raise the artifact factor only with 2+ table lines', () => {
    const one = scoreComplexity('| single | row |', { toolCount: 0 })
    const two = scoreComplexity('| a | b |\n| c | d |', { toolCount: 0 })
    expect(one.factors.artifacts).toBe(0)
    expect(two.factors.artifacts).toBeCloseTo(1 / 3, 10)
  })

  it('a JSON artifact raises the artifact factor only at line start', () => {
    const inline = scoreComplexity('parse this payload: {"order": 42, "status": "paid"}', {})
    expect(inline.factors.artifacts).toBe(0)
    const ownLine = scoreComplexity(
      'parse this payload:\n{"order": 42, "status": "paid"}',
      {}
    )
    expect(ownLine.factors.artifacts).toBeCloseTo(1 / 3, 10)
    const everything = scoreComplexity('```\nc\n```\n| a | b |\n| c | d |\n{"j": 1}', {})
    expect(everything.factors.artifacts).toBe(1)
  })

  it('question density saturates at QUESTION_SATURATION', () => {
    expect(QUESTION_SATURATION).toBe(4)
    expect(scoreComplexity('what?', {}).factors.questions).toBeCloseTo(1 / 4, 10)
    expect(scoreComplexity('what? why?', {}).factors.questions).toBeCloseTo(2 / 4, 10)
    expect(scoreComplexity('what? why? how? when?', {}).factors.questions).toBe(1)
    expect(scoreComplexity('what? why? how? when? again? and?', {}).factors.questions).toBe(1)
  })

  it('tool requirements saturate at TOOL_SATURATION', () => {
    expect(TOOL_SATURATION).toBe(4)
    expect(scoreComplexity('plain', { toolCount: 1 }).factors.tools).toBeCloseTo(1 / 4, 10)
    expect(scoreComplexity('plain', { toolCount: 4 }).factors.tools).toBe(1)
    expect(scoreComplexity('plain', { toolCount: 9 }).factors.tools).toBe(1)
    expect(scoreComplexity('plain', {}).factors.tools).toBe(0)
  })

  it('distinct reasoning verbs saturate at REASONING_VERB_SATURATION (whole words)', () => {
    expect(REASONING_VERB_SATURATION).toBe(3)
    const one = scoreComplexity('please analyze the data', {})
    expect(one.factors.reasoning).toBeCloseTo(1 / 3, 10)
    const three = scoreComplexity('analyze, compare and plan the work', {})
    expect(three.factors.reasoning).toBe(1)
    // Substrings do not count: 'analyzes' is not the verb 'analyze'.
    const inflected = scoreComplexity('she analyzes everything', {})
    expect(inflected.signals.reasoningVerbs).toBe(0)
    // Case-insensitive whole-word match still counts.
    expect(scoreComplexity('ANALYZE it', {}).signals.reasoningVerbs).toBe(1)
  })

  it('is deterministic and clamped to [0, 1]; the all-max prompt scores 1', () => {
    const a = scoreComplexity(COMPLEX_PROMPT, { toolCount: 4 })
    const b = scoreComplexity(COMPLEX_PROMPT, { toolCount: 4 })
    expect(a).toEqual(b)
    expect(a.score).toBeLessThanOrEqual(1)
    expect(a.score).toBeGreaterThanOrEqual(0)
    // COMPLEX_PROMPT itself crosses the cloud threshold with tools.
    expect(a.score).toBeGreaterThanOrEqual(0.55)
    const maximal = scoreComplexity(
      [
        'x'.repeat(4_100),
        '```',
        'code',
        '```',
        '| a | b |',
        '| c | d |',
        '{"j": 1}',
        'why? how? when? what?',
        'analyze compare plan'
      ].join('\n'),
      { toolCount: 4 }
    )
    // Default bands top out at a length factor of 0.9, so the true
    // all-max score under the default weights is 0.2*0.9 + 0.8 = 0.98.
    expect(maximal.score).toBe(0.98)
    // With a band ladder that reaches 1.0 the all-max prompt scores 1.
    const ceiling: readonly LengthBand[] = [
      { maxChars: 10, factor: 1 },
      { maxChars: Number.POSITIVE_INFINITY, factor: 1 }
    ]
    expect(
      scoreComplexity(
        'x'.repeat(50) + '\n```\nc\n```\n| a |\n| b |\n{"j": 1}\nwhy? how? when? what?\nanalyze compare plan',
        { bands: ceiling, toolCount: 4 }
      ).score
    ).toBe(1)
  })

  it('custom weights reshape the score; invalid weights are rejected', () => {
    const prompt = 'x'.repeat(200)
    const defaultScore = scoreComplexity(prompt).score
    const lengthHeavy = scoreComplexity(prompt, {
      weights: { length: 1, artifacts: 0, questions: 0, tools: 0, reasoning: 0 }
    }).score
    expect(lengthHeavy).toBe(0.3)
    expect(defaultScore).toBeLessThan(lengthHeavy)
    for (const bad of [
      { length: -0.1, artifacts: 0, questions: 0, tools: 0, reasoning: 0 },
      { length: 1.1, artifacts: 0, questions: 0, tools: 0, reasoning: 0 },
      { length: Number.NaN, artifacts: 0, questions: 0, tools: 0, reasoning: 0 }
    ]) {
      expectCode(() => scoreComplexity('x', { weights: bad }), 'INVALID_INPUT')
    }
  })

  it('custom length bands replace the default ladder', () => {
    const bands: readonly LengthBand[] = [{ maxChars: 10, factor: 0.9 }]
    const breakdown = scoreComplexity('short', { bands })
    expect(breakdown.factors.length).toBe(0.9)
    const beyond = scoreComplexity('a much longer prompt than ten characters', { bands })
    expect(beyond.factors.length).toBe(1)
  })

  it('rejects a non-string prompt and negative tool counts', () => {
    expectCode(() => scoreComplexity(undefined as unknown as string), 'INVALID_INPUT')
    expectCode(() => scoreComplexity('x', { toolCount: -1 }), 'INVALID_INPUT')
    expectCode(() => scoreComplexity('x', { toolCount: 1.5 }), 'INVALID_INPUT')
  })

  it('exposes the full audit trail (factors and signals) on the breakdown', () => {
    const breakdown: ComplexityBreakdown = scoreComplexity(COMPLEX_PROMPT, { toolCount: 2 })
    expect(Object.keys(breakdown).sort()).toEqual(['factors', 'score', 'signals'])
    expect(Object.keys(breakdown.factors).sort()).toEqual([
      'artifacts',
      'length',
      'questions',
      'reasoning',
      'tools'
    ])
  })
})

// ---------------------------------------------------------------------------
// Cost estimation
// ---------------------------------------------------------------------------

describe('estimateTokens / estimateCostMicros / headroom', () => {
  it('estimates tokens as ceil(chars / charsPerToken), minimum 1', () => {
    expect(estimateTokens('a', DEFAULT_COST_ASSUMPTIONS)).toBe(1)
    expect(estimateTokens('abcd', DEFAULT_COST_ASSUMPTIONS)).toBe(1)
    expect(estimateTokens('abcde', DEFAULT_COST_ASSUMPTIONS)).toBe(2)
    expect(estimateTokens('a'.repeat(400), { charsPerToken: 4, assumedOutputTokens: 512 })).toBe(100)
    expectCode(() => estimateTokens('', DEFAULT_COST_ASSUMPTIONS), 'INVALID_INPUT')
    expectCode(() => estimateTokens('abc', { charsPerToken: 0, assumedOutputTokens: 1 }), 'INVALID_INPUT')
  })

  it('computes the micro estimate by hand: input + clamped output at list rates', () => {
    // 1000 input tokens at 3M/MTok → 3000 micros.
    // 512 output tokens at 15M/MTok → 7680 micros. Total 10680.
    expect(estimateCostMicros(PREMIUM_CLOUD, 1_000, 512)).toBe(3_000 + 7_680)
    // Output clamped by the model ceiling.
    const tinyCeiling = { ...PREMIUM_CLOUD, maxOutputTokens: 100 }
    expect(estimateCostMicros(tinyCeiling, 0, 512)).toBe(1_500)
    // Local prices at 0 → estimate 0.
    expect(estimateCostMicros(LOCAL, 10_000, 2_000)).toBe(0)
    // Cheap cloud: 2000 in × 0.4 = 800; 512 out × 1.6 = 819.2 → 1619.
    expect(estimateCostMicros(CHEAP_CLOUD, 2_000, 512)).toBe(800 + 819)
  })

  it('validates offering shape and token counts', () => {
    expectCode(
      () => estimateCostMicros({ ...PREMIUM_CLOUD, lane: 'space' as unknown as 'local' }, 1, 1),
      'INVALID_INPUT'
    )
    expectCode(() => estimateCostMicros({ ...PREMIUM_CLOUD, inputCostMicrosPerMTok: -1 }, 1, 1), 'INVALID_INPUT')
    expectCode(() => estimateCostMicros({ ...PREMIUM_CLOUD, provider: '' }, 1, 1), 'INVALID_INPUT')
    expectCode(() => estimateCostMicros(PREMIUM_CLOUD, -1, 1), 'INVALID_INPUT')
    expectCode(() => estimateCostMicros(PREMIUM_CLOUD, 1, -1), 'INVALID_INPUT')
  })

  it('headroom is max(0, cap − spent)', () => {
    expect(computeBudgetHeadroom(100, 500)).toBe(400)
    expect(computeBudgetHeadroom(500, 500)).toBe(0)
    expect(computeBudgetHeadroom(900, 500)).toBe(0)
    expectCode(() => computeBudgetHeadroom(-1, 500), 'INVALID_INPUT')
    expectCode(() => computeBudgetHeadroom(1.5, 500), 'INVALID_INPUT')
    expectCode(() => computeBudgetHeadroom(0, -1), 'INVALID_INPUT')
  })
})

// ---------------------------------------------------------------------------
// The lane decision tree
// ---------------------------------------------------------------------------

describe('decide — the decision tree precedence', () => {
  it('rule 1: cloud disabled → local lane with the local-only reason', () => {
    const decision = decide(COMPLEX_PROMPT, ctx({ policy: { ...ctx().policy, cloudEnabled: false } }))
    expect(decision.lane).toBe('local')
    expect(decision.provider).toBe('local')
    expect(decision.model).toBe('phi-4-mini')
    expect(decision.reason).toBe('local-only mode (cloud disabled by policy)')
    expect(decision.prefixCacheHit).toBe(false)
    expect(decision.estCostMicros).toBe(0)
    expect(decision.privacy).toBe('public')
  })

  it('rule 2: restricted NEVER leaves the local lane — even with a cloud pin and high complexity', () => {
    const policy: RouterPolicy = {
      ...ctx().policy,
      pins: { restricted: { provider: 'anthropic', model: 'claude-sonnet-4-5' } }
    }
    const decision = decide(COMPLEX_PROMPT, ctx({ privacy: 'restricted', policy }))
    expect(decision.lane).toBe('local')
    expect(decision.reason).toBe('restricted — local lane by policy')
  })

  it('rule 2: confidential stays local without the opt-in and clouds with it', () => {
    const local = decide(COMPLEX_PROMPT, ctx({ privacy: 'confidential', toolsRequired: ['a', 'b'] }))
    expect(local.lane).toBe('local')
    expect(local.reason).toBe('confidential — local lane by policy')

    const optedIn = decide(
      COMPLEX_PROMPT,
      ctx({
        privacy: 'confidential',
        toolsRequired: ['a', 'b'],
        policy: { ...ctx().policy, confidentialCloudOptIn: true }
      })
    )
    expect(optedIn.lane).toBe('cloud')
  })

  it('rule 2: no cloud offerings at all forces the local lane', () => {
    const decision = decide(COMPLEX_PROMPT, ctx({ availableModels: [LOCAL] }))
    expect(decision.lane).toBe('local')
    expect(decision.reason).toBe('no cloud models available — local lane')
  })

  it('rule 5: low complexity keeps public traffic local (cost wins)', () => {
    const decision = decide(SIMPLE_PROMPT, decideCtx())
    expect(decision.lane).toBe('local')
    expect(decision.reason).toMatch(/^low complexity /)
    expect(decision.complexity).toBeLessThan(0.55)
  })

  it('rule 6: complex public traffic goes to the cloud, cheapest input first', () => {
    const decision = decide(
      COMPLEX_PROMPT,
      decideCtx({ policy: { ...ctx().policy, premiumThreshold: 0.95 } })
    )
    expect(decision.complexity).toBeGreaterThanOrEqual(0.55)
    expect(decision.complexity).toBeLessThan(0.95)
    expect(decision.lane).toBe('cloud')
    expect(decision.provider).toBe('openai')
    expect(decision.model).toBe('gpt-4.1-mini')
    expect(decision.reason).toMatch(/^cloud lane \(complexity /)
    // The estimate matches the hand-computed unadjusted preflight cost.
    const inputTokens = estimateTokens(COMPLEX_PROMPT, DEFAULT_COST_ASSUMPTIONS)
    expect(decision.estCostMicros).toBe(estimateCostMicros(CHEAP_CLOUD, inputTokens, 512))
    expect(decision.estCostMicros).toBeGreaterThan(0)
  })

  it('premium selection: very high complexity picks the premium (highest-input) model', () => {
    const decision = decide(
      COMPLEX_PROMPT,
      decideCtx({ policy: { ...ctx().policy, premiumThreshold: 0.4 } })
    )
    expect(decision.complexity).toBeGreaterThanOrEqual(0.4)
    expect(decision.lane).toBe('cloud')
    expect(decision.provider).toBe('anthropic')
    expect(decision.model).toBe('claude-sonnet-4-5')
  })

  it('budget gate: headroom below the estimate degrades to local', () => {
    // Premium disabled so the cloud candidate is the cheapest model.
    const policy: RouterPolicy = { ...ctx().policy, premiumThreshold: 0.95 }
    const inputTokens = estimateTokens(COMPLEX_PROMPT, DEFAULT_COST_ASSUMPTIONS)
    const estCost = estimateCostMicros(CHEAP_CLOUD, inputTokens, 512)
    const decision = decide(
      COMPLEX_PROMPT,
      decideCtx({ policy, budgetHeadroomMicros: estCost - 1 })
    )
    expect(decision.lane).toBe('local')
    expect(decision.reason).toMatch(/^budget headroom /)
    // Exactly at the estimate the cloud lane is still allowed.
    const edge = decide(COMPLEX_PROMPT, decideCtx({ policy, budgetHeadroomMicros: estCost }))
    expect(edge.lane).toBe('cloud')
  })

  it('the headroom floor applies even when the estimate is tiny', () => {
    const decision = decide(
      COMPLEX_PROMPT,
      decideCtx({
        budgetHeadroomMicros: 900,
        policy: { ...ctx().policy, cloudHeadroomFloorMicros: 1_000 }
      })
    )
    expect(decision.lane).toBe('local')
    expect(decision.reason).toMatch(/^budget headroom /)
  })

  it('a local pin routes local and wins over complexity', () => {
    const decision = decide(
      COMPLEX_PROMPT,
      decideCtx({ policy: { ...ctx().policy, pins: { public: { provider: 'local', model: 'phi-4-mini' } } } })
    )
    expect(decision.lane).toBe('local')
    expect(decision.model).toBe('phi-4-mini')
    expect(decision.reason).toBe('pinned local model for public')
  })

  it('a cloud pin bypasses the complexity gate but never privacy or budget', () => {
    const pinned = decide(
      SIMPLE_PROMPT,
      decideCtx({ policy: { ...ctx().policy, pins: { public: { provider: 'anthropic', model: 'claude-sonnet-4-5' } } } })
    )
    expect(pinned.lane).toBe('cloud')
    expect(pinned.model).toBe('claude-sonnet-4-5')
    expect(pinned.reason).toBe('cloud lane (pinned for public)')

    // A cloud pin on restricted data is ignored — privacy wins.
    const restrictedPin = decide(
      SIMPLE_PROMPT,
      decideCtx({
        privacy: 'restricted',
        policy: { ...ctx().policy, pins: { restricted: { provider: 'anthropic', model: 'claude-sonnet-4-5' } } }
      })
    )
    expect(restrictedPin.lane).toBe('local')

    // A cloud pin still faces the budget gate.
    const poorPin = decide(
      SIMPLE_PROMPT,
      decideCtx({
        budgetHeadroomMicros: 0,
        policy: { ...ctx().policy, pins: { public: { provider: 'anthropic', model: 'claude-sonnet-4-5' } } }
      })
    )
    expect(poorPin.lane).toBe('local')
    expect(poorPin.reason).toMatch(/^budget headroom /)
  })

  it('local lane selection is the lexicographically smallest provider::model', () => {
    const anotherLocal: RouterModelOffering = { ...LOCAL, model: 'aaa-mini' }
    const decision = decide(SIMPLE_PROMPT, ctx({ availableModels: [LOCAL, anotherLocal, CHEAP_CLOUD] }))
    expect(decision.lane).toBe('local')
    expect(decision.model).toBe('aaa-mini')
  })

  it('price ties on the cloud lane break on the stable provider::model key', () => {
    const samePrice: RouterModelOffering = { ...CHEAP_CLOUD, provider: 'aaa', model: 'same-model' }
    const decision = decide(COMPLEX_PROMPT, decideCtx({ availableModels: [CHEAP_CLOUD, samePrice, LOCAL] }))
    expect(decision.provider).toBe('aaa')
  })

  it('throws PROVIDER_UNAVAILABLE when the forced-local lane has no local model', () => {
    expectCode(() => decide(SIMPLE_PROMPT, ctx({ availableModels: [CHEAP_CLOUD, PREMIUM_CLOUD] })), 'PROVIDER_UNAVAILABLE')
    expectCode(
      () =>
        decide(SIMPLE_PROMPT, {
          ...ctx(),
          availableModels: [CHEAP_CLOUD, PREMIUM_CLOUD],
          policy: { ...ctx().policy, cloudEnabled: false }
        }),
      'PROVIDER_UNAVAILABLE'
    )
  })

  it('validates its inputs', () => {
    expectCode(() => decide('', ctx()), 'INVALID_INPUT')
    expectCode(() => decide('x'.repeat(1_000_001), ctx()), 'INVALID_INPUT')
    expectCode(() => decide('x', ctx({ privacy: 'secret' as PrivacyClass })), 'INVALID_INPUT')
    expectCode(() => decide('x', ctx({ budgetHeadroomMicros: -1 })), 'INVALID_INPUT')
    expectCode(() => decide('x', ctx({ availableModels: [] })), 'INVALID_INPUT')
    expectCode(
      () => decide('x', ctx({ availableModels: [{ ...PREMIUM_CLOUD, lane: 'space' as 'cloud' }] })),
      'INVALID_INPUT'
    )
    expectCode(() => decide('x', ctx({ policy: { ...ctx().policy, premiumThreshold: 2 } })), 'INVALID_INPUT')
  })

  it('validatePolicy accepts the default document and rejects drift', () => {
    const good = ctx().policy
    expect(validatePolicy(good)).toBe(good)
    expectCode(() => validatePolicy({ ...good, complexityCloudThreshold: 1.5 }), 'INVALID_INPUT')
    expectCode(() => validatePolicy({ ...good, cloudHeadroomFloorMicros: -1 }), 'INVALID_INPUT')
    expectCode(() => validatePolicy({ ...good, cost: { ...good.cost, charsPerToken: 0 } }), 'INVALID_INPUT')
    expectCode(() => validatePolicy({ ...good, cost: { ...good.cost, assumedOutputTokens: 1.5 } }), 'INVALID_INPUT')
    expectCode(
      () => validatePolicy({ ...good, pins: { public: { provider: '', model: 'm' } } }),
      'INVALID_INPUT'
    )
  })

  it('the decision always satisfies the wire shape', () => {
    const decision = decide(COMPLEX_PROMPT, ctx())
    expect(decision.at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/)
    expect(decision.reason.length).toBeGreaterThanOrEqual(1)
    expect(decision.reason.length).toBeLessThanOrEqual(256)
    expect([0, 1]).toContain(decision.prefixCacheHit === true ? 1 : 0)
    expect(Number.isInteger(decision.estCostMicros)).toBe(true)
    expect(decision.complexity).toBeGreaterThanOrEqual(0)
    expect(decision.complexity).toBeLessThanOrEqual(1)
  })
})
