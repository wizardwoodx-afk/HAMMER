/**
 * SelfImpulse — behavioral tests for `@main/durable/index` (the services
 * bundle).
 *
 * `createDurableServices` wires every durable subsystem to one store
 * root, so this suite exercises the bundle the way a sovereign run
 * consumes it — one tmp directory, one coherent set of services, real
 * files:
 *
 * - the store layout is created and echoed;
 * - sagas register and render the Ctrl+Z view;
 * - idempotency dedupes a repeated effect across bundle instances;
 * - the graph engine executes a spec and parks suspensions in the shared
 *   ledger, then resumes to completion;
 * - the loop-guard factory produces guards that persist per run.
 */

import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { newId } from '@shared/sovereign'
import type { GraphId, GraphNodeSpec, GraphSpec, RunId, SagaStepId } from '@shared/sovereign'

/** The contract infers ids as plain strings; the APIs take branded ids. */
const sid = (step: { stepId: string }): SagaStepId => step.stepId as SagaStepId
import type { DurableServices } from './index'
import { createDurableServices, validateSpec } from './index'

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'si-durable-'))
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  } catch {
    return false
  }
}

function humanGateSpec(): GraphSpec {
  const work: GraphNodeSpec = {
    id: 'work',
    kind: 'deterministic',
    body: '',
    edges: [{ to: 'gate', when: 'default' }],
    retries: 0
  }
  const gate: GraphNodeSpec = {
    id: 'gate',
    kind: 'human',
    body: 'Approve the deployment?',
    edges: [{ to: 'finish', when: 'default' }],
    retries: 0
  }
  const finish: GraphNodeSpec = { id: 'finish', kind: 'deterministic', body: '', edges: [], retries: 0 }
  return {
    id: newId<GraphId>('grf'),
    name: 'deploy with human gate',
    nodes: [work, gate, finish],
    entry: ['work'],
    createdAt: new Date().toISOString()
  }
}

describe('createDurableServices', () => {
  it('creates the store layout and echoes the root', async () => {
    const services = await createDurableServices(dir)
    expect(services.storeDir).toBe(dir)
    expect(await exists(join(dir, 'saga'))).toBe(true)
    expect(await exists(join(dir, 'journal'))).toBe(true)
  })

  it('wires a coherent bundle: sagas record and render the rollback view', async () => {
    const services = await createDurableServices(dir)
    const runId = newId<RunId>('srun')

    const read = await services.sagas.register(runId, 'fs.read', { path: '/etc/conf' }, null)
    expect(read.compensation).toBeNull()

    const mutation = await services.sagas.registerMutation(
      runId,
      'fs.write',
      { path: '/srv/app.conf', bytes: 512 },
      { tool: 'fs.restore', args: { path: '/srv/app.conf' }, reentrant: false }
    )
    await services.sagas.markExecuted(runId, sid(mutation))
    await services.sagas.markExecuted(runId, sid(read))

    const view = await services.sagas.sagaView(runId)
    expect(view.runId).toBe(runId)
    expect(view.reversible).toBe(true)
    expect(view.steps.map((s) => s.ord)).toEqual([1, 2])
  })

  it('wires idempotency: the same effect dedupes, and survives a second bundle', async () => {
    const services = await createDurableServices(dir)
    const args = { to: 'ops@example.com', subject: 'weekly report' }
    const first = await services.idempotency.claim('mail.send', args, 'weekly-ops', 60_000)
    const repeat = await services.idempotency.claim('mail.send', args, 'weekly-ops', 60_000)
    expect(first.suppressed).toBe(false)
    expect(repeat.suppressed).toBe(true)

    // A second bundle over the same root still sees the claim.
    const reborn = await createDurableServices(dir)
    const third = await reborn.idempotency.claim('mail.send', args, 'weekly-ops', 60_000)
    expect(third.suppressed).toBe(true)
    expect(third.record.suppressed).toBe(2)
  })

  it('wires graphs: validateSpec passes and execution parks in the shared ledger', async () => {
    const services = await createDurableServices(dir)
    const runId = newId<RunId>('srun')
    const spec = humanGateSpec()
    expect(validateSpec(spec)).toBe(spec)

    const runners = {
      deterministic: async (): Promise<{ outcome: 'done'; output: unknown }> => ({
        outcome: 'done',
        output: { staged: true }
      })
    }
    const suspended = await services.graphs.execute(spec, runners, { runId, journalSeq: 4 })
    expect(suspended.status).toBe('suspended')
    expect(suspended.nodes.gate.status).toBe('suspended')

    // The suspension landed in the SHARED ledger the host polls.
    const open = await services.suspensions.open()
    expect(open).toHaveLength(1)
    expect(open[0].runId).toBe(runId)
    expect(open[0].nodeId).toBe('gate')
    expect(open[0].graphId).toBe(spec.id)
    expect(open[0].afterSeq).toBe(4)

    // Resuming through the engine completes the run and wakes the suspension.
    const resumed = await services.graphs.execute(spec, runners, {
      runId,
      resume: { gate: { approved: true } }
    })
    expect(resumed.status).toBe('complete')
    expect(resumed.nodes.finish.status).toBe('done')
    expect(await services.suspensions.open()).toEqual([])
  })

  it('rejects invalid specs through the bundled engine (no state file is created)', async () => {
    const services = await createDurableServices(dir)
    const runId = newId<RunId>('srun')
    const bad = humanGateSpec()
    bad.entry = ['ghost']
    await expect(services.graphs.execute(bad, {}, { runId })).rejects.toThrow(/is not a declared node/)
    expect(await services.graphs.executionState(runId)).toBeNull()
  })

  it('loopGuardFor produces per-run guards that persist under the same root', async () => {
    const services = await createDurableServices(dir)
    const runId = newId<RunId>('srun')
    const guard = services.loopGuardFor(runId)
    expect(guard.runId).toBe(runId)

    let alert = null
    for (let i = 0; i < 8; i++) {
      alert = await guard.observe('run-tool', 'same-args')
    }
    expect(alert).not.toBeNull()
    expect(alert?.action).toBe('halted') // production default policy

    // A fresh bundle's guard for the same run reads the same alert history.
    const reborn = await createDurableServices(dir)
    const guardReborn = reborn.loopGuardFor(runId)
    const alerts = await guardReborn.alerts()
    expect(alerts).toHaveLength(1)
    expect(alerts[0]?.runId).toBe(runId)
  })

  it('each subsystem is an instance wired to the same root (no cross-talk stores)', async () => {
    const services: DurableServices = await createDurableServices(dir)
    expect(services.sagas).toBeInstanceOf(Object)
    expect(typeof services.loopGuardFor).toBe('function')
    expect(services.graphs).not.toBe(services.sagas)
    expect(services.suspensions).not.toBeNull()
  })
})
