import { describe, expect, it } from 'vitest'
import { assessFalsifiability, buildExperimentPlan, hypothesisExperimentCapability } from './hypothesisExperiment'
import type { CapabilityContext, CapabilityOutcome } from '../capability'

const context: CapabilityContext = {
  mode: 'work',
  profile: 'business_operator',
  requestText: 'test our onboarding hypothesis',
  now: 1_700_000_000_000
}

function run(input: unknown, overrides: Partial<CapabilityContext> = {}): CapabilityOutcome {
  return hypothesisExperimentCapability.run({ ...context, ...overrides }, input) as CapabilityOutcome
}

describe('feat-hypothesis-experiment', () => {
  it('turns a falsifiable belief with thresholds into a labelled plan', () => {
    const result = buildExperimentPlan({
      belief: 'Our new onboarding email will increase trial conversion',
      metric: 'trial_conversion_rate',
      baseline: 0.12,
      successThreshold: 0.15,
      failureThreshold: 0.12,
      test: 'send the variant to 50% of new signups for 14 days',
      timeframeDays: 14
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.plan.direction).toBe('higher')
    expect(result.plan.hypothesis.basis).toBe('assumption')
    expect(result.plan.prediction.basis).toBe('forecast')
    expect(result.plan.prediction.value).toContain('trial_conversion_rate')
    expect(result.plan.prediction.value).toContain('14 days')
    expect(result.plan.successMetric.value).toEqual({
      name: 'trial_conversion_rate',
      baseline: 0.12,
      successThreshold: 0.15,
      failureThreshold: 0.12
    })
    expect(result.plan.decisionRule.value.adopt).toBe('trial_conversion_rate >= 0.15')
    expect(result.plan.decisionRule.value.drop).toBe('trial_conversion_rate <= 0.12')
    expect(result.plan.outcomeGuarantee).toBe('none')
  })

  it('handles a lower-is-better metric with inverted decision sides', () => {
    const result = buildExperimentPlan({
      belief: 'A shorter support script will reduce refund rate',
      metric: 'refund_rate',
      baseline: 0.05,
      successThreshold: 0.03,
      failureThreshold: 0.05
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.plan.direction).toBe('lower')
    expect(result.plan.decisionRule.value.adopt).toBe('refund_rate <= 0.03')
    expect(result.plan.decisionRule.value.drop).toBe('refund_rate >= 0.05')
  })

  it('refuses an unfalsifiable belief', () => {
    const result = buildExperimentPlan({ belief: 'Our product is amazing and everyone will love it' })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.reasons.join(' ')).toMatch(/observable outcome|could fail/)
  })

  it('refuses a claim that rules out failure by construction', () => {
    expect(assessFalsifiability('This launch cannot fail', 'revenue').falsifiable).toBe(false)
  })

  it('refuses invalid input shapes', () => {
    expect(buildExperimentPlan(null).ok).toBe(false)
    expect(buildExperimentPlan({}).ok).toBe(false)
    expect(buildExperimentPlan({ belief: 42 }).ok).toBe(false)
    expect(buildExperimentPlan({ belief: 'Revenue will increase', successThreshold: 'high' }).ok).toBe(false)
    expect(buildExperimentPlan({ belief: 'Revenue will increase', timeframeDays: -1 }).ok).toBe(false)
  })

  it('refuses thresholds on the wrong side of the predicted direction', () => {
    const result = buildExperimentPlan({
      belief: 'Revenue will increase',
      successThreshold: 0.1,
      failureThreshold: 0.2
    })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.reasons.join(' ')).toMatch(/successThreshold must be above/)
  })

  it('leaves the decision rule blocked instead of inventing a missing threshold', () => {
    const result = buildExperimentPlan({ belief: 'Revenue will increase', metric: 'revenue' })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.plan.decisionRule.value.adopt).toMatch(/Not available/)
    expect(result.plan.decisionRule.value.rule).toMatch(/No threshold is invented/)
    expect(result.plan.warnings.join(' ')).toMatch(/threshold is missing/)
    expect(result.plan.prediction.basis).toBe('forecast')
  })

  it('runs the capability with verification checks and an injected clock', () => {
    const outcome = run({
      belief: 'Cutting onboarding steps will improve activation',
      metric: 'activation_rate',
      successThreshold: 0.4,
      failureThreshold: 0.3
    })
    expect(outcome.ok).toBe(true)
    expect(outcome.outputs.createdAt).toBe(new Date(context.now).toISOString())
    expect(outcome.verification.find((entry) => entry.check === 'claim-falsifiable')?.ok).toBe(true)
    expect(outcome.verification.find((entry) => entry.check === 'prediction-is-forecast')?.ok).toBe(true)
    expect(outcome.verification.find((entry) => entry.check === 'no-guaranteed-outcome')?.ok).toBe(true)
  })

  it('fails closed outside the work mode', () => {
    const outcome = run({ belief: 'Revenue will increase' }, { mode: 'personal' })
    expect(outcome.ok).toBe(false)
    expect(outcome.verification[0]).toMatchObject({ check: 'mode-supported', ok: false })
  })

  it('declares its research provenance and implementation type', () => {
    expect(hypothesisExperimentCapability.id).toBe('feat-hypothesis-experiment')
    expect(hypothesisExperimentCapability.researchId).toBe('ev-scientific-entrepreneurial-decision-making')
    expect(hypothesisExperimentCapability.implementationType).toBe('workflow-orchestration')
    expect(hypothesisExperimentCapability.validationTests.length).toBeGreaterThan(0)
  })
})
