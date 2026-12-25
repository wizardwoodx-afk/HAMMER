/**
 * Production Policy Gateway wiring regression: the credential-material
 * rule carries blockedPatterns (a veto — deny on hit) so its own effect
 * must be 'allow'. With effect 'deny' wired here, EVERY outbound-shaped
 * tool call was denied regardless of content (found by the agent-core
 * audit against this exact singleton).
 *
 * Cost-guard ceilings: the engine's declared limits are the run's real
 * ceilings. Personal (120 steps, $50) stops at 120; work (200, no spend
 * ceiling) is not held to the personal number; the absolute 512 backstop
 * survives; and an unavailable engine fails closed to the conservative
 * defaults instead of running unlimited.
 */
import { describe, expect, it } from 'vitest'
import { resolveEngine } from '@shared/engines'
import {
  ABSOLUTE_RUN_STEP_CEILING,
  costGuardForRun,
  costGuardLimitsForEngine,
  policyGateway
} from './agentSystems'

describe('production Policy Gateway wiring', () => {
  it('allows clean outbound-shaped calls', () => {
    expect(policyGateway.evaluate({ tool: 'web_fetch', args: { url: 'https://example.com/' } }).verdict).toBe('allow')
    expect(policyGateway.evaluate({ tool: 'web_search', args: { query: 'hello' } }).verdict).toBe('allow')
    expect(policyGateway.evaluate({ tool: 'run_command', args: { command: 'npm test' } }).verdict).toBe('allow')
    expect(policyGateway.evaluate({ tool: 'browser_open', args: { url: 'https://example.com' } }).verdict).toBe('allow')
  })

  it('denies sk-style credential material in outbound arguments via the veto', () => {
    const decision = policyGateway.evaluate({
      tool: 'web_fetch',
      args: { url: 'https://example.com/?key=sk-abcdefghijklmnop1234' }
    })
    expect(decision.verdict).toBe('deny')
    expect(decision.ruleId).toBe('deny-credential-material')
  })

  it('denies credential-shaped JSON fields in outbound arguments via the veto', () => {
    const fielded = policyGateway.evaluate({
      tool: 'send_message',
      args: { apiKey: 'supersecretvalue' }
    })
    expect(fielded.verdict).toBe('deny')
    expect(fielded.ruleId).toBe('deny-credential-material')
  })

  it('keeps credential-handling tools exempt by design', () => {
    const decision = policyGateway.evaluate({
      tool: 'credential_proxy',
      args: { secretValue: 'sk-abcdefghijklmnop1234' }
    })
    expect(decision.verdict).toBe('allow')
    expect(decision.ruleId).toBe('allow-credential-tools')
  })

  it('allows ordinary non-outbound tools by default', () => {
    expect(policyGateway.evaluate({ tool: 'read_file', args: { path: 'a.txt' } }).verdict).toBe('allow')
  })
})

describe('per-run cost guard ceilings follow the engine', () => {
  it('applies the personal engine ceilings: 120 steps and $50', () => {
    const guard = costGuardForRun('run:test-personal-limits', resolveEngine('personal').limits)
    expect(guard.snapshot().limits).toMatchObject({ maxSteps: 120, maxCostUsd: 50 })
  })

  it('stops a personal-engine run at 120 steps with the typed reason', () => {
    const guard = costGuardForRun('run:test-personal-steps', resolveEngine('personal').limits)
    for (let step = 1; step <= 120; step += 1) {
      expect(guard.observe({}).allowed).toBe(true)
    }
    const breach = guard.observe({})
    expect(breach.allowed).toBe(false)
    expect(breach.breach).toBe('steps')
    expect(breach.reason).toContain('maxSteps 120')
  })

  it('halts a $50 spend breach with the typed cost reason', () => {
    const guard = costGuardForRun('run:test-personal-spend', resolveEngine('personal').limits)
    // Landing exactly on the ceiling is still allowed; exceeding it halts.
    expect(guard.observe({ costUsd: 50 }).allowed).toBe(true)
    const breach = guard.observe({ costUsd: 0.01 })
    expect(breach.allowed).toBe(false)
    expect(breach.breach).toBe('cost')
    expect(breach.reason).toContain('maxCostUsd 50')
  })

  it('does not cap a work-engine run at the personal 120 steps', () => {
    const work = resolveEngine('work')
    const guard = costGuardForRun('run:test-work-limits', work.limits)
    expect(guard.snapshot().limits.maxSteps).toBe(work.limits.maxStepsPerTask)
    expect(guard.snapshot().limits.maxSteps).toBe(200)
    for (let step = 1; step <= 121; step += 1) {
      expect(guard.observe({}).allowed).toBe(true)
    }
  })

  it('keeps the 512 absolute cap as the backstop when an engine declares more', () => {
    expect(costGuardLimitsForEngine({ maxStepsPerTask: 10_000, maxSpendPerTaskUsd: null }).maxSteps).toBe(
      ABSOLUTE_RUN_STEP_CEILING
    )
    expect(
      costGuardForRun('run:test-huge-engine', { maxStepsPerTask: 10_000, maxSpendPerTaskUsd: null })
        .snapshot().limits.maxSteps
    ).toBe(512)
  })

  it('fails closed to the conservative defaults when the engine limits are unavailable', () => {
    const limits = costGuardLimitsForEngine(undefined)
    expect(limits.maxSteps).toBe(ABSOLUTE_RUN_STEP_CEILING)
    // No spend ceiling is invented, and none is removed: the guard's own
    // default backstop stays in force.
    expect(limits.maxCostUsd).toBeUndefined()
    expect(costGuardForRun('run:test-unavailable').snapshot().limits).toMatchObject({
      maxSteps: 512,
      maxCostUsd: 25
    })
  })
})
