/**
 * RSIRALS ↔ proactive bridge contract.
 *
 * Direction 1: RSIRALS facts map onto the collector's saturating signals and
 * reach the heartbeat through the `rsirals` port (a watch fires on them).
 * Direction 2: a proactive initiative dispatches exactly one RSIRALS loop
 * through the initiative ledger - refused while the master pause is on,
 * fenced by the daily budget, and never reaching the L4 port without a human
 * approval.
 *
 * Every test runs against a fake clock and a temp state file; the RSIRALS
 * loops are recorded fakes, so no engine, profile, Electron or network is
 * needed.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  ProactiveLoop,
  ProactiveStateFile,
  SignalCollector,
  type ClockPort,
  type ProactiveLoopPorts,
  type RsiralsFacts,
  type SubmissionInput
} from './proactiveLoop'
import {
  DEFAULT_RSIRALS_TRIGGER_BUDGET_MICROS,
  RSIRALS_TRIGGER_SIGNAL,
  RsiralsProactiveBridge,
  factsFromSnapshot,
  triggerKindOf,
  type EvolutionProposalPort,
  type ReflectionCyclePort,
  type RsiralsEvolutionInput,
  type RsiralsReflectionInput
} from './rsiralsProactive'
import {
  createL1ReflectionPort,
  createL4EvolutionPort,
  l1EpisodeFromOutcome,
  proactiveApprovalGate,
  runtimeAuditEventForL4,
  rsiralsBindingPaths,
  type RsiralsOutcomeEpisode
} from './rsiralsEngineBindings'
import {
  HumanApprovalGate,
  TamperEvidentLog,
  parseL4Config,
  type TamperEvidentEntry
} from '../selfimpulse/rsirals/src/l4/index.js'
import { JsonlEpisodeStore } from '../selfimpulse/rsirals/src/l1/index.js'
import { readFile } from 'node:fs/promises'

const T0 = '2026-12-16T12:00:00.000Z' // a Wednesday

/* ── Harness ────────────────────────────────────────────────────────────── */

interface TestClock extends ClockPort {
  advance(ms: number): void
}

function makeClock(start = T0): TestClock {
  let at = Date.parse(start)
  return {
    now: () => new Date(at),
    nowIso: () => new Date(at).toISOString(),
    advance: (ms) => {
      at += ms
    }
  }
}

const dirs: string[] = []

function freshDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'si-rsirals-proactive-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const ZERO_FACTS: RsiralsFacts = {
  skillLibraryGrowth: 0,
  pendingProposals: 0,
  oldestProposalHours: 0,
  regressionFailures: 0,
  reflectionBacklog: 0
}

interface Harness {
  loop: ProactiveLoop
  bridge: RsiralsProactiveBridge
  clock: TestClock
  stateFile: ProactiveStateFile
  submissions: SubmissionInput[]
  reflections: RsiralsReflectionInput[]
  evolutions: RsiralsEvolutionInput[]
  ports: ProactiveLoopPorts
  setFacts(facts: RsiralsFacts): void
  failReflect(error: Error): void
}

function makeHarness(
  options: {
    dailyCapMicros?: number
    facts?: RsiralsFacts
    withRsiralsPort?: boolean
    reflectPort?: ReflectionCyclePort
    evolvePort?: EvolutionProposalPort
  } = {}
): Harness {
  const clock = makeClock()
  const stateFile = new ProactiveStateFile(join(freshDir(), 'state.json'), options.dailyCapMicros)
  const submissions: SubmissionInput[] = []
  const ports: ProactiveLoopPorts = {
    tasks: async () => [],
    goals: async () => [],
    responsibilities: async () => [],
    inbox: async () => [],
    budget: async () => ({ spentMicros: 0, capMicros: 10_000_000 }),
    submit: async (input) => {
      submissions.push(input)
      return { deliveryId: 'dlx_test' }
    },
    clock
  }
  const loop = new ProactiveLoop({
    ports,
    stateFile,
    dailyCapMicros: options.dailyCapMicros
  })

  let facts = options.facts ?? ZERO_FACTS
  const reflections: RsiralsReflectionInput[] = []
  const evolutions: RsiralsEvolutionInput[] = []
  let reflectError: Error | null = null
  const bridge = new RsiralsProactiveBridge({
    initiatives: loop.initiatives,
    paused: () => loop.paused(),
    facts: async () => facts,
    reflect: options.reflectPort ?? {
      run: async (input) => {
        if (reflectError) throw reflectError
        reflections.push(input)
        return { summary: 'reflection wave ran' }
      }
    },
    evolve: options.evolvePort ?? {
      open: async (input) => {
        evolutions.push(input)
        return { summary: 'evolution proposal opened' }
      }
    }
  })
  if (options.withRsiralsPort) ports.rsirals = () => bridge.facts()

  return {
    loop,
    bridge,
    clock,
    stateFile,
    submissions,
    reflections,
    evolutions,
    ports,
    setFacts: (next) => {
      facts = next
    },
    failReflect: (error) => {
      reflectError = error
    }
  }
}

/* ── Direction 1: RSIRALS as a signal source ───────────────────────────── */

describe('RSIRALS signal mapping', () => {
  const collector = new SignalCollector()
  const now = () => new Date(T0)

  it('a healthy substrate produces no signals', () => {
    expect(collector.fromRsirals(ZERO_FACTS, now)).toEqual([])
  })

  it('skill-library pressure starts at 1 entry and saturates at the bar', () => {
    const small = collector.fromRsirals({ ...ZERO_FACTS, skillLibraryGrowth: 1 }, now)
    expect(small).toHaveLength(1)
    expect(small[0].kind).toBe('rsirals_skill_growth')
    expect(small[0].severity).toBeGreaterThan(0)
    expect(small[0].severity).toBeLessThan(1)
    const big = collector.fromRsirals({ ...ZERO_FACTS, skillLibraryGrowth: 100 }, now)
    expect(big[0].severity).toBe(1)
  })

  it('a pending proposal scores at least 0.6 and climbs with age and count', () => {
    const fresh = collector.fromRsirals({ ...ZERO_FACTS, pendingProposals: 1 }, now)
    expect(fresh[0].kind).toBe('rsirals_proposal_pending')
    expect(fresh[0].severity).toBeCloseTo(0.6, 5)

    const old = collector.fromRsirals(
      { ...ZERO_FACTS, pendingProposals: 1, oldestProposalHours: 48 },
      now
    )
    expect(old[0].severity).toBeCloseTo(0.8, 5)

    const many = collector.fromRsirals(
      { ...ZERO_FACTS, pendingProposals: 5, oldestProposalHours: 48 },
      now
    )
    expect(many[0].severity).toBe(1)
  })

  it('regression-gate failures saturate on their own curve', () => {
    const one = collector.fromRsirals({ ...ZERO_FACTS, regressionFailures: 1 }, now)
    expect(one[0].kind).toBe('rsirals_regression_failure')
    expect(one[0].severity).toBeGreaterThan(0)
    expect(one[0].severity).toBeLessThan(1)
    const three = collector.fromRsirals({ ...ZERO_FACTS, regressionFailures: 3 }, now)
    expect(three[0].severity).toBe(1)
  })

  it('the reflection backlog saturates at its bar', () => {
    const some = collector.fromRsirals({ ...ZERO_FACTS, reflectionBacklog: 5 }, now)
    expect(some[0].kind).toBe('rsirals_reflection_backlog')
    expect(some[0].severity).toBeGreaterThan(0)
    expect(some[0].severity).toBeLessThan(1)
    const full = collector.fromRsirals({ ...ZERO_FACTS, reflectionBacklog: 20 }, now)
    expect(full[0].severity).toBe(1)
  })

  it('carries its counts as context for the brief', () => {
    const signals = collector.fromRsirals(
      { skillLibraryGrowth: 4, pendingProposals: 2, oldestProposalHours: 6, regressionFailures: 1, reflectionBacklog: 3 },
      now
    )
    const backlog = signals.find((signal) => signal.kind === 'rsirals_reflection_backlog')
    expect(backlog?.context).toEqual({ reflectionBacklog: 3 })
    const proposal = signals.find((signal) => signal.kind === 'rsirals_proposal_pending')
    expect(proposal?.context).toEqual({ pendingProposals: 2, oldestProposalHours: 6 })
    // Every signal is timestamped from the injected clock and owned by nobody.
    for (const signal of signals) {
      expect(signal.observedAt).toBe(T0)
      expect(signal.forCoworkerId).toBeNull()
    }
  })
})

describe('facts from the RSIRALS snapshot', () => {
  const panel = {
    entries: [],
    generation: 2,
    fragments: [],
    baselinePassRate: 0.9,
    lastGuardReason: 'golden decision dropped' as string | null,
    lessonCount: 4,
    pendingEpisodes: 7,
    storeReadable: true
  }

  it('maps the library, the candidate, the guard and the backlog', () => {
    const facts = factsFromSnapshot({
      skills: { proposed: 2, approved: 3, discarded: 1 },
      candidate: { id: 'v1', gen: 2, score: 0.8, evaluatedOn: 4, note: '' },
      learned: panel
    })
    expect(facts).toEqual({
      skillLibraryGrowth: 5,
      pendingProposals: 3,
      oldestProposalHours: 0,
      regressionFailures: 1,
      reflectionBacklog: 7
    })
  })

  it('an idle substrate maps to zeros, not invented pressure', () => {
    const facts = factsFromSnapshot({
      skills: { proposed: 0, approved: 0, discarded: 3 },
      candidate: null,
      learned: { ...panel, lastGuardReason: null, pendingEpisodes: 0 }
    })
    expect(facts).toEqual(ZERO_FACTS)
  })
})

/* ── Direction 2: proactive as an RSIRALS trigger ─────────────────────── */

describe('trigger mapping', () => {
  it('reads the loop kind from the initiative signal provenance', () => {
    expect(triggerKindOf({ signalKinds: ['rsirals_reflection_backlog'] })).toBe('reflect')
    expect(triggerKindOf({ signalKinds: ['rsirals_proposal_pending'] })).toBe('evolve')
    expect(triggerKindOf({ signalKinds: ['task_aging', 'rsirals_proposal_pending'] })).toBe('evolve')
    expect(triggerKindOf({ signalKinds: ['task_aging'] })).toBeNull()
  })

  it('the two triggers answer to distinct signal kinds', () => {
    expect(RSIRALS_TRIGGER_SIGNAL.reflect).not.toBe(RSIRALS_TRIGGER_SIGNAL.evolve)
  })
})

describe('trigger dispatch', () => {
  it('proposes a reflect initiative that needs no approval, at the default budget', async () => {
    const h = makeHarness()
    const initiative = await h.bridge.propose('reflect', {
      coworkerId: 'tm_1',
      title: 'Reflect on the week',
      brief: 'Distill the recent episodes.'
    })
    expect(initiative.status).toBe('candidate')
    expect(initiative.requiresApproval).toBe(false)
    expect(initiative.signalKinds).toEqual(['rsirals_reflection_backlog'])
    expect(initiative.budgetCapMicros).toBe(DEFAULT_RSIRALS_TRIGGER_BUDGET_MICROS.reflect)
  })

  it('proposes an evolve initiative marked consequential at the larger default budget', async () => {
    const h = makeHarness()
    const initiative = await h.bridge.propose('evolve', {
      coworkerId: 'tm_1',
      title: 'Open an evolution proposal',
      brief: 'The harness keeps retrying a rejected patch.'
    })
    expect(initiative.requiresApproval).toBe(true)
    expect(initiative.signalKinds).toEqual(['rsirals_proposal_pending'])
    expect(initiative.budgetCapMicros).toBe(DEFAULT_RSIRALS_TRIGGER_BUDGET_MICROS.evolve)
  })

  it('a triaged reflect initiative runs the L1 port and settles with its outcome', async () => {
    const h = makeHarness()
    const initiative = await h.bridge.propose('reflect', {
      coworkerId: 'tm_1',
      title: 'Reflect on the week',
      brief: 'Distill the recent episodes.',
      budgetCapMicros: 400_000
    })
    await h.bridge.triage(initiative.id)
    const result = await h.bridge.dispatch(initiative.id, { estimatedCostMicros: 1_000 })

    expect(h.reflections).toEqual([
      { initiativeId: initiative.id, focus: 'Reflect on the week', budgetMicros: 400_000 }
    ])
    expect(result.outcome.summary).toBe('reflection wave ran')
    expect(result.initiative.status).toBe('settled')
    expect(result.initiative.outcome).toBe('reflection wave ran')
  })

  it('dispatch books the estimated cost against the day', async () => {
    const h = makeHarness()
    const initiative = await h.bridge.propose('reflect', {
      coworkerId: 'tm_1',
      title: 'Reflect',
      brief: '...'
    })
    await h.bridge.triage(initiative.id)
    await h.bridge.dispatch(initiative.id, { estimatedCostMicros: 1_234 })
    const state = await h.stateFile.read()
    expect(state.spendDayKey).toBe(T0.slice(0, 10))
    expect(state.spendDayMicros).toBe(1_234)
    expect((await h.loop.initiatives.get(initiative.id)).status).toBe('settled')
  })

  it('a failed loop settles the initiative with the failure and rethrows', async () => {
    const h = makeHarness()
    h.failReflect(new Error('model client refused the batch'))
    const initiative = await h.bridge.propose('reflect', {
      coworkerId: 'tm_1',
      title: 'Reflect',
      brief: '...'
    })
    await h.bridge.triage(initiative.id)
    await expect(h.bridge.dispatch(initiative.id, { estimatedCostMicros: 10 })).rejects.toThrow(
      'model client refused the batch'
    )
    const settled = await h.loop.initiatives.get(initiative.id)
    expect(settled.status).toBe('settled')
    expect(settled.outcome).toContain('failed: model client refused the batch')
  })

  it('refuses an initiative that is not an RSIRALS trigger', async () => {
    const h = makeHarness()
    const plain = await h.loop.initiatives.propose({
      coworkerId: 'tm_1',
      watchId: null,
      signalKinds: ['task_aging'],
      title: 'A normal initiative',
      brief: '...',
      requiresApproval: false,
      budgetCapMicros: 10
    })
    await h.loop.initiatives.transition(plain.id, 'triaged')
    await expect(h.bridge.dispatch(plain.id, { estimatedCostMicros: 1 })).rejects.toMatchObject({
      code: 'INVALID_INPUT'
    })
  })

  it('refuses a candidate that was never triaged (the ledger lifecycle holds)', async () => {
    const h = makeHarness()
    const initiative = await h.bridge.propose('reflect', {
      coworkerId: 'tm_1',
      title: 'Reflect',
      brief: '...'
    })
    await expect(h.bridge.dispatch(initiative.id, { estimatedCostMicros: 1 })).rejects.toMatchObject({
      code: 'CONFLICT'
    })
  })
})

describe('HITL gate', () => {
  it('an evolve proposal never reaches the L4 port without a recorded approval', async () => {
    const h = makeHarness()
    const initiative = await h.bridge.propose('evolve', {
      coworkerId: 'tm_1',
      title: 'Open an evolution proposal',
      brief: '...'
    })
    await h.bridge.triage(initiative.id)
    await expect(h.bridge.dispatch(initiative.id, { estimatedCostMicros: 1 })).rejects.toMatchObject({
      code: 'APPROVAL_REQUIRED'
    })
    expect(h.evolutions).toEqual([])
  })

  it('after the approval is recorded the L4 port receives it', async () => {
    const h = makeHarness()
    const initiative = await h.bridge.propose('evolve', {
      coworkerId: 'tm_1',
      title: 'Open an evolution proposal',
      brief: 'Widen the regression suite.'
    })
    const approved = await h.bridge.approve(initiative.id, 'apv_42')
    expect(approved.approvalId).toBe('apv_42')
    expect(approved.status).toBe('triaged')

    const result = await h.bridge.dispatch(initiative.id, { estimatedCostMicros: 2_000 })
    expect(h.evolutions).toEqual([
      {
        initiativeId: initiative.id,
        approvalId: 'apv_42',
        rationale: 'Widen the regression suite.',
        budgetMicros: DEFAULT_RSIRALS_TRIGGER_BUDGET_MICROS.evolve
      }
    ])
    expect(result.initiative.status).toBe('settled')
  })

  it('approve refuses an empty approval id', async () => {
    const h = makeHarness()
    const initiative = await h.bridge.propose('evolve', {
      coworkerId: 'tm_1',
      title: 'Open an evolution proposal',
      brief: '...'
    })
    await expect(h.bridge.approve(initiative.id, '  ')).rejects.toMatchObject({
      code: 'INVALID_INPUT'
    })
  })
})

describe('pause refusal', () => {
  it('the master pause refuses dispatch and never calls the loop', async () => {
    const h = makeHarness()
    const initiative = await h.bridge.propose('reflect', {
      coworkerId: 'tm_1',
      title: 'Reflect',
      brief: '...'
    })
    await h.bridge.triage(initiative.id)
    await h.loop.setPaused(true)
    await expect(h.bridge.dispatch(initiative.id, { estimatedCostMicros: 1 })).rejects.toMatchObject({
      code: 'PAUSED'
    })
    expect(h.reflections).toEqual([])
    expect((await h.loop.initiatives.get(initiative.id)).status).toBe('triaged')
  })
})

describe('budget fence', () => {
  it('refuses a dispatch that would cross the daily ceiling and never calls the loop', async () => {
    const h = makeHarness({ dailyCapMicros: 500 })
    const initiative = await h.bridge.propose('reflect', {
      coworkerId: 'tm_1',
      title: 'Reflect',
      brief: '...'
    })
    await h.bridge.triage(initiative.id)
    await expect(h.bridge.dispatch(initiative.id, { estimatedCostMicros: 600 })).rejects.toMatchObject({
      code: 'BUDGET_EXCEEDED'
    })
    expect(h.reflections).toEqual([])
    expect((await h.loop.initiatives.get(initiative.id)).status).toBe('triaged')
  })

  it('a second dispatch sees the first one’s spend', async () => {
    const h = makeHarness({ dailyCapMicros: 1_000 })
    const first = await h.bridge.propose('reflect', { coworkerId: 'tm_1', title: 'One', brief: '...' })
    await h.bridge.triage(first.id)
    await h.bridge.dispatch(first.id, { estimatedCostMicros: 600 })

    const second = await h.bridge.propose('reflect', { coworkerId: 'tm_1', title: 'Two', brief: '...' })
    await h.bridge.triage(second.id)
    await expect(h.bridge.dispatch(second.id, { estimatedCostMicros: 600 })).rejects.toMatchObject({
      code: 'BUDGET_EXCEEDED'
    })
    expect(h.reflections).toHaveLength(1)
  })
})

describe('heartbeat signal source', () => {
  async function watchBacklog(h: Harness): Promise<void> {
    await h.loop.watches.create({
      coworkerId: 'tm_1',
      label: 'RSIRALS reflection backlog',
      signalKinds: ['rsirals_reflection_backlog'],
      disposition: 'draft_initiative',
      cooldownMinutes: 60,
      maxPerDay: 3,
      severityFloor: 0.5
    })
  }

  it('RSIRALS facts reach the heartbeat and fire a watch', async () => {
    const h = makeHarness({
      withRsiralsPort: true,
      facts: { ...ZERO_FACTS, reflectionBacklog: 20 }
    })
    await watchBacklog(h)
    const brief = await h.loop.beatOnce('tm_1')
    expect(brief.decision).toBe('candidate')
    expect(brief.initiativeId).not.toBeNull()
    const initiative = await h.loop.initiatives.get(brief.initiativeId as string)
    expect(initiative.signalKinds).toEqual(['rsirals_reflection_backlog'])
  })

  it('without the RSIRALS port the same watch stays quiet', async () => {
    const h = makeHarness({ facts: { ...ZERO_FACTS, reflectionBacklog: 20 } })
    await watchBacklog(h)
    const brief = await h.loop.beatOnce('tm_1')
    expect(brief.decision).toBe('quiet')
    expect(brief.initiativeId).toBeNull()
  })

  it('a calm substrate stays below the watch floor', async () => {
    const h = makeHarness({
      withRsiralsPort: true,
      facts: { ...ZERO_FACTS, reflectionBacklog: 1 }
    })
    await watchBacklog(h)
    const brief = await h.loop.beatOnce('tm_1')
    expect(brief.decision).toBe('quiet')
  })
})

/* ── Real engine bindings ─────────────────────────────────────────────── */

function outcomeEpisode(overrides: Partial<RsiralsOutcomeEpisode> = {}): RsiralsOutcomeEpisode {
  return {
    id: 'ep-1:test-fail',
    episodeId: 'ep-1',
    kind: 'test-fail',
    groundTruth: 'failure',
    subject: 'run the unit suite',
    evidence: '2 tests failed in the parser',
    at: Date.parse(T0),
    ...overrides
  }
}

describe('L1 engine binding', () => {
  it('maps a measured outcome episode onto a schema-valid L1 episode', () => {
    const record = l1EpisodeFromOutcome(outcomeEpisode({ groundTruth: 'divergence' }))
    expect(record.id).toBe('rsirals-outcome:ep-1:test-fail')
    expect(record.outcome).toBe('partial')
    expect(record.reward).toBe(0.5)
    expect(record.tags).toContain('rsirals-outcome')
    expect(record.steps).toHaveLength(1)
  })

  it('runs the real L1 loop over the substrate episodes, idempotently', async () => {
    const rootDir = freshDir()
    const events: string[] = []
    const episodes = [
      outcomeEpisode(),
      outcomeEpisode({
        id: 'ep-2:test-pass',
        episodeId: 'ep-2',
        kind: 'test-pass',
        groundTruth: 'success',
        evidence: 'suite green'
      })
    ]
    const port = createL1ReflectionPort({
      rootDir,
      episodes: async () => episodes,
      onEvent: (type) => events.push(type)
    })
    const first = await port.run({ initiativeId: 'ini_1', focus: 'the week', budgetMicros: 100_000 })
    expect(first.summary).toContain('2 episode(s) processed')
    expect(first.summary).toContain('0 already reflected')
    expect(events).toContain('l1.episode.recorded')
    const stored = new JsonlEpisodeStore(join(rootDir, 'rsirals', 'l1', 'episodes.jsonl'))
    expect(await stored.count()).toBe(2)

    const second = await port.run({ initiativeId: 'ini_1', focus: 'the week', budgetMicros: 100_000 })
    expect(second.summary).toContain('0 episode(s) processed')
    expect(second.summary).toContain('2 already reflected')
  })

  it('reports the model client as unavailable instead of claiming model work', () => {
    const reported: Array<[string, string]> = []
    createL1ReflectionPort({
      rootDir: freshDir(),
      episodes: async () => [],
      onUnavailable: (port, reason) => reported.push([port, reason])
    })
    expect(reported).toHaveLength(1)
    expect(reported[0][0]).toBe('model-client')
    expect(reported[0][1]).toContain('offline')
  })

  it('a reflect dispatch over the real L1 binding settles with the L1 summary', async () => {
    const h = makeHarness({
      reflectPort: createL1ReflectionPort({
        rootDir: freshDir(),
        episodes: async () => [outcomeEpisode()],
        onUnavailable: () => undefined
      })
    })
    const initiative = await h.bridge.propose('reflect', {
      coworkerId: 'tm_1',
      title: 'Reflect on the week',
      brief: 'Distill the recent episodes.'
    })
    await h.bridge.triage(initiative.id)
    const result = await h.bridge.dispatch(initiative.id, { estimatedCostMicros: 10 })
    expect(result.initiative.status).toBe('settled')
    expect(result.initiative.outcome).toContain('L1 reflection')
    expect(h.reflections).toEqual([])
  })
})

describe('L4 approval binding', () => {
  const config = parseL4Config({})

  it('resolves the proactive approval id as the HumanApprovalGate approval', async () => {
    const gate = new HumanApprovalGate(
      proactiveApprovalGate('apv_9', { initiativeId: 'ini_9' }),
      config.approvalGate
    )
    const decision = await gate.enforce({
      traceId: 'trace-1',
      variantId: 'variant-1',
      patchId: 'patch-1',
      kind: 'code',
      risk: 'high',
      riskScore: 0.9,
      files: ['src/main/example.ts'],
      addedLines: 1,
      removedLines: 0,
      rationale: 'widen a guard'
    })
    expect(decision.passed).toBe(true)
    expect(decision.approvalId).toBe('apv_9')
  })

  it('refuses to invent a decision for an approval id it does not hold', async () => {
    const port = proactiveApprovalGate('apv_9', { initiativeId: 'ini_9' })
    expect(await port.get('apv_other')).toBeNull()
    await expect(port.awaitDecision('apv_other')).rejects.toThrow(/apv_other/)
  })

  it('maps L4 audit entries onto the runtime audit vocabulary', () => {
    const event = runtimeAuditEventForL4({
      seq: 3,
      kind: 'gate-decision',
      traceId: 'trace-3',
      actor: 'l4.evolution',
      payload: { gate: 'regression', passed: false, variantId: 'v3' },
      timestamp: 1,
      prevHash: 'a'.repeat(64),
      hash: 'b'.repeat(64),
      signature: 'c'.repeat(64)
    })
    expect(event.action).toBe('rsirals.l4.gate-decision')
    expect(event.outcome).toBe('denied')
    expect(event.metadata).toMatchObject({ seq: 3, variantId: 'v3' })
  })
})

describe('L4 engine binding', () => {
  it('fails honestly at the unavailable model port, and its audit chain stays real', async () => {
    const rootDir = freshDir()
    const mirrored: TamperEvidentEntry[] = []
    const unavailable: string[] = []
    const port = createL4EvolutionPort({
      rootDir,
      mirrorAudit: async (entry) => {
        mirrored.push(entry)
      },
      onUnavailable: (p) => unavailable.push(p)
    })
    expect(unavailable).toEqual(['model-client', 'benchmark-executor'])

    await expect(
      port.open({
        initiativeId: 'ini_evolve',
        approvalId: 'apv_evolve',
        rationale: 'the harness keeps retrying a rejected patch',
        budgetMicros: 1_000_000
      })
    ).rejects.toMatchObject({ code: 'rsirals/binding-unavailable', port: 'model-client' })

    /* The loop really ran: its final checkpoint entry reached both the engine
       chain on disk and the app-audit mirror. */
    expect(mirrored.some((entry) => entry.kind === 'checkpoint-saved')).toBe(true)
    const paths = rsiralsBindingPaths(rootDir)
    const secret = (await readFile(paths.l4SigningSecret, 'utf8')).trim()
    const log = new TamperEvidentLog(paths.l4AuditLog, secret)
    expect((await log.verifyFromDisk()).ok).toBe(true)
  })

  it('an evolve dispatch over the real L4 binding settles failed, never silently', async () => {
    const h = makeHarness({
      evolvePort: createL4EvolutionPort({
        rootDir: freshDir(),
        mirrorAudit: () => undefined,
        onUnavailable: () => undefined
      })
    })
    const initiative = await h.bridge.propose('evolve', {
      coworkerId: 'tm_1',
      title: 'Open an evolution proposal',
      brief: 'The harness keeps retrying a rejected patch.'
    })
    await h.bridge.approve(initiative.id, 'apv_bridge')
    await expect(
      h.bridge.dispatch(initiative.id, { estimatedCostMicros: 1_000 })
    ).rejects.toMatchObject({ code: 'rsirals/binding-unavailable' })
    const settled = await h.loop.initiatives.get(initiative.id)
    expect(settled.status).toBe('settled')
    expect(settled.outcome).toContain('failed:')
    expect(settled.outcome).toContain('model-client')
  })
})
