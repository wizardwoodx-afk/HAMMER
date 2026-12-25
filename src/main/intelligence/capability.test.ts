import { describe, expect, it } from 'vitest'
import { CapabilityRegistry, CapabilityRegistryError } from './index'
import type { ExecutableCapability } from './index'

const capability = (overrides: Partial<ExecutableCapability> = {}): ExecutableCapability => ({
  id: 'feat-autonomy-hint',
  researchId: 'ev-sdt-2000',
  capability: 'Offer choices instead of commands during a decision',
  implementationType: 'decision-engine',
  modes: ['personal', 'work'],
  executionConditions: ['choose', 'decide'],
  requiredInputs: ['request'],
  expectedOutputs: ['hint'],
  validationTests: ['a command is converted to a choice'],
  limitations: [],
  run: () => ({ ok: true, outputs: {}, rationale: 'test', verification: [] }),
  ...overrides,
})

describe('CapabilityRegistry', () => {
  it('registers and exposes provenance', () => {
    const registry = new CapabilityRegistry()
    registry.register(capability())
    expect(registry.provenance()).toEqual([{ capabilityId: 'feat-autonomy-hint', researchId: 'ev-sdt-2000', implementationType: 'decision-engine' }])
  })

  it('refuses duplicates, bad ids, missing provenance and untested capabilities', () => {
    const registry = new CapabilityRegistry()
    registry.register(capability())
    expect(() => registry.register(capability())).toThrow(CapabilityRegistryError)
    expect(() => registry.register(capability({ id: 'autonomy' }))).toThrow(/Invalid capability id/)
    expect(() => registry.register(capability({ id: 'feat-two', researchId: 'paper' }))).toThrow(/no research provenance/)
    expect(() => registry.register(capability({ id: 'feat-three', validationTests: [] }))).toThrow(/no validation tests/)
  })

  it('selects only when an execution condition appears in the request', () => {
    const registry = new CapabilityRegistry()
    registry.register(capability())
    const base = { mode: 'personal' as const, now: 1_700_000_000_000 }
    expect(registry.select({ ...base, requestText: 'Help me decide between two jobs' }).map((c) => c.id)).toEqual(['feat-autonomy-hint'])
    expect(registry.select({ ...base, requestText: 'Summarize this file' })).toEqual([])
  })
})
