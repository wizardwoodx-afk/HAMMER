/**
 * Ordered checkout gate: the plan is policy - steps run exactly once, in
 * order, and every ordering violation has its own typed refusal. Denies are
 * terminal, holds pause, and every step verdict lands on the run trail.
 */
import { describe, expect, it } from 'vitest'
import {
  OrderedCheckoutGate,
  TERMINAL_CHECKOUT_STEP,
  type GateStep,
  type GateStepOutcome
} from './orderedCheckoutGate'
import { FixedClock, SequentialIds, expectGateError, intent } from './commerceGateTestkit'
import type { Receipt } from './receiptLedger'

const noReceipts = { readVerified: async (): Promise<ReadonlyArray<Receipt>> => [] }

function step(id: string, outcome?: GateStepOutcome, log?: string[]): GateStep {
  return {
    id,
    title: `step ${id}`,
    check: (ctx) => {
      log?.push(`${id}:${ctx.recheck ? 'recheck' : 'checkout'}`)
      return outcome ?? { outcome: 'pass', reason: `${id}-ok` }
    }
  }
}

function gate(steps: ReadonlyArray<GateStep>, extras: Partial<ConstructorParameters<typeof OrderedCheckoutGate>[0]> = {}) {
  return new OrderedCheckoutGate({
    steps,
    clock: new FixedClock(),
    receiptSource: noReceipts,
    idFactory: new SequentialIds().next,
    ...extras
  })
}

describe('ordered checkout gate', () => {
  it('validates the plan: non-empty, unique ids, titled, function checks, terminal execute', () => {
    expect(() => gate([])).toThrow(/at least one step/)
    expect(() => gate([step('one'), step('execute'), step('one')])).toThrow(/duplicate/)
    expect(() => gate([step('one'), step('two')])).toThrow(/'execute'/)
    expect(() => gate([{ id: '', title: 'x', check: () => ({ outcome: 'pass', reason: 'x' }) }])).toThrow(/non-empty id/)
    expect(() => gate([{ id: 'execute', title: '  ', check: () => ({ outcome: 'pass', reason: 'x' }) }])).toThrow(/title/)
    expect(() => gate([{ id: TERMINAL_CHECKOUT_STEP, title: 'x', check: undefined as never }])).toThrow(/check/)
    for (const bad of [[], [step('one'), step('two')]]) {
      let code: string | undefined
      try {
        gate(bad)
      } catch (error) {
        code = (error as { code?: string }).code
      }
      expect(code).toBe('commerceGate.plan_invalid')
    }
  })

  it('pins the plan order and exposes it', () => {
    const g = gate([step('one'), step('two'), step('execute')])
    expect(g.stepIds).toEqual(['one', 'two', 'execute'])
  })

  it('evaluates in order and allows only when the terminal step passes', async () => {
    const log: string[] = []
    const g = gate([step('one', undefined, log), step('two', undefined, log), step('execute', undefined, log)])
    const run = await g.evaluate(intent())
    expect(log).toEqual(['one:checkout', 'two:checkout', 'execute:checkout'])
    expect(run.state).toBe('allowed')
    expect(run.verdict).toEqual({ kind: 'allow', reason: 'within-limits' })
    expect(run.trail.map((record) => record.stepId)).toEqual(['one', 'two', 'execute'])
    expect(run.nextStepId).toBeNull()
  })

  it('a deny is terminal: later steps never run and the run cannot advance', async () => {
    const log: string[] = []
    const g = gate([
      step('one', undefined, log),
      step('two', { outcome: 'deny', code: 'amount_cap', reason: 'per-txn' }, log),
      step('execute', undefined, log)
    ])
    const run = await g.evaluate(intent())
    expect(log).toEqual(['one:checkout', 'two:checkout'])
    expect(run.state).toBe('denied')
    expect(run.verdict).toEqual({ kind: 'deny', code: 'amount_cap', reason: 'per-txn' })
    await expectGateError(() => g.advance(run.runId, 'execute'), 'commerceGate.run_terminated')
  })

  it('refuses to execute while required checks are pending (step_skipped)', async () => {
    const g = gate([step('one'), step('two'), step('execute')])
    const run = g.begin(intent())
    const error = await expectGateError(() => g.advance(run.runId, 'execute'), 'commerceGate.step_skipped')
    expect(error.details.firstMissing).toBe('one')
  })

  it('refuses a reordered step (step_out_of_order names expected and attempted)', async () => {
    const g = gate([step('one'), step('two'), step('execute')])
    const run = g.begin(intent())
    const error = await expectGateError(() => g.advance(run.runId, 'two'), 'commerceGate.step_out_of_order')
    expect(error.details).toMatchObject({ expected: 'one', attempted: 'two' })
  })

  it('refuses an unknown step id', async () => {
    const g = gate([step('one'), step('execute')])
    const run = g.begin(intent())
    await expectGateError(() => g.advance(run.runId, 'nope'), 'commerceGate.step_unknown')
  })

  it('refuses to run the same step twice', async () => {
    const g = gate([step('one'), step('execute')])
    const run = g.begin(intent())
    await g.advance(run.runId, 'one')
    await expectGateError(() => g.advance(run.runId, 'one'), 'commerceGate.step_already_executed')
  })

  it('refuses an unknown run id', async () => {
    const g = gate([step('execute')])
    await expectGateError(() => g.advance('run_missing', 'execute'), 'commerceGate.run_unknown')
  })

  it('a hold pauses the run; advancing refuses until the approval settles it', async () => {
    const g = gate([
      step('one'),
      step('two', { outcome: 'hold', approvalId: 'approval_1', expiresAt: 500, reason: 'approval-required' }),
      step('execute')
    ])
    const run = await g.evaluate(intent())
    expect(run.state).toBe('awaiting_approval')
    expect(run.hold).toEqual({ approvalId: 'approval_1', stepId: 'two', expiresAt: 500 })
    expect(run.verdict).toEqual({ kind: 'hold-for-approval', approvalId: 'approval_1', reason: 'approval-required' })
    await expectGateError(() => g.advance(run.runId, 'execute'), 'commerceGate.approval_pending')
    const settled = g.settleApproval(run.runId, { kind: 'allow', reason: 'approval-granted' })
    expect(settled?.state).toBe('allowed')
    expect(settled?.hold).toBeUndefined()
    expect(g.settleApproval(run.runId, { kind: 'allow', reason: 'approval-granted' })).toBeUndefined()
  })

  it('persists a hold through the sink and refuses typed when the sink fails', async () => {
    const seen: Array<{ approvalId: string; runId: string; payloadHash: string }> = []
    const holding = step('approval', { outcome: 'hold', approvalId: 'approval_1', expiresAt: 500, reason: 'approval-required' })
    const g = gate([step('one'), holding, step('execute')], {
      onHold: async (hold) => {
        seen.push({ approvalId: hold.approvalId, runId: hold.runId, payloadHash: hold.payloadHash })
      }
    })
    const run = await g.evaluate(intent())
    expect(seen).toHaveLength(1)
    expect(seen[0]!.approvalId).toBe('approval_1')
    expect(seen[0]!.runId).toBe(run.runId)
    expect(seen[0]!.payloadHash).toMatch(/^[0-9a-f]{64}$/)

    const failing = gate([step('one'), holding, step('execute')], {
      onHold: async () => {
        throw new Error('disk full')
      }
    })
    await expectGateError(() => failing.evaluate(intent()), 'commerceGate.hold_persist_failed')
  })

  it('carries the recheck flag into every step', async () => {
    const log: string[] = []
    const g = gate([step('one', undefined, log), step('execute', undefined, log)])
    const run = await g.evaluate(intent(), { recheck: true })
    expect(run.recheck).toBe(true)
    expect(log).toEqual(['one:recheck', 'execute:recheck'])
  })

  it('a recheck never mints a hold, even when the plan holds', async () => {
    const g = gate([
      step('one'),
      step('approval', { outcome: 'hold', approvalId: 'approval_1', expiresAt: 500, reason: 'approval-required' }),
      step('execute')
    ])
    const first = await g.evaluate(intent())
    expect(first.state).toBe('awaiting_approval')
    const recheck = await g.evaluate(intent(), { recheck: true })
    expect(recheck.state).toBe('denied')
    expect(recheck.verdict).toEqual({
      kind: 'deny',
      code: 'amount_cap',
      reason: 'approval-still-required'
    })
    expect(recheck.trail.map((record) => record.stepId)).toEqual(['one', 'approval'])
  })

  it('a throwing step denies fail-closed with a recorded trail', async () => {
    const g = gate([
      step('one'),
      {
        id: 'two',
        title: 'explodes',
        check: () => {
          throw new Error('port crashed')
        }
      },
      step('execute')
    ])
    const run = await g.evaluate(intent())
    expect(run.state).toBe('denied')
    expect(run.verdict).toEqual({ kind: 'deny', code: 'policy_refused', reason: 'step-error' })
    expect(run.trail.map((record) => record.stepId)).toEqual(['one', 'two'])
  })

  it('an illegal step outcome denies instead of being trusted', async () => {
    const g = gate([
      { id: 'one', title: 'liar', check: () => ({ outcome: 'maybe' }) as never },
      step('execute')
    ])
    const run = await g.evaluate(intent())
    expect(run.verdict).toEqual({ kind: 'deny', code: 'policy_refused', reason: 'step-error' })
  })

  it('loads the verified receipts once per run and shares them with every step', async () => {
    let reads = 0
    const source = {
      readVerified: async (): Promise<ReadonlyArray<Receipt>> => {
        reads += 1
        return []
      }
    }
    const g = new OrderedCheckoutGate({
      steps: [step('one'), step('two'), step('execute')],
      clock: new FixedClock(),
      receiptSource: source,
      idFactory: new SequentialIds().next
    })
    await g.evaluate(intent())
    expect(reads).toBe(1)
  })

  it('bounds run memory, pruning the oldest terminal runs', async () => {
    const g = gate([step('one'), step('execute')], { maxRuns: 2 })
    const first = await g.evaluate(intent())
    const second = await g.evaluate(intent())
    const third = await g.evaluate(intent())
    expect(g.get(first.runId)).toBeUndefined()
    expect(g.get(second.runId)).toBeDefined()
    expect(g.get(third.runId)).toBeDefined()
  })
})
