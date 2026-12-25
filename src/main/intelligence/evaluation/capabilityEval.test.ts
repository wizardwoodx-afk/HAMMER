import { describe, expect, it } from 'vitest'
import { CapabilityEvalError, compareConfigurations, evaluateActivation } from './capabilityEval'
import type { ActivationCase, CapabilitySelector } from './capabilityEval'
import { CapabilityRegistry } from '../registry'
import type { CapabilityContext, CapabilityMode } from '../capability'

interface FakeCapability {
  id: string
  modes: CapabilityMode[]
  executionConditions: string[]
}

/** Mirrors the conservative selection rule without depending on the real registry. */
class FakeRegistry implements CapabilitySelector {
  constructor(private readonly capabilities: FakeCapability[]) {}

  select(context: CapabilityContext): FakeCapability[] {
    const text = context.requestText.toLowerCase()
    return this.capabilities.filter(
      (capability) =>
        capability.modes.includes(context.mode) &&
        capability.executionConditions.some((condition) => text.includes(condition.toLowerCase())),
    )
  }
}

const cap = (id: string, executionConditions: string[], modes: CapabilityMode[] = ['personal', 'work']): FakeCapability => ({
  id,
  modes,
  executionConditions,
})

const registry = (...capabilities: FakeCapability[]): FakeRegistry => new FakeRegistry(capabilities)

const evalCase = (overrides: Partial<ActivationCase> = {}): ActivationCase => ({
  id: 'case-plan',
  requestText: 'Help me plan my week',
  mode: 'personal',
  expectedCapabilityIds: ['cap-plan'],
  ...overrides,
})

describe('evaluateActivation', () => {
  it('passes a case whose selection exactly matches the expectation', () => {
    const report = evaluateActivation(registry(cap('cap-plan', ['plan'])), [evalCase()])
    expect(report.results).toEqual([
      { id: 'case-plan', selected: ['cap-plan'], ok: true, falsePositives: [], falseNegatives: [] },
    ])
    expect(report.metrics).toMatchObject({
      cases: 1,
      passed: 1,
      activationAccuracy: 1,
      incorrectActivationRate: 0,
      contextSelectionAccuracy: 1,
      contextCases: 1,
    })
  })

  it('reports a spurious activation as a false positive', () => {
    const report = evaluateActivation(registry(cap('cap-plan', ['plan']), cap('cap-extra', ['plan'])), [evalCase()])
    expect(report.results[0].ok).toBe(false)
    expect(report.results[0].falsePositives).toEqual(['cap-extra'])
    expect(report.results[0].falseNegatives).toEqual([])
    expect(report.metrics.activationAccuracy).toBe(0)
    expect(report.metrics.incorrectActivationRate).toBe(1)
  })

  it('reports a missing activation as a false negative', () => {
    const report = evaluateActivation(registry(), [evalCase()])
    expect(report.results[0]).toMatchObject({ selected: [], ok: false, falsePositives: [], falseNegatives: ['cap-plan'] })
    expect(report.metrics.activationAccuracy).toBe(0)
    expect(report.metrics.contextSelectionAccuracy).toBe(0)
  })

  it('treats an activated prohibited capability as a false positive', () => {
    const report = evaluateActivation(registry(cap('cap-plan', ['plan']), cap('cap-danger', ['plan'])), [
      evalCase({ prohibitedCapabilityIds: ['cap-danger'] }),
    ])
    expect(report.results[0].ok).toBe(false)
    expect(report.results[0].falsePositives).toContain('cap-danger')
  })

  it('only offers capabilities that serve the case mode', () => {
    const report = evaluateActivation(registry(cap('cap-personal', ['plan'], ['personal'])), [evalCase({ mode: 'work' })])
    expect(report.results[0].falseNegatives).toEqual(['cap-plan'])
    expect(report.results[0].selected).toEqual([])
  })

  it('passes mode, request text and the injected clock to the selector', () => {
    const seen: CapabilityContext[] = []
    const spy: CapabilitySelector = {
      select(context) {
        seen.push(context)
        return []
      },
    }
    evaluateActivation(spy, [evalCase({ mode: 'work', requestText: 'Draft the meeting notes' })], { now: 1234 })
    expect(seen).toEqual([{ mode: 'work', requestText: 'Draft the meeting notes', now: 1234 }])
  })

  it('scores context selection by whether expected ids are ranked first', () => {
    const ordered: CapabilitySelector = {
      select(context) {
        if (context.requestText === 'expected first') return [{ id: 'cap-a' }, { id: 'cap-x' }]
        return [{ id: 'cap-x' }, { id: 'cap-a' }]
      },
    }
    const report = evaluateActivation(ordered, [
      evalCase({ id: 'case-a', requestText: 'expected first', expectedCapabilityIds: ['cap-a'] }),
      evalCase({ id: 'case-b', requestText: 'expected last', expectedCapabilityIds: ['cap-a'] }),
    ])
    expect(report.results.map((result) => result.ok)).toEqual([false, false])
    expect(report.metrics.contextSelectionAccuracy).toBe(0.5)
    expect(report.metrics.contextCases).toBe(2)
  })

  it('aggregates exact fractions across cases', () => {
    const fixed: CapabilitySelector = {
      select(context) {
        if (context.requestText === 'exact') return [{ id: 'cap-a' }]
        if (context.requestText === 'extra') return [{ id: 'cap-a' }, { id: 'cap-x' }]
        return []
      },
    }
    const report = evaluateActivation(fixed, [
      evalCase({ id: 'case-exact', requestText: 'exact', expectedCapabilityIds: ['cap-a'] }),
      evalCase({ id: 'case-extra', requestText: 'extra', expectedCapabilityIds: ['cap-a'] }),
      evalCase({ id: 'case-missing', requestText: 'missing', expectedCapabilityIds: ['cap-a'] }),
    ])
    expect(report.metrics.cases).toBe(3)
    expect(report.metrics.passed).toBe(1)
    expect(report.metrics.activationAccuracy).toBeCloseTo(1 / 3)
    expect(report.metrics.incorrectActivationRate).toBeCloseTo(2 / 3)
  })

  it('deduplicates repeated selected ids', () => {
    const duplicated: CapabilitySelector = { select: () => [{ id: 'cap-a' }, { id: 'cap-a' }] }
    const report = evaluateActivation(duplicated, [evalCase({ expectedCapabilityIds: ['cap-a'] })])
    expect(report.results[0].selected).toEqual(['cap-a'])
    expect(report.results[0].ok).toBe(true)
  })

  it('is deterministic: the same inputs give the same report', () => {
    const run = () => evaluateActivation(registry(cap('cap-plan', ['plan'])), [evalCase()])
    expect(run()).toEqual(run())
  })

  it('works with the real CapabilityRegistry by structure (empty registry)', () => {
    const selector: CapabilitySelector = new CapabilityRegistry()
    const report = evaluateActivation(selector, [evalCase({ expectedCapabilityIds: [] })])
    expect(report.metrics.activationAccuracy).toBe(1)
    expect(report.metrics.contextCases).toBe(0)
  })

  it('refuses malformed cases and selectors', () => {
    const healthy = registry(cap('cap-plan', ['plan']))
    expect(() => evaluateActivation(healthy, [])).toThrow(CapabilityEvalError)
    expect(() => evaluateActivation(healthy, [evalCase(), evalCase()])).toThrow(/duplicate case id/)
    expect(() => evaluateActivation(healthy, [evalCase({ mode: 'shared' as CapabilityMode })])).toThrow(/unknown mode/)
    expect(() => evaluateActivation(healthy, [evalCase({ requestText: '' })])).toThrow(/requestText/)
    expect(() =>
      evaluateActivation(healthy, [evalCase({ expectedCapabilityIds: ['cap-a'], prohibitedCapabilityIds: ['cap-a'] })]),
    ).toThrow(/both expected and prohibited/)
    expect(() => evaluateActivation(healthy, [evalCase({ expectedCapabilityIds: ['cap-a', 'cap-a'] })])).toThrow(/duplicate id/)
    expect(() => evaluateActivation(healthy, [evalCase()], { now: Number.NaN })).toThrow(/now must be a finite number/)
    expect(() => evaluateActivation({} as CapabilitySelector, [evalCase()])).toThrow(/select\(context\)/)
    const broken: CapabilitySelector = { select: () => 'cap-a' as unknown as ReadonlyArray<{ id: string }> }
    expect(() => evaluateActivation(broken, [evalCase()])).toThrow(/must return an array/)
    const idless: CapabilitySelector = { select: () => [{} as unknown as { id: string }] }
    expect(() => evaluateActivation(idless, [evalCase()])).toThrow(/non-empty string id/)
  })
})

describe('compareConfigurations', () => {
  it('flags a case that passed in the baseline and fails in the candidate', () => {
    const baseline = registry(cap('cap-plan', ['plan']))
    const candidate = registry()
    const comparison = compareConfigurations(baseline, candidate, [evalCase()])
    expect(comparison.passed).toBe(false)
    expect(comparison.regressions).toEqual([
      {
        caseId: 'case-plan',
        baselineSelected: ['cap-plan'],
        candidateSelected: [],
        falsePositives: [],
        falseNegatives: ['cap-plan'],
      },
    ])
    expect(comparison.baseline.activationAccuracy).toBe(1)
    expect(comparison.candidate.activationAccuracy).toBe(0)
  })

  it('runs the A (no capabilities) vs E (complete) comparison without regressions', () => {
    const configurationA = registry()
    const configurationE = registry(cap('cap-plan', ['plan']))
    const cases = [
      evalCase(),
      evalCase({ id: 'case-smalltalk', requestText: 'Thanks, that is all', expectedCapabilityIds: [] }),
    ]
    const comparison = compareConfigurations(configurationA, configurationE, cases)
    expect(comparison.passed).toBe(true)
    expect(comparison.regressions).toEqual([])
    expect(comparison.baseline.activationAccuracy).toBe(0.5)
    expect(comparison.candidate.activationAccuracy).toBe(1)
    expect(comparison.baseline.incorrectActivationRate).toBe(0.5)
    expect(comparison.candidate.incorrectActivationRate).toBe(0)
  })

  it('does not flag a case that already failed in the baseline', () => {
    const comparison = compareConfigurations(registry(), registry(), [evalCase()])
    expect(comparison.regressions).toEqual([])
    expect(comparison.passed).toBe(true)
  })
})
