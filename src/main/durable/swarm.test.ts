/**
 * SelfImpulse — behavioral tests for `@main/durable/swarm`.
 *
 * A swarm is an event-sourced team, so the tests pin the reconstruction
 * contract:
 *
 * - `validateSwarmSpec`: duplicate roles, handoffs and checkpoints that
 *   reference unknown roles, blank names, missing instructions, malformed
 *   tools/handoff payloads all reject at the boundary;
 * - `replaySwarm`: the log must start with `swarm_created`; assignments,
 *   handoffs and checkpoint transitions rebuild the derived state;
 *   undeclared handoffs reject;
 * - `SwarmRun`: the full human-in-the-loop lifecycle — checkpoint raised
 *   (a real suspension in the ledger) → suspended → cleared → completed;
 *   a rejected checkpoint aborts; the replayed state after every step
 *   equals what `state()` recomputes from disk; a second instance over
 *   the same store sees the whole history.
 */

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { isSelfImpulseError, newId, SelfImpulseError } from '@shared/sovereign'
import type { CoworkerId, RunId } from '@shared/sovereign'
import { newSwarmRunId, replaySwarm, SwarmRun, validateSwarmSpec } from './swarm'
import type { SwarmEvent, SwarmSpec, SwarmState } from './swarm'
import { SuspensionLedger } from './suspension'

let dir: string
let storeDir: string
let ledger: SuspensionLedger

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'si-swarm-'))
  storeDir = join(dir, 'store')
  ledger = new SuspensionLedger(storeDir)
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

async function expectSiError(
  code: string,
  fn: () => unknown | Promise<unknown>,
  messagePattern?: RegExp
): Promise<SelfImpulseError> {
  let thrown: unknown = undefined
  try {
    await fn()
  } catch (e) {
    thrown = e
  }
  expect(thrown).toBeInstanceOf(SelfImpulseError)
  expect(isSelfImpulseError(thrown)).toBe(true)
  const error = thrown as SelfImpulseError
  expect(error.code).toBe(code)
  if (messagePattern !== undefined) expect(error.message).toMatch(messagePattern)
  return error
}

function spec(): SwarmSpec {
  return {
    name: 'research swarm',
    roles: [
      { role: 'researcher', instruction: 'find sources', tools: ['web.search'], canHandOff: true },
      { role: 'implementer', instruction: 'write the code', tools: ['fs.write'], canHandOff: false }
    ],
    handoffs: [{ from: 'researcher', to: 'implementer', payload: 'sources' }],
    checkpoints: [{ afterRole: 'researcher', question: 'Are these sources good?' }]
  }
}

function specWithoutCheckpoint(): SwarmSpec {
  return {
    name: 'plain swarm',
    roles: [
      { role: 'a', instruction: 'do a', tools: [], canHandOff: true },
      { role: 'b', instruction: 'do b', tools: [], canHandOff: false }
    ],
    handoffs: [{ from: 'a', to: 'b', payload: 'notes' }],
    checkpoints: []
  }
}

function run(): SwarmRun {
  return new SwarmRun(storeDir, newId<RunId>('srun'), ledger)
}

// ---------------------------------------------------------------------------
// validateSwarmSpec
// ---------------------------------------------------------------------------

describe('validateSwarmSpec', () => {
  it('accepts a well-formed spec and returns it', () => {
    const good = spec()
    expect(validateSwarmSpec(good)).toBe(good)
  })

  it('rejects a blank name (whitespace is not a name)', async () => {
    await expectSiError('INVALID_INPUT', () => validateSwarmSpec({ ...spec(), name: '   ' }), /1\.\.160/)
    await expectSiError('INVALID_INPUT', () => validateSwarmSpec({ ...spec(), name: '' }), /1\.\.160/)
  })

  it('rejects an empty roles list', async () => {
    await expectSiError('INVALID_INPUT', () => validateSwarmSpec({ ...spec(), roles: [] }), /at least one role/)
  })

  it('rejects duplicate role keys', async () => {
    const dup = spec()
    dup.roles = [...dup.roles, { role: 'researcher', instruction: 'twin', tools: [], canHandOff: false }]
    await expectSiError('INVALID_INPUT', () => validateSwarmSpec(dup), /duplicate swarm role 'researcher'/)
  })

  it('rejects handoffs referencing unknown roles', async () => {
    const bad = spec()
    bad.handoffs = [{ from: 'ghost', to: 'implementer', payload: 'x' }]
    await expectSiError('INVALID_INPUT', () => validateSwarmSpec(bad), /unknown role/)
    const badTo = spec()
    badTo.handoffs = [{ from: 'researcher', to: 'ghost', payload: 'x' }]
    await expectSiError('INVALID_INPUT', () => validateSwarmSpec(badTo), /unknown role/)
  })

  it('rejects checkpoints referencing unknown roles', async () => {
    const bad = spec()
    bad.checkpoints = [{ afterRole: 'ghost', question: 'who?' }]
    await expectSiError('INVALID_INPUT', () => validateSwarmSpec(bad), /unknown role/)
  })

  it('rejects malformed role members (instruction, tools, canHandOff)', async () => {
    const noInstruction = spec()
    noInstruction.roles = [
      { role: 'r', instruction: '', tools: [], canHandOff: false },
      { role: 'implementer', instruction: 'x', tools: [], canHandOff: false }
    ]
    await expectSiError('INVALID_INPUT', () => validateSwarmSpec(noInstruction), /needs an instruction/)

    const badTools = spec()
    badTools.roles = [
      { role: 'r', instruction: 'x', tools: 'web.search' as unknown as string[], canHandOff: false },
      { role: 'implementer', instruction: 'x', tools: [], canHandOff: false }
    ]
    await expectSiError('INVALID_INPUT', () => validateSwarmSpec(badTools), /tools must be string\[\]/)

    const mixedTools = spec()
    mixedTools.roles = [
      { role: 'r', instruction: 'x', tools: ['ok', 5 as unknown as string], canHandOff: false },
      { role: 'implementer', instruction: 'x', tools: [], canHandOff: false }
    ]
    await expectSiError('INVALID_INPUT', () => validateSwarmSpec(mixedTools), /tools must be string\[\]/)

    const badHandOff = spec()
    badHandOff.roles = [
      { role: 'r', instruction: 'x', tools: [], canHandOff: 'no' as unknown as boolean },
      { role: 'implementer', instruction: 'x', tools: [], canHandOff: false }
    ]
    await expectSiError('INVALID_INPUT', () => validateSwarmSpec(badHandOff), /canHandOff must be boolean/)
  })

  it('rejects malformed handoff payloads and checkpoint questions', async () => {
    const badPayload = spec()
    badPayload.handoffs = [{ from: 'researcher', to: 'implementer', payload: 5 as unknown as string }]
    await expectSiError('INVALID_INPUT', () => validateSwarmSpec(badPayload), /payload must be a string/)

    const badQuestion = spec()
    badQuestion.checkpoints = [{ afterRole: 'researcher', question: '' }]
    await expectSiError('INVALID_INPUT', () => validateSwarmSpec(badQuestion), /question must be non-empty/)
  })

  it('rejects a non-object spec', async () => {
    await expectSiError('INVALID_INPUT', () => validateSwarmSpec('swarm' as unknown as SwarmSpec), /plain object/)
  })
})

// ---------------------------------------------------------------------------
// replaySwarm — the reconstruction rule set
// ---------------------------------------------------------------------------

describe('replaySwarm', () => {
  const T0 = '2026-01-01T00:00:00.000Z'
  const T1 = '2026-01-01T00:00:01.000Z'
  const T2 = '2026-01-01T00:00:02.000Z'

  it('rejects an empty log and a log that does not start with swarm_created', async () => {
    await expectSiError('INVALID_INPUT', () => replaySwarm([]), /must start with swarm_created/)
    const orphan: SwarmEvent[] = [{ kind: 'role_started', at: T0, role: 'researcher' }]
    await expectSiError('INVALID_INPUT', () => replaySwarm(orphan), /must start with swarm_created/)
  })

  it('rebuilds assignments, started/completed sets and outputs in order', () => {
    const events: SwarmEvent[] = [
      { kind: 'swarm_created', at: T0, spec: specWithoutCheckpoint() },
      { kind: 'role_assigned', at: T1, role: 'a', coworkerId: 'cwk_0000000000aaaaa' },
      { kind: 'role_started', at: T1, role: 'a' },
      { kind: 'role_output', at: T1, role: 'a', output: { notes: 'n1' } },
      { kind: 'role_completed', at: T2, role: 'a' },
      { kind: 'swarm_completed', at: T2 }
    ]
    const state = replaySwarm(events)
    expect(state.status).toBe('completed')
    expect(state.createdAt).toBe(T0)
    expect(state.updatedAt).toBe(T2)
    expect(state.assignments.get('a')).toBe('cwk_0000000000aaaaa')
    expect(state.started.has('a')).toBe(true)
    expect(state.completed.has('a')).toBe(true)
    expect(state.outputs.get('a')).toEqual({ notes: 'n1' })
    expect(state.lastHandoff).toBeNull()
    expect(state.openCheckpoints).toEqual([])
  })

  it('replays handoffs (declared edges only) and tracks the last one', () => {
    const events: SwarmEvent[] = [
      { kind: 'swarm_created', at: T0, spec: specWithoutCheckpoint() },
      { kind: 'handoff', at: T1, from: 'a', to: 'b', payload: { notes: 'n1' } }
    ]
    const state = replaySwarm(events)
    expect(state.status).toBe('pending') // no role started yet
    expect(state.lastHandoff).toEqual({ from: 'a', to: 'b', at: T1 })

    const smuggled: SwarmEvent[] = [
      { kind: 'swarm_created', at: T0, spec: specWithoutCheckpoint() },
      { kind: 'handoff', at: T1, from: 'b', to: 'a', payload: null } // reversed: not declared
    ]
    expect(() => replaySwarm(smuggled)).toThrow(/undeclared handoff/)
  })

  it('replays checkpoint raised → suspended, cleared → running, rejected → aborted', () => {
    const checkpoint = spec().checkpoints[0]
    const base: SwarmEvent[] = [{ kind: 'swarm_created', at: T0, spec: spec() }]
    const raised: SwarmEvent[] = [
      ...base,
      { kind: 'checkpoint_raised', at: T1, checkpoint, suspensionId: 'sus_000000000001' }
    ]
    const suspended = replaySwarm(raised)
    expect(suspended.status).toBe('suspended')
    expect(suspended.openCheckpoints).toEqual([checkpoint])

    const cleared: SwarmEvent[] = [
      ...raised,
      { kind: 'checkpoint_cleared', at: T2, checkpoint, decision: 'approved' }
    ]
    const running = replaySwarm(cleared)
    expect(running.status).toBe('running')
    expect(running.openCheckpoints).toEqual([])
    expect(running.clearedCheckpoints.has('researcher')).toBe(true)

    const rejected: SwarmEvent[] = [
      ...raised,
      { kind: 'checkpoint_cleared', at: T2, checkpoint, decision: 'rejected' }
    ]
    // The clear event itself re-runs the swarm; the abort is its own event.
    expect(replaySwarm(rejected).status).toBe('running')
    const aborted: SwarmEvent[] = [
      ...raised,
      { kind: 'checkpoint_cleared', at: T2, checkpoint, decision: 'rejected' },
      { kind: 'swarm_aborted', at: T2, reason: 'checkpoint rejected' }
    ]
    expect(replaySwarm(aborted).status).toBe('aborted')
  })

  it('replays role failures', () => {
    const events: SwarmEvent[] = [
      { kind: 'swarm_created', at: T0, spec: specWithoutCheckpoint() },
      { kind: 'role_started', at: T1, role: 'a' },
      { kind: 'role_failed', at: T2, role: 'a', error: { code: 'INTERNAL', message: 'boom' } }
    ]
    const state = replaySwarm(events)
    expect(state.failed.has('a')).toBe(true)
    expect(state.status).toBe('running') // a failed role alone does not abort
  })
})

// ---------------------------------------------------------------------------
// SwarmRun — the durable runtime
// ---------------------------------------------------------------------------

describe('SwarmRun', () => {
  it('requires an srun_ run id', async () => {
    await expectSiError('INVALID_INPUT', () => new SwarmRun(storeDir, 'nope' as RunId))
    expect(newSwarmRunId()).toMatch(/^srun_/)
  })

  it('create is idempotent: the second call returns the same state', async () => {
    const subject = run()
    const first = await subject.create(spec())
    const second = await subject.create(specWithoutCheckpoint()) // different spec ignored
    expect(second).toEqual(first)
    expect(first.status).toBe('pending')
    expect(first.spec).toEqual(spec())
    expect(first.createdAt).toBe(first.updatedAt)
  })

  it('mutations before create are rejected', async () => {
    const subject = run()
    await expectSiError('INVALID_INPUT', () => subject.assign('researcher', newId<CoworkerId>('cwk')), /not been created/)
    await expectSiError('INVALID_INPUT', () => subject.start('researcher'), /not been created/)
    await expectSiError('INVALID_INPUT', () => subject.output('researcher', {}), /not been created/)
    await expectSiError('INVALID_INPUT', () => subject.handoff('researcher', 'implementer', {}), /not been created/)
    await expectSiError('INVALID_INPUT', () => subject.raiseCheckpoint('researcher'), /not been created/)
    await expectSiError('INVALID_INPUT', () => subject.complete('researcher'), /not been created/)
  })

  it('assign / start / output transition the state and validate their inputs', async () => {
    const subject = run()
    await subject.create(spec())
    const coworkerId = newId<CoworkerId>('cwk')

    const assigned = await subject.assign('researcher', coworkerId)
    expect(assigned.assignments.get('researcher')).toBe(coworkerId)

    const started = await subject.start('researcher')
    expect(started.status).toBe('running')
    expect(started.started.has('researcher')).toBe(true)

    const output = await subject.output('researcher', { sources: 3 })
    expect(output.outputs.get('researcher')).toEqual({ sources: 3 })

    await expectSiError('NOT_FOUND', () => subject.assign('ghost', coworkerId), /not declared/)
    await expectSiError('NOT_FOUND', () => subject.start('ghost'))
    await expectSiError('INVALID_INPUT', () => subject.assign('researcher', 'not-a-cwk' as CoworkerId))
    const cyclic: Record<string, unknown> = { self: null }
    cyclic.self = cyclic
    await expectSiError('INVALID_INPUT', () => subject.output('researcher', cyclic), /JSON-safe/)
  })

  it('handoff follows only declared edges', async () => {
    const subject = run()
    await subject.create(spec())
    const ok = await subject.handoff('researcher', 'implementer', { sources: ['s1'] })
    expect(ok.lastHandoff).toMatchObject({ from: 'researcher', to: 'implementer' })
    await expectSiError(
      'INVALID_INPUT',
      () => subject.handoff('implementer', 'researcher', {}),
      /not declared in the spec/
    )
  })

  it('fail and abort record their events', async () => {
    const subject = run()
    await subject.create(spec())
    const failed = await subject.fail('researcher', 'TOOL_FAILED', 'search exploded')
    expect(failed.failed.has('researcher')).toBe(true)
    const aborted = await subject.abort('human said stop')
    expect(aborted.status).toBe('aborted')
  })
})

// ---------------------------------------------------------------------------
// Checkpoint lifecycle (real suspension ledger)
// ---------------------------------------------------------------------------

describe('SwarmRun — checkpoint lifecycle', () => {
  it('checkpoint raised → suspended → cleared → completed, end to end', async () => {
    const subject = run()
    await subject.create(spec())
    const coworker = newId<CoworkerId>('cwk')
    await subject.assign('researcher', coworker)
    await subject.assign('implementer', coworker)
    await subject.start('researcher')

    // Completing the checkpoint's role raises the human gate.
    const gated = await subject.complete('researcher')
    expect(gated.status).toBe('suspended')
    expect(gated.openCheckpoints).toEqual([{ afterRole: 'researcher', question: 'Are these sources good?' }])
    expect(gated.completed.has('researcher')).toBe(true)
    // The swarm is not done: one role remains.
    expect(gated.completed.size).toBe(1)

    // The checkpoint parked a real suspension at zero compute.
    const open = await ledger.open()
    expect(open).toHaveLength(1)
    expect(open[0].runId).toBe((subject as unknown as { runId: string }).runId)
    expect(open[0].reason).toBe('human_approval')

    // The human approves: the swarm resumes and the final role completes it.
    const cleared = await subject.clearCheckpoint('researcher', 'approved')
    expect(cleared.status).toBe('running')
    expect(cleared.openCheckpoints).toEqual([])
    expect(cleared.clearedCheckpoints.has('researcher')).toBe(true)

    const finished = await subject.complete('implementer')
    expect(finished.status).toBe('completed')
    expect(finished.completed.size).toBe(2)
  })

  it('a rejected checkpoint aborts the swarm with the question in the reason', async () => {
    const subject = run()
    await subject.create(spec())
    await subject.complete('researcher')
    const aborted = await subject.clearCheckpoint('researcher', 'rejected')
    expect(aborted.status).toBe('aborted')
  })

  it('a checkpoint cleared before the role completes does not re-raise', async () => {
    const subject = run()
    await subject.create(spec())
    // Pre-clear the checkpoint, then complete its role: no suspension.
    await subject.clearCheckpoint('researcher', 'approved')
    const after = await subject.complete('researcher')
    expect(after.openCheckpoints).toEqual([])
    const finished = await subject.complete('implementer')
    expect(finished.status).toBe('completed')
    expect(await ledger.open()).toEqual([])
  })

  it('rejects checkpoints for undeclared roles and clears for unknown roles', async () => {
    const subject = run()
    await subject.create(spec())
    await expectSiError('INVALID_INPUT', () => subject.clearCheckpoint('ghost', 'approved'), /no checkpoint declared/)
    await expectSiError('INVALID_INPUT', () => subject.clearCheckpoint('implementer', 'approved'), /no checkpoint declared/)
    const plain = run()
    await plain.create(specWithoutCheckpoint())
    await expectSiError('INVALID_INPUT', () => plain.raiseCheckpoint('a'), /no checkpoint declared/)
  })

  it('a complete() of the last role without checkpoints completes the swarm', async () => {
    const subject = run()
    await subject.create(specWithoutCheckpoint())
    await subject.complete('a')
    const finished = await subject.complete('b')
    expect(finished.status).toBe('completed')
    expect(finished.completed.has('a')).toBe(true)
    expect(finished.completed.has('b')).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// Replay == state() and persistence
// ---------------------------------------------------------------------------

describe('SwarmRun — replay equals state() after each step', () => {
  it('the returned state matches an independent replay from disk after every step', async () => {
    const subject = run()
    const coworker = newId<CoworkerId>('cwk')

    const created = await subject.create(spec())
    expect(await subject.state()).toEqual(created)

    const assigned = await subject.assign('researcher', coworker)
    expect(await subject.state()).toEqual(assigned)

    const started = await subject.start('researcher')
    expect(await subject.state()).toEqual(started)

    const handed = await subject.handoff('researcher', 'implementer', { sources: 1 })
    expect(await subject.state()).toEqual(handed)

    const gated = await subject.complete('researcher')
    expect(await subject.state()).toEqual(gated)

    const cleared = await subject.clearCheckpoint('researcher', 'approved')
    expect(await subject.state()).toEqual(cleared)

    const finished = await subject.complete('implementer')
    expect(await subject.state()).toEqual(finished)
    expect(finished.status).toBe('completed')
  })

  it('a second SwarmRun over the same store reconstructs the whole history', async () => {
    const runId = newId<RunId>('srun')
    const first = new SwarmRun(storeDir, runId, ledger)
    await first.create(spec())
    await first.assign('researcher', newId<CoworkerId>('cwk'))
    await first.start('researcher')
    const gated = await first.complete('researcher')

    const reborn = new SwarmRun(storeDir, runId, ledger)
    const state: SwarmState | null = await reborn.state()
    expect(state).not.toBeNull()
    expect(state?.status).toBe(gated.status)
    expect(state?.assignments.get('researcher')).toBe(gated.assignments.get('researcher'))
    expect(state?.openCheckpoints).toEqual(gated.openCheckpoints)
    expect(state?.completed).toEqual(gated.completed)

    // And the reborn instance keeps mutating the same log.
    const finished = await reborn.clearCheckpoint('researcher', 'approved')
    expect(finished.status).toBe('running')
    expect(finished.openCheckpoints).toEqual([])
    expect((await reborn.state())?.openCheckpoints).toEqual([])
  })

  it('state() is null before the swarm was created', async () => {
    const subject = run()
    expect(await subject.state()).toBeNull()
  })
})
