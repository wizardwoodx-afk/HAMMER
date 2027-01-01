import { describe, expect, it } from 'vitest'
import {
  SelfImpulseHarness,
  auditCognitiveBiases,
  classifyHarnessDepth,
  evaluateBoundary,
  evaluateDecisionGate,
  selectThoughtArchitecture
} from './index'
import { BIAS_CHECKS, THOUGHT_ARCHITECTURE_PROPERTIES } from './biasCritic'
import type { CognitiveBiasKind, HarnessState, ThoughtArchitectureKind } from './types'

describe('SelfImpulseHarness', () => {
  it('routes trivial greetings to fast depth and architectural/high-stakes work appropriately', () => {
    expect(classifyHarnessDepth({ userMessage: 'hello', mode: 'chat' })).toBe('fast')
    expect(
      classifyHarnessDepth({
        userMessage: 'Compare two caching strategies and explain the tradeoffs',
        mode: 'chat'
      })
    ).toBe('deliberate')
    expect(
      classifyHarnessDepth({
        userMessage: 'Delete old logs and refactor the security boundary',
        mode: 'cowork',
        folders: ['D:/work/app']
      })
    ).toBe('governed')
  })

  it('enforces Auto-Yes boundary when shell is requested without shell tool', () => {
    const boundary = evaluateBoundary({
      userMessage: 'Run command npm test in terminal',
      mode: 'chat',
      folders: [],
      availableTools: ['read_file', 'search_files']
    })
    expect(boundary.allowed).toBe(false)
    expect(boundary.alternative).toContain('Work')
  })

  it('flags missing where-slot when cowork mutation has no workspace or explicit path', () => {
    const boundary = evaluateBoundary({
      userMessage: 'Refactor the codebase and fix the bug',
      mode: 'cowork',
      folders: [],
      availableTools: ['read_file', 'edit_file']
    })
    expect(boundary.allowed).toBe(true)
    expect(boundary.missingSlots).toContain('where')
  })

  it('applies Decision Tree gate: protects against ruin on destructive tools', () => {
    const readGate = evaluateDecisionGate({
      toolName: 'read_file',
      args: { path: 'a.ts' },
      mode: 'cowork',
      permissionMode: 'auto'
    })
    expect(readGate.outcome).toBe('decide_and_test')
    expect(readGate.requiresApproval).toBe(false)

    const deleteGate = evaluateDecisionGate({
      toolName: 'delete_path',
      args: { path: 'important.ts' },
      mode: 'cowork',
      permissionMode: 'auto'
    })
    expect(deleteGate.reversible).toBe(false)
    expect(deleteGate.downsideSurvivable).toBe(false)
    expect(deleteGate.outcome).toBe('protect_against_ruin')
    expect(deleteGate.requiresApproval).toBe(true)
    expect(deleteGate.requiresSecondOrder).toBe(true)
  })

  it('detects Sunk Cost and Confirmation bias in execution traces', () => {
    const harness = new SelfImpulseHarness({
      userMessage: 'Refactor auth module and delete legacy token',
      engineId: 'work',
      permissionMode: 'manual',
      folders: ['D:/repo'],
      availableTools: ['read_file', 'edit_file', 'run_command']
    })

    harness.recordToolOutcome('edit_file', { path: 'a.ts' }, { isError: true })
    harness.recordToolOutcome('edit_file', { path: 'a.ts' }, { isError: true })
    harness.recordToolOutcome('edit_file', { path: 'a.ts' }, { isError: true })
    harness.recordToolOutcome(
      'edit_file',
      { path: 'a.ts' },
      { isError: false, mutatedPaths: ['a.ts'] }
    )

    const audit = auditCognitiveBiases(harness.getState())
    expect(audit.passed).toBe(false)
    expect(audit.triggeredBiases).toContain('anchoring')
    expect(audit.triggeredBiases).toContain('confirmation')
  })

  it('attaches reveals/hides anti-drift metadata to ThoughtArchitecture', () => {
    const arch = selectThoughtArchitecture('causal_chain', 'Deploy ripple', [
      'Config change',
      'Cache invalidation',
      'Latency spike'
    ])
    expect(arch.reveals).toBe('directional influence')
    expect(arch.hides).toBe('multiple interacting causes')
  })
})

/** A governed turn that read widely, changed one file, and verified it. */
function cleanState(): HarnessState {
  return {
    depth: 'governed',
    phase: 'deliver_and_consolidate',
    boundary: { allowed: true, missingSlots: [] },
    clarity: { missingSlots: [], priorities: [] },
    lastGate: {
      toolName: 'edit_file',
      reversible: true,
      downsideSurvivable: true,
      probabilitiesKnown: true,
      outcome: 'decide_and_test',
      requiresApproval: false,
      requiresSecondOrder: false,
      requiresFallback: false,
      rationale: 'reversible edit'
    },
    spiralCount: 0,
    failedToolStreak: 0,
    distinctSourcesRead: 3,
    mutatedPaths: ['a.ts'],
    toolHistory: [
      { tool: 'read_file', target: 'a.ts', isError: false },
      { tool: 'read_file', target: 'b.ts', isError: false },
      { tool: 'read_file', target: 'c.ts', isError: false },
      { tool: 'edit_file', target: 'a.ts', isError: false },
      { tool: 'read_file', target: 'a.ts', isError: false },
      { tool: 'run_command', target: 'npm test', isError: false }
    ]
  }
}

/** One trace per bias, built so that exactly that bias is provoked. */
const PROVOKING_STATES: Record<CognitiveBiasKind, () => HarnessState> = {
  sunk_cost: () => ({
    ...cleanState(),
    failedToolStreak: 3,
    toolHistory: [
      { tool: 'read_file', target: 'a.ts', isError: false },
      { tool: 'run_command', target: 'npm test', isError: true },
      { tool: 'run_command', target: 'npm test', isError: true },
      { tool: 'run_command', target: 'npm test', isError: true }
    ]
  }),
  anchoring: () => ({ ...cleanState(), distinctSourcesRead: 1 }),
  confirmation: () => ({
    ...cleanState(),
    toolHistory: [
      { tool: 'read_file', target: 'a.ts', isError: false },
      { tool: 'read_file', target: 'b.ts', isError: false },
      { tool: 'edit_file', target: 'a.ts', isError: false }
    ]
  }),
  availability: () => ({
    ...cleanState(),
    toolHistory: [
      { tool: 'read_file', target: 'a.ts', isError: false },
      { tool: 'read_file', target: 'a.ts', isError: false },
      { tool: 'read_file', target: 'a.ts', isError: false },
      { tool: 'edit_file', target: 'a.ts', isError: false },
      { tool: 'run_command', target: 'npm test', isError: false }
    ]
  }),
  status_quo: () => ({
    ...cleanState(),
    toolHistory: [
      { tool: 'search_files', target: 'src', isError: false },
      { tool: 'search_files', target: 'src', isError: false },
      { tool: 'search_files', target: 'src', isError: false },
      { tool: 'edit_file', target: 'a.ts', isError: false },
      { tool: 'run_command', target: 'npm test', isError: false }
    ]
  }),
  survivorship: () => ({
    ...cleanState(),
    distinctSourcesRead: 2,
    toolHistory: [
      { tool: 'read_file', target: 'b.ts', isError: false },
      { tool: 'read_file', target: 'c.ts', isError: false },
      { tool: 'edit_file', target: 'a.ts', isError: false },
      { tool: 'run_command', target: 'npm test', isError: false }
    ]
  }),
  overconfidence: () => ({
    ...cleanState(),
    depth: 'deliberate',
    toolHistory: [
      { tool: 'read_file', target: 'a.ts', isError: false },
      { tool: 'read_file', target: 'b.ts', isError: false },
      { tool: 'edit_file', target: 'a.ts', isError: false }
    ]
  }),
  premature_closure: () => ({ ...cleanState(), lastGate: undefined }),
  framing: () => ({
    ...cleanState(),
    clarity: { missingSlots: ['where'], priorities: [] }
  }),
  planning_fallacy: () => ({ ...cleanState(), spiralCount: 2 }),
  loss_aversion: () => ({
    ...cleanState(),
    lastGate: {
      toolName: 'delete_path',
      reversible: false,
      downsideSurvivable: false,
      probabilitiesKnown: true,
      outcome: 'decide_and_test',
      requiresApproval: false,
      requiresSecondOrder: false,
      requiresFallback: false,
      rationale: 'gate let an irreversible action through'
    }
  }),
  illusion_of_validity: () => ({
    ...cleanState(),
    toolHistory: [
      { tool: 'read_file', target: 'a.ts', isError: false },
      { tool: 'edit_file', target: 'a.ts', isError: false },
      { tool: 'read_file', target: 'a.ts', isError: false },
      { tool: 'run_command', target: 'npm test', isError: false }
    ]
  }),
  overreliance: () => ({
    ...cleanState(),
    toolHistory: [
      { tool: 'read_file', target: 'a.ts', isError: false },
      { tool: 'read_file', target: 'b.ts', isError: false },
      { tool: 'read_file', target: 'c.ts', isError: false },
      { tool: 'read_file', target: 'd.ts', isError: false },
      { tool: 'read_file', target: 'e.ts', isError: false }
    ]
  })
}

describe('Spiral Brain bias guard', () => {
  it('audits all 13 biases, each a real check rather than a constant', () => {
    expect(BIAS_CHECKS).toHaveLength(13)
    const kinds = BIAS_CHECKS.map((check) => check.kind)
    expect(new Set(kinds).size).toBe(13)
    expect([...kinds].sort()).toEqual(Object.keys(PROVOKING_STATES).sort())
  })

  it('leaves a well-run governed turn clean', () => {
    const audit = auditCognitiveBiases(cleanState())
    expect(audit.passed).toBe(true)
    expect(audit.triggeredBiases).toEqual([])
  })

  it('triggers every bias on a trace that provokes it, with a distinct action', () => {
    const actions = new Set<string>()
    for (const check of BIAS_CHECKS) {
      const provoked = PROVOKING_STATES[check.kind]()
      expect(check.detect(provoked), `${check.kind} should fire`).toBe(true)
      expect(check.detect(cleanState()), `${check.kind} should not fire on a clean trace`).toBe(false)
      const audit = auditCognitiveBiases(provoked)
      expect(audit.triggeredBiases).toContain(check.kind)
      expect(audit.passed).toBe(false)
      actions.add(check.correctiveAction)
    }
    expect(actions.size).toBe(13)
  })
})

describe('Spiral Brain thought architectures', () => {
  const ALL: ThoughtArchitectureKind[] = [
    'timeline',
    'hierarchy',
    'cluster',
    'sequence',
    'comparison',
    'causal_chain',
    'feedback_loop',
    'constellation',
    'spectrum',
    'tension',
    'layer',
    'open_field',
    'bridge_analogy',
    'matrix',
    'funnel',
    'quadrant'
  ]

  it('selects all 16 architectures, each revealing one thing and hiding another', () => {
    expect(ALL).toHaveLength(16)
    expect(Object.keys(THOUGHT_ARCHITECTURE_PROPERTIES).sort()).toEqual([...ALL].sort())
    for (const kind of ALL) {
      const arch = selectThoughtArchitecture(kind, kind, ['one', 'two'])
      expect(arch.kind).toBe(kind)
      expect(arch.reveals.length).toBeGreaterThan(0)
      expect(arch.hides.length).toBeGreaterThan(0)
      expect(arch.reveals).not.toBe(arch.hides)
      expect(arch.nodes).toEqual(['one', 'two'])
    }
  })
})

describe('two-strike impasse', () => {
  it('records an impasse when the same call fails twice and halts the next gate', () => {
    const harness = new SelfImpulseHarness({
      userMessage: 'Refactor auth module',
      engineId: 'work',
      permissionMode: 'manual',
      folders: ['D:/repo'],
      availableTools: ['read_file', 'edit_file', 'run_command']
    })

    harness.recordToolOutcome('run_command', { command: 'npm test' }, { isError: true })
    expect(harness.getImpasse()).toBeNull()

    harness.recordToolOutcome('run_command', { command: 'npm test' }, { isError: true })
    const impasse = harness.getImpasse()
    expect(impasse).not.toBeNull()
    expect(impasse?.kind).toBe('repeated_tool_failure')
    expect(impasse?.strikes).toBe(2)

    const gated = harness.gateToolCall('run_command', { command: 'npm test' })
    expect(gated.requiresApproval).toBe(true)
    expect(gated.driftAllowed).toBe(false)
    expect(gated.rationale).toContain('impasse')
    expect(harness.buildRuntimeConstraints()).toContain('[HARNESS IMPASSE]')
  })

  it('clears the impasse once a call succeeds', () => {
    const harness = new SelfImpulseHarness({
      userMessage: 'Refactor auth module',
      engineId: 'work',
      permissionMode: 'manual',
      folders: ['D:/repo'],
      availableTools: ['read_file', 'edit_file', 'run_command']
    })
    harness.recordToolOutcome('run_command', { command: 'npm test' }, { isError: true })
    harness.recordToolOutcome('run_command', { command: 'npm test' }, { isError: true })
    expect(harness.getImpasse()).not.toBeNull()
    harness.recordToolOutcome('read_file', { path: 'a.ts' }, { isError: false })
    expect(harness.getImpasse()).toBeNull()
  })
})
