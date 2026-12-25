import { describe, expect, it } from 'vitest'
import { CapabilityRegistry } from './registry'
import { buildIntelligenceRegistry, capabilityProvenance, selectCapabilities } from './capabilities'
import { compareConfigurations, evaluateActivation } from './evaluation/capabilityEval'
import type { ActivationCase } from './evaluation/capabilityEval'
import { personalCapabilities } from './personal'
import { workCapabilities } from './work'

describe('assembled intelligence registry', () => {
  it('registers every personal and work capability exactly once with provenance', () => {
    const registry = buildIntelligenceRegistry()
    expect(registry.list()).toHaveLength(personalCapabilities.length + workCapabilities.length)
    expect(personalCapabilities.length).toBe(5)
    expect(workCapabilities.length).toBe(5)
    for (const entry of capabilityProvenance()) {
      expect(entry.researchId).toMatch(/^ev-/)
    }
  })

  it('keeps engine modes apart', () => {
    const personalOnly = personalCapabilities.find((c) => c.modes.length === 1 && c.modes[0] === 'personal')
    const workOnly = workCapabilities.find((c) => c.modes.length === 1 && c.modes[0] === 'work')
    if (personalOnly) expect(selectCapabilities({ mode: 'work', now: 0, requestText: personalOnly.executionConditions[0] }).map((c) => c.id)).not.toContain(personalOnly.id)
    if (workOnly) expect(selectCapabilities({ mode: 'personal', now: 0, requestText: workOnly.executionConditions[0] }).map((c) => c.id)).not.toContain(workOnly.id)
  })

  it('does not activate anything for an unrelated request', () => {
    expect(selectCapabilities({ mode: 'personal', now: 0, requestText: 'hello there' })).toEqual([])
  })
})

describe('A vs E on the real capability set', () => {
  const cases: ActivationCase[] = [...personalCapabilities, ...workCapabilities].map((capability) => ({
    id: `case-${capability.id}`,
    requestText: `Please help me with this: ${capability.executionConditions[0]}`,
    mode: capability.modes[0],
    expectedCapabilityIds: [capability.id],
  }))

  it('baseline (A, empty registry) finds nothing and the complete runtime (E) finds each capability', () => {
    const baseline = new CapabilityRegistry()
    const candidate = buildIntelligenceRegistry()
    const comparison = compareConfigurations(baseline, candidate, cases)
    expect(comparison.baseline.activationAccuracy).toBe(0)
    expect(comparison.candidate.activationAccuracy).toBeGreaterThan(comparison.baseline.activationAccuracy)
    expect(comparison.regressions).toEqual([])
    expect(comparison.passed).toBe(true)
  })

  it('reports selection accuracy and no incorrect activations on the real set', () => {
    const { metrics } = evaluateActivation(buildIntelligenceRegistry(), cases)
    expect(metrics.incorrectActivationRate).toBe(0)
    expect(metrics.contextSelectionAccuracy).toBe(1)
  })
})
