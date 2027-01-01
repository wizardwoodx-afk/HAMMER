/**
 * The bounded company heartbeat pass: one dispatch per due wake, refusals
 * recorded with a deferred retry, kill switch respected, restart reconciled,
 * and a runtime that throws never escapes the tick.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CompanyService, type CompanyResult } from './service'
import { CompanyStore } from './store'
import { runCompanyHeartbeatPass, type CompanyHeartbeatPassOptions } from './tick'
import type { CompanyRuntimePort, HeartbeatDispatchRequest } from './ports'
import type { AgentMember, Organization } from './schemas'

const NOW = '2026-01-02T03:04:05.000Z'

let dirs: string[] = []
let sequence = 0

afterEach(async () => {
  for (const dir of dirs) await fs.rm(dir, { recursive: true, force: true })
  dirs = []
  sequence = 0
})

async function tempDir(): Promise<string> {
  const dir = await fs.mkdtemp(join(tmpdir(), 'si-company-tick-'))
  dirs.push(dir)
  return dir
}

async function makeService(
  options: { dir?: string; runtime?: CompanyRuntimePort } = {}
): Promise<{ service: CompanyService; dir: string }> {
  const dir = options.dir ?? (await tempDir())
  const service = new CompanyService({
    store: new CompanyStore({ dir }),
    runtime: options.runtime,
    clock: () => NOW,
    idFactory: (prefix) => `${prefix}_${++sequence}`
  })
  return { service, dir }
}

function expectValue<T>(result: CompanyResult<T>): T {
  if (!result.ok) throw new Error(`expected success, got ${result.code}: ${result.message}`)
  return result.value
}

async function createOrganization(service: CompanyService): Promise<Organization> {
  return expectValue(await service.createOrganization({ name: 'Impulse Labs' }))
}

async function addRoot(service: CompanyService, organizationId: string, name = 'Ada'): Promise<AgentMember> {
  return expectValue(
    await service.addAgent(organizationId, {
      name,
      role: 'chief-of-staff',
      title: 'Chief of Staff',
      capabilities: ['mission.dispatch']
    })
  )
}

function runtimeThat(
  answer: (request: HeartbeatDispatchRequest) => Promise<{ accepted: boolean; runId?: string; reason?: string }>
): { port: CompanyRuntimePort; requests: HeartbeatDispatchRequest[] } {
  const requests: HeartbeatDispatchRequest[] = []
  return {
    requests,
    port: {
      async dispatchHeartbeat(request) {
        requests.push(request)
        return answer(request)
      }
    }
  }
}

function pass(
  service: CompanyService,
  options: Partial<CompanyHeartbeatPassOptions> = {}
): ReturnType<typeof runCompanyHeartbeatPass> {
  return runCompanyHeartbeatPass({
    service,
    now: () => NOW,
    taskStatus: () => 'running',
    ...options
  })
}

describe('company heartbeat pass', () => {
  it('dispatches a due heartbeat exactly once', async () => {
    const runtime = runtimeThat(async () => ({ accepted: true, runId: 'run_1' }))
    const { service } = await makeService({ runtime: runtime.port })
    const organization = await createOrganization(service)
    const agent = await addRoot(service, organization.id)
    const heartbeat = expectValue(
      await service.requestHeartbeat(organization.id, { agentId: agent.id, trigger: 'manual' })
    )

    const first = await pass(service)
    expect(first.dispatched).toEqual([
      { heartbeatId: heartbeat.id, agentId: agent.id, runId: 'run_1', approvalId: null }
    ])
    expect(runtime.requests).toHaveLength(1)

    const second = await pass(service)
    expect(second.dispatched).toEqual([])
    expect(runtime.requests).toHaveLength(1)
    expect((await service.listHeartbeats(organization.id))[0]).toMatchObject({
      status: 'dispatched',
      runId: 'run_1',
      attempts: 1
    })
  })

  it('honours the per-tick cap across agents and organizations', async () => {
    const runtime = runtimeThat(async () => ({ accepted: true, runId: 'run_1' }))
    const { service } = await makeService({ runtime: runtime.port })
    const organization = await createOrganization(service)
    const root = await addRoot(service, organization.id)
    const child = expectValue(
      await service.addAgent(organization.id, { name: 'Grace', role: 'engineer', reportsTo: root.id })
    )
    expectValue(await service.requestHeartbeat(organization.id, { agentId: root.id, trigger: 'manual' }))
    expectValue(await service.requestHeartbeat(organization.id, { agentId: child.id, trigger: 'comment' }))
    const second = await createOrganization(service)
    const secondRoot = await addRoot(service, second.id, 'Borg')
    expectValue(await service.requestHeartbeat(second.id, { agentId: secondRoot.id, trigger: 'manual' }))

    for (let tick = 0; tick < 3; tick++) {
      expect((await pass(service, { maxPerTick: 1 })).dispatched).toHaveLength(1)
    }
    expect(runtime.requests).toHaveLength(3)
    expect((await pass(service, { maxPerTick: 1 })).dispatched).toHaveLength(0)
  })

  it('records a budget refusal without dispatching and without retrying immediately', async () => {
    const runtime = runtimeThat(async () => ({ accepted: true, runId: 'run_1' }))
    const { service } = await makeService({ runtime: runtime.port })
    const organization = await createOrganization(service)
    const agent = await addRoot(service, organization.id)
    expectValue(await service.setBudget(organization.id, { scope: 'company', limitCents: 100 }))
    expectValue(await service.recordSpend(organization.id, { amountCents: 100, reason: 'Already spent' }))
    expectValue(await service.requestHeartbeat(organization.id, { agentId: agent.id, trigger: 'manual' }))

    const report = await pass(service)
    expect(runtime.requests).toHaveLength(0)
    expect(report.refused).toHaveLength(1)
    expect(report.refused[0].reason).toMatch(/budget is exhausted/)
    expect(report.errors).toEqual([])

    const heartbeat = (await service.listHeartbeats(organization.id))[0]
    expect(heartbeat.status).toBe('queued')
    expect(heartbeat.attempts).toBe(1)
    expect(Date.parse(heartbeat.scheduledFor ?? '')).toBeGreaterThan(Date.parse(NOW))
    const kinds = (await service.listActivity(organization.id)).map((entry) => entry.kind)
    expect(kinds).toContain('heartbeat.refused')

    // Same instant, next tick: the deferred wake is not selected again.
    expect((await pass(service)).dispatched).toHaveLength(0)
    expect(runtime.requests).toHaveLength(0)
  })

  it('does nothing while the kill switch is engaged', async () => {
    const runtime = runtimeThat(async () => ({ accepted: true, runId: 'run_1' }))
    const { service } = await makeService({ runtime: runtime.port })
    const organization = await createOrganization(service)
    const agent = await addRoot(service, organization.id)
    expectValue(await service.requestHeartbeat(organization.id, { agentId: agent.id, trigger: 'manual' }))

    const report = await pass(service, { isKilled: () => true })
    expect(report.skipped).toBe('kill-switch')
    expect(runtime.requests).toHaveLength(0)
    expect((await service.listHeartbeats(organization.id))[0]).toMatchObject({ status: 'queued', attempts: 0 })
  })

  it('reads a thrown kill switch as engaged', async () => {
    const runtime = runtimeThat(async () => ({ accepted: true, runId: 'run_1' }))
    const { service } = await makeService({ runtime: runtime.port })
    const organization = await createOrganization(service)
    const agent = await addRoot(service, organization.id)
    expectValue(await service.requestHeartbeat(organization.id, { agentId: agent.id, trigger: 'manual' }))

    const logs: string[] = []
    const report = await pass(service, {
      isKilled: () => {
        throw new Error('gate unreadable')
      },
      log: (message) => logs.push(message)
    })
    expect(report.skipped).toBe('kill-switch')
    expect(runtime.requests).toHaveLength(0)
    expect(logs.join(' ')).toMatch(/kill switch/)
  })

  it('records a runtime refusal and backs it off', async () => {
    const runtime = runtimeThat(async () => ({ accepted: false, reason: 'agent busy' }))
    const { service } = await makeService({ runtime: runtime.port })
    const organization = await createOrganization(service)
    const agent = await addRoot(service, organization.id)
    expectValue(await service.requestHeartbeat(organization.id, { agentId: agent.id, trigger: 'comment' }))

    const report = await pass(service)
    expect(report.refused[0]).toMatchObject({ agentId: agent.id, reason: 'agent busy' })
    const heartbeat = (await service.listHeartbeats(organization.id))[0]
    expect(heartbeat).toMatchObject({ status: 'queued', attempts: 1 })
    expect(Date.parse(heartbeat.scheduledFor ?? '')).toBeGreaterThan(Date.parse(NOW))
  })

  it('reconciles a dispatched heartbeat after restart instead of re-running it', async () => {
    const runtime = runtimeThat(async () => ({ accepted: true, runId: 'run_1' }))
    const { service, dir } = await makeService({ runtime: runtime.port })
    const organization = await createOrganization(service)
    const agent = await addRoot(service, organization.id)
    const heartbeat = expectValue(
      await service.requestHeartbeat(organization.id, { agentId: agent.id, trigger: 'assignment' })
    )
    await pass(service)
    expect((await service.listHeartbeats(organization.id))[0].status).toBe('dispatched')

    const restarted = await makeService({
      dir,
      runtime: runtimeThat(async () => {
        throw new Error('must not dispatch after restart')
      }).port
    })
    const report = await pass(restarted.service, { taskStatus: () => 'done' })

    expect(report.reconciled).toEqual([
      { organizationId: organization.id, heartbeatId: heartbeat.id, runId: 'run_1', resolvedAs: 'completed' }
    ])
    expect((await restarted.service.listHeartbeats(organization.id))[0]).toMatchObject({
      status: 'completed',
      runId: 'run_1'
    })
  })

  it('fails a dispatched heartbeat whose task vanished', async () => {
    const runtime = runtimeThat(async () => ({ accepted: true, runId: 'run_gone' }))
    const { service } = await makeService({ runtime: runtime.port })
    const organization = await createOrganization(service)
    const agent = await addRoot(service, organization.id)
    expectValue(await service.requestHeartbeat(organization.id, { agentId: agent.id, trigger: 'manual' }))
    await pass(service)

    const report = await pass(service, { taskStatus: () => 'missing' })
    expect(report.reconciled[0].resolvedAs).toBe('failed')
    expect((await service.listHeartbeats(organization.id))[0].status).toBe('failed')
  })

  it('survives a runtime that throws', async () => {
    const runtime = runtimeThat(async () => {
      throw new Error('engine offline')
    })
    const { service } = await makeService({ runtime: runtime.port })
    const organization = await createOrganization(service)
    const agent = await addRoot(service, organization.id)
    expectValue(await service.requestHeartbeat(organization.id, { agentId: agent.id, trigger: 'manual' }))

    const report = await pass(service)
    expect(report.errors).toEqual([])
    expect(report.refused[0].reason).toMatch(/engine offline/)
    expect((await service.listHeartbeats(organization.id))[0]).toMatchObject({ status: 'queued', attempts: 1 })
  })

  it('survives a corrupt company document', async () => {
    const runtime = runtimeThat(async () => ({ accepted: true, runId: 'run_1' }))
    const { service, dir } = await makeService({ runtime: runtime.port })
    const organization = await createOrganization(service)
    await fs.writeFile(join(dir, `${organization.id}.json`), '{not json', 'utf8')
    // A fresh service has no warm cache and must read the broken file.
    const fresh = await makeService({ dir, runtime: runtime.port })

    const report = await pass(fresh.service)
    expect(report.errors).toHaveLength(1)
    expect(report.errors[0]).toMatch(/not valid JSON/)
  })
})
