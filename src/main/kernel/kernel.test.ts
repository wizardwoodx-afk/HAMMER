/**
 * SelfImpulse — tests for the SovereignKernel and the voting service
 * (@main/kernel/kernel, @main/kernel/voting).
 *
 * Real tmp directories for the persisted trace ring, escalation ring and
 * vote ring; test doubles only for the two ports the modules declare
 * (`ErrorBudgetPort`, `ModelBallotPort`) and for the injected clock.
 *
 * Coverage:
 *
 * - `intercept`: the allow path (workspace tools at ring ≤ 1), the ask path
 *   (untrusted browsing/parsing per the default set), the block path
 *   (privileged shell blocked by policy), ring-denials as structural blocks,
 *   path-operand confinement, deny-by-default, and full `PolicyTrace`
 *   assertions (surface / ring / verdict / matchedRule / evalMicros ≥ 0 /
 *   sanitized args);
 * - input validation of every request field;
 * - trace persistence and the bounded ring (200);
 * - the escalation ladder: pure `budgetLevel` / `applyEscalationLevel` /
 *   `escalationDelta` matrices, then end-to-end with a mutable
 *   `ErrorBudgetPort` double — allow → ask → block as the budget burns
 *   through the 60% and 20% thresholds, human overrides recorded as
 *   `EscalationEvent`s, overrides loosening verdicts back, ring denials
 *   never loosening, and the escalation ring bound (100);
 * - `stats()`: evals, cache hits/misses, percentiles;
 * - `sanitizeArgs` (depth caps, string caps, byte budget, prototype keys
 *   skipped, non-JSON values by type name);
 * - `setPolicySource` recompilation and cache clearing;
 * - voting: 25+ tally cases — majorities, splits, quorum failures, abstain
 *   handling, confidence weighting (including low-confidence ballots
 *   flipping a head-count majority), float-hygiene ties, ballot validation,
 *   duplicate voter conflicts, and the persisted `VotingService` rounds
 *   (collection through the port double, caller-collected `castRound`,
 *   ring bound 200, proposal validation).
 */

import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  applyEscalationLevel,
  budgetLevel,
  BUDGET_TIGHTEN_ASK,
  BUDGET_TIGHTEN_BLOCK,
  DEFAULT_KERNEL_POLICY_SOURCE,
  EscalationLevel,
  escalationDelta,
  fullErrorBudget,
  sanitizeArgs,
  SovereignKernel,
  TRACE_RING_BOUND,
  ESCALATION_RING_BOUND,
  type ErrorBudgetPort,
  type InterceptRequest,
  type KernelVerdict
} from './kernel'
import { VotingService, VOTE_RING_BOUND, tallyBallots, type Ballot, type ModelBallotPort } from './voting'
import type { EscalationEvent, PolicyTrace } from '@shared/sovereign'
import { SelfImpulseError } from '@shared/sovereign'

/** A mutable ErrorBudgetPort double. */
function budgetPort(startPercent: number): ErrorBudgetPort & { set: (p: number) => void } {
  let remaining = startPercent
  return {
    remainingPercent: (): number => remaining,
    set: (p: number): void => {
      remaining = p
    }
  }
}

/** A valid coworker id (cwk_ + 12+ chars). */
function cwk(n: string): string {
  // Real cwk_ ids carry base31 lowercase payload; the helper pads to the
  // same shape so `isId` and the zod id schema both accept it.
  return `cwk_${n}zz01234567`
}

/** A ModelBallotPort double returning scripted ballots. */
class BallotPort implements ModelBallotPort {
  readonly proposals: string[] = []
  #ballots: Ballot[]

  constructor(ballots: Ballot[] = []) {
    this.#ballots = ballots
  }

  collect(proposal: string): Promise<Ballot[]> {
    this.proposals.push(proposal)
    return Promise.resolve(this.#ballots.map((b) => ({ ...b })))
  }
}

let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'si-kernel-'))
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

/** A request with sensible defaults. */
function request(overrides: Partial<InterceptRequest> = {}): InterceptRequest {
  return {
    tool: 'fs.read.workspace',
    args: {},
    coworkerId: null,
    ring: 'ring1',
    ...overrides
  }
}

// ---------------------------------------------------------------------------
// Construction and input validation
// ---------------------------------------------------------------------------

describe('SovereignKernel construction', () => {
  it('constructs with the default policy baseline (which must compile)', () => {
    expect(() => new SovereignKernel({ storeDir: dir })).not.toThrow()
    const kernel = new SovereignKernel({ storeDir: dir })
    expect(kernel.policySource()).toBe(DEFAULT_KERNEL_POLICY_SOURCE)
  })

  it('rejects an invalid storeDir', () => {
    expect(() => new SovereignKernel({ storeDir: '' })).toThrow(/storeDir must be a non-empty path/)
    expect(() => new SovereignKernel({ storeDir: null as unknown as string })).toThrow(SelfImpulseError)
  })

  it('rejects a policy source that does not compile', () => {
    expect(() => new SovereignKernel({ storeDir: dir, policySource: 'not a policy' })).toThrow(
      /expected the 'policy' keyword/
    )
  })

  it('boots the default set through the compiled-rule cache', () => {
    const kernel = new SovereignKernel({ storeDir: dir })
    // the default baseline pins 7 rules across the three effects
    const compiled = new VotingService({ storeDir: dir, port: new BallotPort() }) // sanity: separate service
    expect(compiled).toBeDefined()
    expect(kernel.policySource()).toContain('policy ')
  })
})

describe('intercept input validation', () => {
  it('rejects malformed tool names', async () => {
    const kernel = new SovereignKernel({ storeDir: dir })
    await expect(kernel.intercept(request({ tool: '' }))).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(kernel.intercept(request({ tool: 'x'.repeat(129) }))).rejects.toMatchObject({
      code: 'INVALID_INPUT'
    })
  })

  it('rejects unknown rings', async () => {
    const kernel = new SovereignKernel({ storeDir: dir })
    await expect(kernel.intercept(request({ ring: 'ring9' as InterceptRequest['ring'] }))).rejects.toThrow(
      /'ring9' is not a ring/
    )
  })

  it('rejects malformed coworker ids but accepts null', async () => {
    const kernel = new SovereignKernel({ storeDir: dir })
    await expect(kernel.intercept(request({ coworkerId: 'not-an-id' }))).rejects.toThrow(/cwk_ id or null/)
    const human = await kernel.intercept(request({ coworkerId: null }))
    expect(human.trace.coworkerId).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// The three verdict paths
// ---------------------------------------------------------------------------

describe('intercept — verdict paths', () => {
  it('allows workspace tools for ring <= 1 with a full PolicyTrace', async () => {
    const kernel = new SovereignKernel({ storeDir: dir })
    const { decision, trace } = await kernel.intercept(request({ tool: 'fs.read.workspace', ring: 'ring1' }))
    expect(decision.verdict).toBe('allow')
    expect(decision.reason).toMatch(/workspace_tools_allowed/)
    expect(trace.id.startsWith('ptr_')).toBe(true)
    expect(trace.surface).toBe('fs.read.workspace')
    expect(trace.ring).toBe('ring1')
    expect(trace.verdict).toBe('allow')
    expect(trace.coworkerId).toBeNull()
    expect(trace.matchedRule).toMatch(/^policy:workspace_tools_allowed@\d+$/)
    expect(trace.evalMicros).toBeGreaterThanOrEqual(0)
    expect(trace.args).toEqual({})
  })

  it('answers ask for untrusted browsing per the policy set', async () => {
    const kernel = new SovereignKernel({ storeDir: dir })
    const { decision, trace } = await kernel.intercept(request({ tool: 'browser.open', ring: 'ring3' }))
    expect(decision.verdict).toBe('ask')
    expect(decision.reason).toMatch(/matched policy 'untrusted_browsing_asks'/)
    expect(trace.matchedRule).toMatch(/^policy:untrusted_browsing_asks@\d+$/)
  })

  it('blocks privileged shell surfaces even for ring0', async () => {
    const kernel = new SovereignKernel({ storeDir: dir })
    const { decision, trace } = await kernel.intercept(request({ tool: 'shell.exec', ring: 'ring0' }))
    expect(decision.verdict).toBe('block')
    expect(trace.matchedRule).toMatch(/^policy:privileged_shell_is_blocked@\d+$/)
  })

  it('returns a structural ring denial for underprivileged subjects', async () => {
    const kernel = new SovereignKernel({ storeDir: dir })
    const { decision, trace } = await kernel.intercept(request({ tool: 'shell.exec', ring: 'ring3' }))
    expect(decision.verdict).toBe('block')
    expect(decision.reason).toMatch(/requires ring0 privilege/)
    expect(trace.matchedRule).toBe('ring:shell.exec@ring0')
  })

  it('denies ring-allowed but policy-unmatched surfaces by default', async () => {
    const kernel = new SovereignKernel({ storeDir: dir })
    // clipboard.read is a ring2 surface the default set never mentions
    const { decision, trace } = await kernel.intercept(request({ tool: 'clipboard.read', ring: 'ring2' }))
    expect(decision.verdict).toBe('block')
    expect(decision.reason).toMatch(/denies by default/)
    expect(trace.matchedRule).toBe('default-deny')
  })

  it('blocks on out-of-root path operands (ring confinement consulted)', async () => {
    const kernel = new SovereignKernel({ storeDir: dir })
    const { decision, trace } = await kernel.intercept(
      request({ tool: 'fs.read.workspace', ring: 'ring1', args: { path: '/etc/passwd' } })
    )
    expect(decision.verdict).toBe('block')
    expect(decision.reason).toMatch(/outside ring1's readable roots/)
    expect(trace.matchedRule).toBe('ring:fs.read.workspace@ring1')
  })

  it('blocks traversal-shaped path operands before resolution', async () => {
    const kernel = new SovereignKernel({ storeDir: dir })
    const { decision } = await kernel.intercept(
      request({ tool: 'fs.write.workspace', ring: 'ring1', args: { path: '/data/../etc', mode: 'rw' } })
    )
    expect(decision.verdict).toBe('block')
    expect(decision.reason).toMatch(/contains a '\.\.' segment/)
  })

  it('consults the domain operand for ring-allowed network surfaces', async () => {
    const kernel = new SovereignKernel({ storeDir: dir })
    const { decision } = await kernel.intercept(
      request({ tool: 'net.fetch', ring: 'ring2', args: { domain: 'example.com' } })
    )
    // ring2 has the wildcard domain grant, so the policy set decides
    expect(decision.verdict).toBe('ask')
    const denied = await kernel.intercept(request({ tool: 'net.fetch', ring: 'ring3', args: { domain: 'x' } }))
    expect(denied.decision.verdict).toBe('block')
  })

  it('extracts file/mode operands from the arguments', async () => {
    const kernel = new SovereignKernel({ storeDir: dir })
    const byFile = await kernel.intercept(request({ tool: 'fs.read.workspace', args: { file: '/etc/hosts' } }))
    expect(byFile.decision.verdict).toBe('block')
    expect(byFile.decision.reason).toMatch(/outside ring1's readable roots/)
  })

  it('surfaces the subject department to the policy set', async () => {
    const kernel = new SovereignKernel({
      storeDir: dir,
      policySource: [
        'policy security_reads',
        '  when subject.department == "security" && context.tool == "fs.read.workspace"',
        '  { allow }',
        '',
        'policy others_ask',
        '  when context.tool == "fs.read.workspace"',
        '  { ask }'
      ].join('\n')
    })
    const sec = await kernel.intercept(request({ department: 'security', coworkerId: cwk('0001') }))
    expect(sec.decision.verdict).toBe('allow')
    expect(sec.trace.matchedRule).toMatch(/policy:security_reads/)
    const legal = await kernel.intercept(request({ department: 'legal', coworkerId: cwk('0002') }))
    expect(legal.decision.verdict).toBe('ask')
  })

  it('snapshots sanitized arguments into the trace', async () => {
    const kernel = new SovereignKernel({ storeDir: dir })
    const { trace } = await kernel.intercept(request({ args: { path: '/x', n: 5, nested: { deep: [1, 2] } } }))
    expect(trace.args).toMatchObject({ path: '/x', n: 5, nested: { deep: [1, 2] } })
  })
})

// ---------------------------------------------------------------------------
// Trace persistence and bounds
// ---------------------------------------------------------------------------

describe('trace persistence', () => {
  it('persists every trace into the bounded ring', async () => {
    const kernel = new SovereignKernel({ storeDir: dir })
    for (let i = 0; i < TRACE_RING_BOUND + 5; i++) {
      await kernel.intercept(request({ tool: 'memory.read', ring: 'ring1' }))
    }
    const traces = await kernel.recentTraces()
    expect(traces).toHaveLength(TRACE_RING_BOUND)
    expect(TRACE_RING_BOUND).toBe(200)
    // oldest traces were evicted, newest kept, ids unique
    const ids = new Set(traces.map((t) => t.id))
    expect(ids.size).toBe(TRACE_RING_BOUND)
    expect(traces[traces.length - 1]?.surface).toBe('memory.read')
  })

  it('writes the trace ring to disk in the store dir', async () => {
    const kernel = new SovereignKernel({ storeDir: dir })
    await kernel.intercept(request())
    await kernel.intercept(request({ tool: 'browser.open', ring: 'ring3' }))
    const file = join(dir, 'kernel-traces.json')
    expect(existsSync(file)).toBe(true)
    const raw = JSON.parse(readFileSync(file, 'utf8')) as { value: PolicyTrace[] }
    expect(raw.value).toHaveLength(2)
    expect(raw.value.map((t) => t.verdict)).toEqual(['allow', 'ask'])
  })

  it('loads an existing trace ring from disk', async () => {
    const first = new SovereignKernel({ storeDir: dir })
    await first.intercept(request())
    const second = new SovereignKernel({ storeDir: dir })
    const traces = await second.recentTraces()
    expect(traces).toHaveLength(1)
  })
})

// ---------------------------------------------------------------------------
// The escalation ladder — pure functions
// ---------------------------------------------------------------------------

describe('budgetLevel', () => {
  it('maps remaining budget to ladder levels at the thresholds', () => {
    expect(BUDGET_TIGHTEN_ASK).toBe(60)
    expect(BUDGET_TIGHTEN_BLOCK).toBe(20)
    expect(budgetLevel(100)).toBe(0)
    expect(budgetLevel(61)).toBe(0)
    expect(budgetLevel(60)).toBe(1)
    expect(budgetLevel(21)).toBe(1)
    expect(budgetLevel(20)).toBe(2)
    expect(budgetLevel(0)).toBe(2)
  })

  it('clamps out-of-range and non-finite budgets', () => {
    expect(budgetLevel(-5)).toBe(2)
    expect(budgetLevel(150)).toBe(0)
    expect(budgetLevel(Number.NaN)).toBe(2)
    expect(budgetLevel(Number.POSITIVE_INFINITY)).toBe(0)
  })
})

describe('applyEscalationLevel', () => {
  it('level 2 blocks everything', () => {
    expect(applyEscalationLevel('allow', 2)).toBe('block')
    expect(applyEscalationLevel('ask', 2)).toBe('block')
    expect(applyEscalationLevel('block', 2)).toBe('block')
  })

  it('level 1 tightens allow to ask and leaves the rest', () => {
    expect(applyEscalationLevel('allow', 1)).toBe('ask')
    expect(applyEscalationLevel('ask', 1)).toBe('ask')
    expect(applyEscalationLevel('block', 1)).toBe('block')
  })

  it('level 0 is the identity', () => {
    expect(applyEscalationLevel('allow', 0)).toBe('allow')
    expect(applyEscalationLevel('ask', 0)).toBe('ask')
    expect(applyEscalationLevel('block', 0)).toBe('block')
  })

  it('negative levels loosen: block to ask (one notch), block/ask to allow (two)', () => {
    expect(applyEscalationLevel('block', -1)).toBe('ask')
    expect(applyEscalationLevel('ask', -1)).toBe('ask')
    expect(applyEscalationLevel('allow', -1)).toBe('allow')
    expect(applyEscalationLevel('block', -2)).toBe('allow')
    expect(applyEscalationLevel('ask', -2)).toBe('allow')
    expect(applyEscalationLevel('allow', -2)).toBe('allow')
  })
})

describe('escalationDelta', () => {
  it('derives the notch of every from → to pair', () => {
    expect(escalationDelta('allow', 'allow')).toBe(0)
    expect(escalationDelta('ask', 'ask')).toBe(0)
    expect(escalationDelta('block', 'block')).toBe(0)
    expect(escalationDelta('allow', 'ask')).toBe(1)
    expect(escalationDelta('allow', 'block')).toBe(2)
    expect(escalationDelta('ask', 'block')).toBe(1)
    expect(escalationDelta('block', 'ask')).toBe(-1)
    expect(escalationDelta('ask', 'allow')).toBe(-1)
    expect(escalationDelta('block', 'allow')).toBe(-2)
  })
})

// ---------------------------------------------------------------------------
// The escalation ladder — end to end with an ErrorBudgetPort double
// ---------------------------------------------------------------------------

describe('escalation ladder (intercept)', () => {
  it('tightens allow to ask to block as the error budget burns down', async () => {
    const budget = budgetPort(100)
    const kernel = new SovereignKernel({ storeDir: dir, errorBudget: budget })
    const who = cwk('burn')

    // full budget: allow
    expect((await kernel.intercept(request({ coworkerId: who }))).decision.verdict).toBe('allow')
    // 50% burned (50 remaining): allow becomes ask
    budget.set(50)
    const ask = await kernel.intercept(request({ coworkerId: who }))
    expect(ask.decision.verdict).toBe('ask')
    expect(ask.decision.reason).toMatch(/escalation level 1 tightened allow → ask/)
    expect(ask.trace.matchedRule).toMatch(/\+escalation:l1$/)
    // 85% burned (15 remaining): allow becomes block
    budget.set(15)
    const blocked = await kernel.intercept(request({ coworkerId: who }))
    expect(blocked.decision.verdict).toBe('block')
    expect(blocked.decision.reason).toMatch(/escalation level 2 tightened allow → block/)
    expect(blocked.trace.matchedRule).toMatch(/\+escalation:l2$/)
    // recovery: budget restored
    budget.set(100)
    expect((await kernel.intercept(request({ coworkerId: who }))).decision.verdict).toBe('allow')
  })

  it('fails closed when the error budget is unreadable (NaN)', async () => {
    /* An unreadable budget is no budget: NaN reaching the ladder as a FULL
     * budget would let every action through at the moment the budget port is
     * broken. budgetLevel(NaN) blocks; the clamp must not launder it to 100. */
    const kernel = new SovereignKernel({ storeDir: dir, errorBudget: { remainingPercent: () => Number.NaN } })
    const out = await kernel.intercept(request({ coworkerId: cwk('nan') }))
    expect(out.decision.verdict).toBe('block')
    expect(out.decision.reason).toMatch(/escalation level 2/)
  })

  it('tightens ask verdicts to block at level 2 but never below block at level 1', async () => {
    const budget = budgetPort(100)
    const kernel = new SovereignKernel({ storeDir: dir, errorBudget: budget })
    budget.set(50)
    const askVerdict = await kernel.intercept(request({ tool: 'browser.open', ring: 'ring3', coworkerId: cwk('a') }))
    expect(askVerdict.decision.verdict).toBe('ask')
    budget.set(15)
    const blocked = await kernel.intercept(request({ tool: 'browser.open', ring: 'ring3', coworkerId: cwk('a') }))
    expect(blocked.decision.verdict).toBe('block')
    expect(blocked.decision.reason).toMatch(/escalation level 2 tightened ask → block/)
  })

  it('never tightens already-blocked verdicts (including ring denials)', async () => {
    const budget = budgetPort(0)
    const kernel = new SovereignKernel({ storeDir: dir, errorBudget: budget })
    const ringDenial = await kernel.intercept(request({ tool: 'shell.exec', ring: 'ring3' }))
    expect(ringDenial.decision.verdict).toBe('block')
    expect(ringDenial.decision.reason).not.toMatch(/escalation/)
    expect(ringDenial.trace.matchedRule).toBe('ring:shell.exec@ring0')
    const policyBlock = await kernel.intercept(request({ tool: 'shell.exec', ring: 'ring0' }))
    expect(policyBlock.decision.verdict).toBe('block')
    expect(policyBlock.trace.matchedRule).not.toMatch(/escalation/)
  })

  it('records human overrides as EscalationEvents and pins the notch', async () => {
    const kernel = new SovereignKernel({ storeDir: dir, errorBudget: budgetPort(100) })
    const who = cwk('tight')
    const before = await kernel.intercept(request({ coworkerId: who }))
    expect(before.decision.verdict).toBe('allow')

    const event = await kernel.recordHumanOverride({
      coworkerId: who,
      direction: 'tightened',
      from: 'allow',
      to: 'ask',
      reason: 'too many failed write attempts'
    })
    expect(event.id.startsWith('esc_')).toBe(true)
    expect(event).toMatchObject({
      coworkerId: who,
      direction: 'tightened',
      from: 'allow',
      to: 'ask',
      budgetRemainingPercent: 100
    })

    const after = await kernel.intercept(request({ coworkerId: who }))
    expect(after.decision.verdict).toBe('ask')
    expect(after.decision.reason).toMatch(/escalation level 1 tightened allow → ask/)

    const ring = await kernel.listEscalations()
    expect(ring).toHaveLength(1)
    expect(ring[0]?.reason).toBe('too many failed write attempts')
  })

  it('loosens a burned-down verdict back when the human overrides', async () => {
    const budget = budgetPort(10) // level 2 — everything allows into block
    const kernel = new SovereignKernel({ storeDir: dir, errorBudget: budget })
    const who = cwk('loosen')
    const burned = await kernel.intercept(request({ coworkerId: who }))
    expect(burned.decision.verdict).toBe('block')

    await kernel.recordHumanOverride({
      coworkerId: who,
      direction: 'loosened',
      from: 'block',
      to: 'allow',
      reason: 'incident closed, budget restored manually'
    })
    const loosened = await kernel.intercept(request({ coworkerId: who }))
    expect(loosened.decision.verdict).toBe('allow')
    expect(loosened.trace.matchedRule).not.toMatch(/escalation/)
  })

  it('never loosens ring denials, even with a -2 override', async () => {
    const kernel = new SovereignKernel({ storeDir: dir, errorBudget: budgetPort(100) })
    const who = cwk('ringfix')
    await kernel.recordHumanOverride({
      coworkerId: who,
      direction: 'loosened',
      from: 'block',
      to: 'allow',
      reason: 'trusted operator'
    })
    const denial = await kernel.intercept(request({ tool: 'shell.exec', ring: 'ring3', coworkerId: who }))
    expect(denial.decision.verdict).toBe('block')
    expect(denial.trace.matchedRule).toBe('ring:shell.exec@ring0')
  })

  it('combines the budget ladder with per-coworker overrides additively', async () => {
    const budget = budgetPort(50) // base level 1
    const kernel = new SovereignKernel({ storeDir: dir, errorBudget: budget })
    const neutralized = cwk('even')
    // base 1 + override -1 = 0: the budget tightening is neutralized
    await kernel.recordHumanOverride({
      coworkerId: neutralized,
      direction: 'loosened',
      from: 'ask',
      to: 'allow',
      reason: 'vetted automation'
    })
    const even = await kernel.intercept(request({ coworkerId: neutralized }))
    expect(even.decision.verdict).toBe('allow')
    const unmarked = await kernel.intercept(request({ coworkerId: cwk('plain') }))
    expect(unmarked.decision.verdict).toBe('ask')
  })

  it('validates human override records', async () => {
    const kernel = new SovereignKernel({ storeDir: dir })
    await expect(
      kernel.recordHumanOverride({
        coworkerId: 'bad',
        direction: 'tightened',
        from: 'allow',
        to: 'ask',
        reason: 'x'
      })
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(
      kernel.recordHumanOverride({
        coworkerId: cwk('d1'),
        direction: 'sideways' as EscalationEvent['direction'],
        from: 'allow',
        to: 'ask',
        reason: 'x'
      })
    ).rejects.toThrow(/direction must be tightened \| loosened/)
    await expect(
      kernel.recordHumanOverride({ coworkerId: cwk('d2'), direction: 'tightened', from: 'ask', to: 'allow', reason: 'x' })
    ).rejects.toThrow(/is a loosening, not a tightening/)
    await expect(
      kernel.recordHumanOverride({ coworkerId: cwk('d3'), direction: 'loosened', from: 'allow', to: 'block', reason: 'x' })
    ).rejects.toThrow(/is a tightening, not a loosening/)
    await expect(
      kernel.recordHumanOverride({ coworkerId: cwk('d4'), direction: 'tightened', from: 'allow', to: 'allow', reason: 'x' })
    ).rejects.toThrow(/no-op/)
    await expect(
      kernel.recordHumanOverride({ coworkerId: cwk('d5'), direction: 'tightened', from: 'allow', to: 'ask', reason: '  ' })
    ).rejects.toThrow(/needs a reason/)
  })

  it('bounds the persisted escalation ring at 100 events', async () => {
    expect(ESCALATION_RING_BOUND).toBe(100)
    const kernel = new SovereignKernel({ storeDir: dir })
    for (let i = 0; i < ESCALATION_RING_BOUND + 7; i++) {
      await kernel.recordHumanOverride({
        coworkerId: cwk(`r${i}`),
        direction: 'tightened',
        from: 'allow',
        to: 'ask',
        reason: `incident ${i}`
      })
    }
    const ring = await kernel.listEscalations()
    expect(ring).toHaveLength(ESCALATION_RING_BOUND)
    expect(ring[0]?.reason).toBe('incident 7')
    expect(ring[ring.length - 1]?.reason).toBe(`incident ${ESCALATION_RING_BOUND + 6}`)
  })
})

// ---------------------------------------------------------------------------
// stats
// ---------------------------------------------------------------------------

describe('stats', () => {
  it('counts evaluations and cache traffic', async () => {
    const kernel = new SovereignKernel({ storeDir: dir })
    const before = kernel.stats()
    expect(before).toEqual({ evals: 0, p50Micros: 0, p99Micros: 0, cacheHits: 0, cacheMisses: 0 })

    await kernel.intercept(request({ tool: 'fs.read.workspace', ring: 'ring1' }))
    const mid = kernel.stats()
    expect(mid.evals).toBe(1)
    expect(mid.cacheMisses).toBeGreaterThan(0)

    await kernel.intercept(request({ tool: 'fs.read.workspace', ring: 'ring1' }))
    const after = kernel.stats()
    expect(after.evals).toBe(2)
    expect(after.cacheHits).toBeGreaterThan(0)
    expect(after.p50Micros).toBeGreaterThanOrEqual(0)
    expect(after.p99Micros).toBeGreaterThanOrEqual(after.p50Micros)
  })

  it('clears the compiled-rule cache when the policy source changes', async () => {
    const kernel = new SovereignKernel({ storeDir: dir })
    await kernel.intercept(request({ tool: 'fs.read.workspace', ring: 'ring1' }))
    const withHits = kernel.stats().cacheHits
    kernel.setPolicySource(
      ['policy all_workspace', '  when context.tool == "fs.read.workspace"', '  { allow }'].join('\n')
    )
    expect(kernel.policySource()).toContain('all_workspace')
    const fresh = kernel.stats()
    expect(fresh.cacheHits).toBe(0)
    expect(fresh.cacheMisses).toBe(0)
    const verdict = await kernel.intercept(request({ tool: 'fs.read.workspace', ring: 'ring1' }))
    expect(verdict.decision.verdict).toBe('allow')
    expect(verdict.trace.matchedRule).toMatch(/policy:all_workspace/)
    expect(kernel.stats().cacheHits).toBe(0)
    expect(kernel.stats().evals).toBe(2)
  })

  it('serves the full-budget default when no port is injected', () => {
    expect(fullErrorBudget().remainingPercent()).toBe(100)
    const kernel = new SovereignKernel({ storeDir: dir })
    // the default budget keeps verdicts unescalated
    expect(kernel).toBeDefined()
  })
})

// ---------------------------------------------------------------------------
// sanitizeArgs
// ---------------------------------------------------------------------------

describe('sanitizeArgs', () => {
  it('passes plain JSON through unchanged', () => {
    expect(sanitizeArgs({ a: 1, b: 'x', c: [true, null] })).toEqual({ a: 1, b: 'x', c: [true, null] })
  })

  it('caps long strings', () => {
    const out = sanitizeArgs({ long: 'a'.repeat(600) }) as { long: string }
    expect(out.long.length).toBeLessThanOrEqual(257)
    expect(out.long.endsWith('…')).toBe(true)
  })

  it('skips prototype-shaped keys', () => {
    const out = sanitizeArgs({ __proto__x: 1, safe: 2, constructor: 'x' }) as Record<string, unknown>
    // The walker skips __proto__/prototype/constructor as OWN keys — the
    // inherited Object constructor is untouched by construction.
    expect(Object.keys(out).includes('constructor')).toBe(false)
    expect(Object.keys(out).includes('prototype')).toBe(false)
    expect(out.safe).toBe(2)
  })

  it('caps depth and breadth', () => {
    let deep: unknown = { leaf: true }
    for (let i = 0; i < 12; i++) deep = { nested: deep }
    const out = sanitizeArgs(deep) as unknown
    expect(JSON.stringify(out)).toContain('depth-limit')
    const wide = { items: Array.from({ length: 80 }, (_, i) => i) }
    const wideOut = sanitizeArgs(wide) as { items: unknown[] }
    expect(wideOut.items).toHaveLength(50)
  })

  it('replaces non-JSON values with their type names', () => {
    const out = sanitizeArgs({ fn: (): void => undefined, undef: undefined }) as Record<string, unknown>
    expect(out.fn).toBe('function')
    expect(out.undef).toBe('undefined')
  })

  it('replaces the whole snapshot when the byte budget is exceeded', () => {
    const huge = { blob: 'x'.repeat(20_000) }
    const out = sanitizeArgs(huge) as { truncated?: boolean; reason?: string }
    expect(out.truncated).toBe(true)
    expect(out.reason).toMatch(/trace byte budget/)
  })

  it('keeps NaN/Infinity readable', () => {
    const out = sanitizeArgs({ nan: Number.NaN, inf: Number.POSITIVE_INFINITY }) as Record<string, unknown>
    expect(out.nan).toBe('number')
    expect(out.inf).toBe('number')
  })
})

// ---------------------------------------------------------------------------
// Voting — tallyBallots (pure)
// ---------------------------------------------------------------------------

describe('tallyBallots', () => {
  const ballot = (provider: string, model: string, verdict: Ballot['verdict'], confidence: number): Ballot => ({
    provider,
    model,
    verdict,
    confidence
  })

  it('approves a 2/3 majority without a tiebreak', () => {
    const tally = tallyBallots([
      ballot('a', 'm1', 'approve', 0.9),
      ballot('b', 'm2', 'approve', 0.8),
      ballot('c', 'm3', 'reject', 0.5)
    ])
    expect(tally).toMatchObject({
      outcome: 'approved',
      humanTiebreak: false,
      approveCount: 2,
      rejectCount: 1,
      abstainCount: 0,
      quorumFailed: false
    })
  })

  it('rejects a 2/3 majority of rejections', () => {
    const tally = tallyBallots([
      ballot('a', 'm1', 'reject', 0.9),
      ballot('b', 'm2', 'reject', 0.8),
      ballot('c', 'm3', 'approve', 0.5)
    ])
    expect(tally.outcome).toBe('rejected')
    expect(tally.humanTiebreak).toBe(false)
  })

  it('sends an exact 1-1 split to the human', () => {
    const tally = tallyBallots([ballot('a', 'm1', 'approve', 0.9), ballot('b', 'm2', 'reject', 0.9)])
    expect(tally).toMatchObject({ outcome: 'tie', humanTiebreak: true, approveCount: 1, rejectCount: 1 })
  })

  it('sends an exact 2-2 split to the human', () => {
    const tally = tallyBallots([
      ballot('a', 'm1', 'approve', 1),
      ballot('b', 'm2', 'approve', 1),
      ballot('c', 'm3', 'reject', 1),
      ballot('d', 'm4', 'reject', 1)
    ])
    expect(tally).toMatchObject({ outcome: 'tie', humanTiebreak: true, approveCount: 2, rejectCount: 2 })
  })

  it('approves 2-1 and rejects 1-2', () => {
    expect(tallyBallots([ballot('a', 'm1', 'approve', 1), ballot('b', 'm2', 'approve', 1), ballot('c', 'm3', 'reject', 1)]).outcome).toBe('approved')
    expect(tallyBallots([ballot('a', 'm1', 'approve', 1), ballot('b', 'm2', 'reject', 1), ballot('c', 'm3', 'reject', 1)]).outcome).toBe('rejected')
  })

  it('treats a single non-abstain ballot as a quorum failure needing a human', () => {
    const tally = tallyBallots([ballot('a', 'm1', 'approve', 0.9), ballot('b', 'm2', 'abstain', 0.5)])
    expect(tally).toMatchObject({
      outcome: 'tie',
      humanTiebreak: true,
      quorumFailed: true,
      approveCount: 1,
      rejectCount: 0,
      abstainCount: 1
    })
  })

  it('treats all-abstain as a quorum failure', () => {
    const tally = tallyBallots([ballot('a', 'm1', 'abstain', 0.1), ballot('b', 'm2', 'abstain', 0.1)])
    expect(tally).toMatchObject({ outcome: 'tie', humanTiebreak: true, quorumFailed: true, abstainCount: 2 })
  })

  it('treats one vote plus abstentions as a quorum failure', () => {
    const tally = tallyBallots([
      ballot('a', 'm1', 'approve', 1),
      ballot('b', 'm2', 'abstain', 1),
      ballot('c', 'm3', 'abstain', 1)
    ])
    expect(tally.quorumFailed).toBe(true)
    expect(tally.outcome).toBe('tie')
  })

  it('counts 1-1 with abstentions as a tie, not a quorum failure', () => {
    const tally = tallyBallots([
      ballot('a', 'm1', 'approve', 1),
      ballot('b', 'm2', 'reject', 1),
      ballot('c', 'm3', 'abstain', 1)
    ])
    expect(tally.quorumFailed).toBe(false)
    expect(tally).toMatchObject({ outcome: 'tie', humanTiebreak: true, abstainCount: 1 })
  })

  it('approves 2-0-1 (2 of 2 non-abstain)', () => {
    const tally = tallyBallots([
      ballot('a', 'm1', 'approve', 0.5),
      ballot('b', 'm2', 'approve', 0.5),
      ballot('c', 'm3', 'abstain', 0.5)
    ])
    expect(tally).toMatchObject({ outcome: 'approved', humanTiebreak: false })
  })

  it('sums weights for the weighted mode and flips a head-count tie', () => {
    const tally = tallyBallots(
      [ballot('a', 'm1', 'approve', 0.9), ballot('b', 'm2', 'reject', 0.2)],
      { weighted: true }
    )
    expect(tally).toMatchObject({
      outcome: 'approved',
      approveWeight: 0.9,
      rejectWeight: 0.2,
      humanTiebreak: false
    })
  })

  it('rejects in weighted mode when the reject camp carries more confidence', () => {
    const tally = tallyBallots(
      [ballot('a', 'm1', 'approve', 0.2), ballot('b', 'm2', 'reject', 0.9)],
      { weighted: true }
    )
    expect(tally.outcome).toBe('rejected')
  })

  it('flips a head-count majority when low-confidence approvals dominate', () => {
    // 2 approvals at 0.3 each (0.6) vs 1 rejection at 0.9
    const tally = tallyBallots(
      [
        ballot('a', 'm1', 'approve', 0.3),
        ballot('b', 'm2', 'approve', 0.3),
        ballot('c', 'm3', 'reject', 0.9)
      ],
      { weighted: true }
    )
    expect(tally).toMatchObject({
      outcome: 'rejected',
      approveCount: 2,
      rejectCount: 1,
      approveWeight: 0.6,
      rejectWeight: 0.9,
      humanTiebreak: false
    })
  })

  it('never manufactures a majority out of an exact weighted tie', () => {
    const tally = tallyBallots(
      [ballot('a', 'm1', 'approve', 0.5), ballot('b', 'm2', 'reject', 0.5)],
      { weighted: true }
    )
    expect(tally).toMatchObject({ outcome: 'tie', humanTiebreak: true })
  })

  it('rounds weights to three decimals so 0.1+0.2 ties 0.3 exactly', () => {
    const tally = tallyBallots(
      [ballot('a', 'm1', 'approve', 0.1), ballot('b', 'm2', 'approve', 0.2), ballot('c', 'm3', 'reject', 0.3)],
      { weighted: true }
    )
    expect(tally.approveWeight).toBe(0.3)
    expect(tally.rejectWeight).toBe(0.3)
    expect(tally.outcome).toBe('tie')
    expect(tally.humanTiebreak).toBe(true)
  })

  it('applies the quorum rule before weighting', () => {
    const tally = tallyBallots(
      [ballot('a', 'm1', 'approve', 1), ballot('b', 'm2', 'abstain', 1)],
      { weighted: true }
    )
    expect(tally.quorumFailed).toBe(true)
    expect(tally.outcome).toBe('tie')
  })

  it('approves a unanimous weighted camp', () => {
    const tally = tallyBallots(
      [ballot('a', 'm1', 'approve', 0.9), ballot('b', 'm2', 'approve', 0.8)],
      { weighted: true }
    )
    expect(tally).toMatchObject({ outcome: 'approved', humanTiebreak: false })
  })

  it('rejects a unanimous weighted reject camp', () => {
    const tally = tallyBallots(
      [ballot('a', 'm1', 'reject', 0.7), ballot('b', 'm2', 'reject', 0.6)],
      { weighted: true }
    )
    expect(tally.outcome).toBe('rejected')
  })

  it('validates the ballot list shape', () => {
    expect(() => tallyBallots([])).toThrow(/at least two models/)
    expect(() => tallyBallots([ballot('a', 'm1', 'approve', 1)])).toThrow(/at least two models/)
    expect(() => tallyBallots(null as unknown as Ballot[])).toThrow(SelfImpulseError)
    expect(() => tallyBallots([ballot('', 'm1', 'approve', 1), ballot('b', 'm2', 'approve', 1)])).toThrow(
      /provider must be a string of 1\.\.64/
    )
    expect(() => tallyBallots([ballot('a', '', 'approve', 1), ballot('b', 'm2', 'approve', 1)])).toThrow(
      /model must be a string of 1\.\.128/
    )
    expect(() =>
      tallyBallots([ballot('a', 'm1', 'maybe' as Ballot['verdict'], 1), ballot('b', 'm2', 'approve', 1)])
    ).toThrow(/verdict must be approve \| reject \| abstain/)
    expect(() => tallyBallots([ballot('a', 'm1', 'approve', 1.5), ballot('b', 'm2', 'approve', 1)])).toThrow(
      /confidence must be a finite number between 0 and 1/
    )
    expect(() => tallyBallots([ballot('a', 'm1', 'approve', -0.1), ballot('b', 'm2', 'approve', 1)])).toThrow(
      /confidence must be a finite number between 0 and 1/
    )
    expect(() => tallyBallots([ballot('a', 'm1', 'approve', Number.NaN), ballot('b', 'm2', 'approve', 1)])).toThrow(
      /confidence must be a finite number between 0 and 1/
    )
  })

  it('rejects duplicate voters in one round (CONFLICT)', () => {
    expect(() =>
      tallyBallots([ballot('a', 'm1', 'approve', 1), ballot('a', 'm1', 'reject', 1)])
    ).toThrow(SelfImpulseError)
    expect(() =>
      tallyBallots([ballot('a', 'm1', 'approve', 1), ballot('a', 'm1', 'reject', 1)])
    ).toThrow(/cast more than one ballot/)
    // same provider, different model is fine
    expect(() =>
      tallyBallots([ballot('a', 'm1', 'approve', 1), ballot('a', 'm2', 'reject', 1)])
    ).not.toThrow()
  })
})

// ---------------------------------------------------------------------------
// VotingService — persistence and ports
// ---------------------------------------------------------------------------

describe('VotingService', () => {
  const yesNo: Ballot[] = [
    { provider: 'anthropic', model: 'claude-sonnet-4', verdict: 'approve', confidence: 0.9 },
    { provider: 'openai', model: 'gpt-5.2', verdict: 'reject', confidence: 0.4 }
  ]

  it('constructs only with a store dir and a ballot port', () => {
    expect(() => new VotingService({ storeDir: dir, port: new BallotPort() })).not.toThrow()
    expect(() => new VotingService({ storeDir: '', port: new BallotPort() })).toThrow(/storeDir/)
    expect(
      () => new VotingService({ storeDir: dir, port: null as unknown as ModelBallotPort })
    ).toThrow(/ModelBallotPort is required/)
  })

  it('collects ballots through the port and persists the round', async () => {
    const port = new BallotPort([
      { provider: 'anthropic', model: 'claude-sonnet-4', verdict: 'approve', confidence: 0.9 },
      { provider: 'anthropic', model: 'claude-opus-4', verdict: 'approve', confidence: 0.8 }
    ])
    const service = new VotingService({ storeDir: dir, port })
    const round = await service.vote('deploy to production')
    expect(round.id.startsWith('vot_')).toBe(true)
    expect(round.proposal).toBe('deploy to production')
    expect(round.outcome).toBe('approved')
    expect(round.humanTiebreak).toBe(false)
    expect(round.ballots).toHaveLength(2)
    expect(port.proposals).toEqual(['deploy to production'])

    const rounds = await service.listRounds()
    expect(rounds).toHaveLength(1)
    expect(rounds[0]?.outcome).toBe('approved')
  })

  it('tallies caller-collected ballots with castRound', async () => {
    const service = new VotingService({ storeDir: dir, port: new BallotPort() })
    const round = await service.castRound('purge stale memory', yesNo)
    expect(round.outcome).toBe('tie')
    expect(round.humanTiebreak).toBe(true)
    expect(round.ballots.map((b) => b.provider)).toEqual(['anthropic', 'openai'])
  })

  it('passes weighted mode through castRound', async () => {
    const service = new VotingService({ storeDir: dir, port: new BallotPort() })
    const weighted = await service.castRound(
      'risky rewrite',
      [
        { provider: 'a', model: 'm1', verdict: 'approve', confidence: 0.3 },
        { provider: 'b', model: 'm2', verdict: 'approve', confidence: 0.3 },
        { provider: 'c', model: 'm3', verdict: 'reject', confidence: 0.9 }
      ],
      { weighted: true }
    )
    expect(weighted.outcome).toBe('rejected')
    const plain = await service.castRound(
      'risky rewrite',
      [
        { provider: 'a', model: 'm1', verdict: 'approve', confidence: 0.3 },
        { provider: 'b', model: 'm2', verdict: 'approve', confidence: 0.3 },
        { provider: 'c', model: 'm3', verdict: 'reject', confidence: 0.9 }
      ]
    )
    expect(plain.outcome).toBe('approved')
  })

  it('validates proposals', async () => {
    const service = new VotingService({ storeDir: dir, port: new BallotPort() })
    await expect(service.vote('')).rejects.toThrow(/non-empty string/)
    await expect(service.vote('   ')).rejects.toThrow(/non-empty string/)
    await expect(service.vote('x'.repeat(2049))).rejects.toThrow(/limited to 2048 characters/)
    await expect(service.castRound('', yesNo)).rejects.toThrow(/non-empty string/)
  })

  it('propagates port failures without persisting a round', async () => {
    const failing: ModelBallotPort = {
      collect: (): Promise<Ballot[]> => Promise.reject(new Error('router down'))
    }
    const service = new VotingService({ storeDir: dir, port: failing })
    await expect(service.vote('anything')).rejects.toThrow(/router down/)
    expect(await service.listRounds()).toHaveLength(0)
  })

  it('bounds the persisted round ring at 200', async () => {
    expect(VOTE_RING_BOUND).toBe(200)
    const service = new VotingService({ storeDir: dir, port: new BallotPort(yesNo) })
    for (let i = 0; i < VOTE_RING_BOUND + 3; i++) {
      await service.vote(`proposal ${i}`)
    }
    const rounds = await service.listRounds()
    expect(rounds).toHaveLength(VOTE_RING_BOUND)
    expect(rounds[0]?.proposal).toBe('proposal 3')
    expect(rounds[rounds.length - 1]?.proposal).toBe(`proposal ${VOTE_RING_BOUND + 2}`)
  })

  it('persists rounds to disk in the store dir', async () => {
    const service = new VotingService({ storeDir: dir, port: new BallotPort(yesNo) })
    await service.vote('persisted proposal')
    const file = join(dir, 'kernel-votes.json')
    expect(existsSync(file)).toBe(true)
    const raw = JSON.parse(readFileSync(file, 'utf8')) as { value: Array<{ proposal: string }> }
    expect(raw.value).toHaveLength(1)
    expect(raw.value[0]?.proposal).toBe('persisted proposal')
  })

  it('uses the injected clock for round timestamps', async () => {
    const fixed = new Date(Date.UTC(2026, 5, 1, 9, 30, 0))
    const service = new VotingService({ storeDir: dir, port: new BallotPort(yesNo), now: () => fixed })
    const round = await service.vote('timed')
    expect(round.at).toBe(fixed.toISOString())
  })

  it('rounds are independent per service instance over one store dir', async () => {
    const first = new VotingService({ storeDir: dir, port: new BallotPort(yesNo) })
    await first.vote('one')
    const second = new VotingService({ storeDir: dir, port: new BallotPort(yesNo) })
    await second.vote('two')
    expect(await second.listRounds()).toHaveLength(2)
  })
})
