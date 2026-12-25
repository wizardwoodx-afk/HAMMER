/**
 * The company control plane, tested where it can actually be wrong:
 * the reporting tree, tenant boundaries, budget arithmetic, heartbeat
 * selection and what survives a round-trip through disk.
 *
 * Every service test runs against a real temporary directory with an
 * injected clock and id factory, so the assertions are about the model, not
 * about wall-clock luck.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CompanyService, type CompanyFailure, type CompanyResult, type HeartbeatDispatchReport } from './service'
import { CompanyStore, CompanyStoreError } from './store'
import { reportingTreeProblems } from './tree'
import { selectDueHeartbeats } from './heartbeat'
import type { CompanyRuntimePort, HeartbeatDispatchRequest } from './ports'
import type { AgentMember, Heartbeat, Organization } from './schemas'

const NOW = '2026-01-02T03:04:05.000Z'
const EARLIER = '2026-01-02T03:00:00.000Z'
const LATER = '2026-01-02T04:00:00.000Z'

let dirs: string[] = []
let sequence = 0

afterEach(async () => {
  for (const dir of dirs) await fs.rm(dir, { recursive: true, force: true })
  dirs = []
  sequence = 0
})

async function tempDir(): Promise<string> {
  const dir = await fs.mkdtemp(join(tmpdir(), 'si-company-'))
  dirs.push(dir)
  return dir
}

interface Harness {
  service: CompanyService
  store: CompanyStore
  dir: string
}

async function makeService(
  options: { dir?: string; runtime?: CompanyRuntimePort; clock?: () => string } = {}
): Promise<Harness> {
  const dir = options.dir ?? (await tempDir())
  const store = new CompanyStore({ dir })
  const service = new CompanyService({
    store,
    runtime: options.runtime,
    clock: options.clock ?? (() => NOW),
    idFactory: (prefix) => `${prefix}_${++sequence}`
  })
  return { service, store, dir }
}

function expectValue<T>(result: CompanyResult<T>): T {
  if (!result.ok) throw new Error(`expected success, got ${result.code}: ${result.message}`)
  return result.value
}

function expectFailure<T>(result: CompanyResult<T>): CompanyFailure {
  if (result.ok) throw new Error(`expected a refusal, got ${JSON.stringify(result.value)}`)
  return result
}

async function createOrganization(service: CompanyService, name = 'Impulse Labs'): Promise<Organization> {
  return expectValue(await service.createOrganization({ name }))
}

async function addRoot(service: CompanyService, organizationId: string, name = 'Ada'): Promise<AgentMember> {
  return expectValue(
    await service.addAgent(organizationId, {
      name,
      role: 'chief-of-staff',
      title: 'Chief of Staff',
      capabilities: ['memory.read', 'mission.dispatch']
    })
  )
}

function heartbeatFixture(
  overrides: Partial<Heartbeat> & Pick<Heartbeat, 'id' | 'agentId' | 'trigger'>
): Heartbeat {
  return {
    organizationId: 'org_1',
    triggerRef: null,
    detail: null,
    status: 'queued',
    scheduledFor: null,
    attempts: 0,
    runId: null,
    approvalId: null,
    result: null,
    createdAt: NOW,
    updatedAt: NOW,
    dispatchedAt: null,
    finishedAt: null,
    ...overrides
  }
}

/* ── tree validation ──────────────────────────────────────────────────────── */

describe('reporting tree', () => {
  const node = (id: string, reportsTo: string | null) => ({ id, reportsTo })

  it('accepts an empty organization and a single root', () => {
    expect(reportingTreeProblems([])).toEqual([])
    expect(reportingTreeProblems([node('root', null)])).toEqual([])
    expect(reportingTreeProblems([node('root', null), node('child', 'root'), node('grandchild', 'child')])).toEqual([])
  })

  it('refuses two roots, unknown managers, self-management and cycles', () => {
    expect(reportingTreeProblems([node('a', null), node('b', null)]).map((problem) => problem.code)).toContain(
      'agent/multiple-roots'
    )
    expect(reportingTreeProblems([node('a', null), node('b', 'missing')]).map((problem) => problem.code)).toContain(
      'agent/unknown-manager'
    )
    expect(reportingTreeProblems([node('a', 'a')]).map((problem) => problem.code)).toContain('agent/self-manager')
    const cycle = reportingTreeProblems([node('a', null), node('b', 'c'), node('c', 'b')])
    expect(cycle.map((problem) => problem.code)).toContain('agent/cycle')
  })

  it('refuses duplicate ids', () => {
    expect(reportingTreeProblems([node('a', null), node('a', null)]).map((problem) => problem.code)).toContain(
      'agent/duplicate-id'
    )
  })
})

/* ── lifecycle and persistence ────────────────────────────────────────────── */

describe('organization lifecycle and persistence', () => {
  it('creates an organization and lists it', async () => {
    const { service, dir } = await makeService()
    const organization = await createOrganization(service)
    expect(organization).toMatchObject({ name: 'Impulse Labs', status: 'active' })
    expect(await service.listOrganizations()).toEqual([organization])
    await expect(fs.stat(join(dir, `${organization.id}.json`))).resolves.toBeTruthy()
    expect(await service.getOrganization(organization.id)).toEqual(organization)
  })

  it('round-trips every record through a fresh store on the same directory', async () => {
    const { service, dir } = await makeService()
    const organization = await createOrganization(service)
    const root = await addRoot(service, organization.id)
    const child = expectValue(
      await service.addAgent(organization.id, {
        name: 'Grace',
        role: 'engineer',
        reportsTo: root.id,
        capabilities: ['fs.read']
      })
    )
    const goal = expectValue(
      await service.setGoal(organization.id, { title: 'Ship the company model', level: 'project', ownerAgentId: root.id })
    )
    expectValue(await service.setBudget(organization.id, { scope: 'agent', scopeId: child.id, limitCents: 5000 }))
    const spend = expectValue(
      await service.recordSpend(organization.id, {
        amountCents: 1200,
        reason: 'One model call',
        agentId: child.id,
        idempotencyKey: 'spend-1'
      })
    )
    const heartbeat = expectValue(
      await service.requestHeartbeat(organization.id, { agentId: child.id, trigger: 'schedule', scheduledFor: LATER })
    )

    const reopened = await makeService({ dir })
    expect(await reopened.service.getOrganization(organization.id)).toEqual(organization)
    expect(await reopened.service.listAgents(organization.id)).toEqual([root, child])
    expect(await reopened.service.listGoals(organization.id)).toEqual([goal])
    expect(await reopened.service.listBudgets(organization.id)).toEqual(await service.listBudgets(organization.id))
    expect(await reopened.service.listSpends(organization.id)).toEqual([spend.spend])
    expect(await reopened.service.listHeartbeats(organization.id)).toEqual([heartbeat])
    expect((await reopened.service.listActivity(organization.id)).length).toBeGreaterThanOrEqual(7)
  })
})

/* ── tenant isolation ─────────────────────────────────────────────────────── */

describe('tenant isolation', () => {
  it('never lets one organization see or reference another', async () => {
    const { service, dir } = await makeService()
    const alpha = await createOrganization(service, 'Alpha')
    const beta = await createOrganization(service, 'Beta')
    const alphaRoot = await addRoot(service, alpha.id, 'Ada')
    const betaRoot = await addRoot(service, beta.id, 'Borg')
    const betaGoal = expectValue(await service.setGoal(beta.id, { title: 'Beta only' }))

    expect((await service.listAgents(alpha.id)).map((agent) => agent.id)).toEqual([alphaRoot.id])
    expect((await service.listAgents(beta.id)).map((agent) => agent.id)).toEqual([betaRoot.id])

    expect(expectFailure(await service.addAgent(alpha.id, { name: 'Wat', role: 'spy', reportsTo: betaRoot.id })).code).toBe(
      'agent/unknown-manager'
    )
    expect(expectFailure(await service.updateAgent(alpha.id, betaRoot.id, { name: 'Hijacked' })).code).toBe('agent/not-found')
    expect(
      expectFailure(await service.setBudget(alpha.id, { scope: 'agent', scopeId: betaRoot.id, limitCents: 100 })).code
    ).toBe('budget/invalid-scope')
    expect(
      expectFailure(await service.setBudget(alpha.id, { scope: 'company', scopeId: beta.id, limitCents: 100 })).code
    ).toBe('budget/invalid-scope')
    expect(
      expectFailure(await service.recordSpend(alpha.id, { amountCents: 10, reason: 'cross', agentId: betaRoot.id })).code
    ).toBe('agent/not-found')
    expect(
      expectFailure(await service.requestHeartbeat(alpha.id, { agentId: betaRoot.id, trigger: 'manual' })).code
    ).toBe('heartbeat/agent-not-found')
    expect(expectFailure(await service.setGoal(alpha.id, { title: 'stolen parent', parentId: betaGoal.id })).code).toBe(
      'goal/parent-not-found'
    )

    expect((await fs.readdir(dir)).filter((entry) => entry.endsWith('.json')).sort()).toEqual(
      [alpha.id, beta.id].map((id) => `${id}.json`).sort()
    )
  })

  it('refuses a file whose records belong to another organization', async () => {
    const { service, dir } = await makeService()
    const alpha = await createOrganization(service, 'Alpha')
    const beta = await createOrganization(service, 'Beta')
    await addRoot(service, alpha.id, 'Ada')

    const file = join(dir, `${alpha.id}.json`)
    const document = JSON.parse(await fs.readFile(file, 'utf8')) as {
      agents: Array<{ organizationId: string }>
    }
    document.agents[0].organizationId = beta.id
    await fs.writeFile(file, JSON.stringify(document), 'utf8')

    const freshStore = new CompanyStore({ dir })
    await expect(freshStore.get(alpha.id)).rejects.toThrow(/tenant\/mismatch|inconsistent/)
  })

  it('refuses an organization id that could escape the company folder', async () => {
    const { store } = await makeService()
    await expect(store.get('../outside')).rejects.toBeInstanceOf(CompanyStoreError)
    expect(() => store.file('..\\outside')).toThrow(/valid organization id/)
  })
})

/* ── agent mutations ──────────────────────────────────────────────────────── */

describe('agent mutations', () => {
  it('enforces one root, one manager, and acyclic updates', async () => {
    const { service } = await makeService()
    const organization = await createOrganization(service)
    const root = await addRoot(service, organization.id)
    const child = expectValue(await service.addAgent(organization.id, { name: 'Grace', role: 'engineer', reportsTo: root.id }))
    const grandchild = expectValue(
      await service.addAgent(organization.id, { name: 'Linus', role: 'engineer', reportsTo: child.id })
    )

    expect(expectFailure(await service.addAgent(organization.id, { name: 'Second root', role: 'chief' })).code).toBe(
      'agent/multiple-roots'
    )
    expect(expectFailure(await service.updateAgent(organization.id, root.id, { reportsTo: grandchild.id })).code).toBe(
      'agent/cycle'
    )
    expect(expectFailure(await service.updateAgent(organization.id, child.id, { reportsTo: child.id })).code).toBe(
      'agent/self-manager'
    )
    expect(expectFailure(await service.updateAgent(organization.id, child.id, { reportsTo: 'agt_missing' })).code).toBe(
      'agent/unknown-manager'
    )
    expect(expectFailure(await service.updateAgent(organization.id, child.id, {})).code).toBe('validation/invalid')

    expect((await service.getAgent(organization.id, root.id))?.reportsTo).toBeNull()
    expect((await service.getAgent(organization.id, child.id))?.reportsTo).toBe(root.id)

    const updated = expectValue(
      await service.updateAgent(organization.id, child.id, { title: 'Staff Engineer', status: 'paused' })
    )
    expect(updated).toMatchObject({ title: 'Staff Engineer', status: 'paused', reportsTo: root.id })
  })
})

/* ── goals ────────────────────────────────────────────────────────────────── */

describe('goals', () => {
  it('creates, updates and refuses goal cycles', async () => {
    const { service } = await makeService()
    const organization = await createOrganization(service)
    const root = await addRoot(service, organization.id)
    const parent = expectValue(await service.setGoal(organization.id, { title: 'Parent', level: 'project' }))
    const child = expectValue(
      await service.setGoal(organization.id, { title: 'Child', parentId: parent.id, ownerAgentId: root.id })
    )

    const updated = expectValue(await service.setGoal(organization.id, { id: child.id, title: 'Child renamed' }))
    expect(updated).toMatchObject({ title: 'Child renamed', parentId: parent.id, ownerAgentId: root.id })

    expect(expectFailure(await service.setGoal(organization.id, { id: parent.id, title: 'Parent', parentId: child.id })).code).toBe(
      'goal/cycle'
    )
    expect(expectFailure(await service.setGoal(organization.id, { title: 'Orphan', parentId: 'goal_missing' })).code).toBe(
      'goal/parent-not-found'
    )
    expect(
      expectFailure(await service.setGoal(organization.id, { title: 'Bad owner', ownerAgentId: 'agt_missing' })).code
    ).toBe('goal/owner-not-found')
  })
})

/* ── budgets and spend ────────────────────────────────────────────────────── */

describe('budgets and spend', () => {
  it('refuses a spend that would exceed the company budget', async () => {
    const { service } = await makeService()
    const organization = await createOrganization(service)
    const budget = expectValue(await service.setBudget(organization.id, { scope: 'company', limitCents: 10_000 }))
    expect(budget.scopeId).toBe(organization.id)

    expectValue(await service.recordSpend(organization.id, { amountCents: 6000, reason: 'Halfway' }))
    const refused = expectFailure(await service.recordSpend(organization.id, { amountCents: 5000, reason: 'Too much' }))
    expect(refused.code).toBe('budget/exceeded')
    expect((refused.details?.budgets as Array<{ scope: string }>)[0].scope).toBe('company')
    expect((await service.listBudgets(organization.id))[0].spentCents).toBe(6000)

    expectValue(await service.recordSpend(organization.id, { amountCents: 4000, reason: 'Exactly at the limit' }))
    expect(expectFailure(await service.recordSpend(organization.id, { amountCents: 1, reason: 'One cent over' })).code).toBe(
      'budget/exceeded'
    )
    expect((await service.listActivity(organization.id)).some((entry) => entry.kind === 'spend.refused')).toBe(true)
  })

  it('checks every covering budget and charges none when one refuses', async () => {
    const { service } = await makeService()
    const organization = await createOrganization(service)
    const agent = await addRoot(service, organization.id)
    expectValue(await service.setBudget(organization.id, { scope: 'company', limitCents: 100_000 }))
    expectValue(await service.setBudget(organization.id, { scope: 'agent', scopeId: agent.id, limitCents: 500 }))

    expectValue(await service.recordSpend(organization.id, { amountCents: 400, reason: 'Agent work', agentId: agent.id }))
    const refused = expectFailure(
      await service.recordSpend(organization.id, { amountCents: 200, reason: 'Over the agent limit', agentId: agent.id })
    )
    expect(refused.code).toBe('budget/exceeded')
    expect((refused.details?.budgets as Array<{ scope: string }>).map((budget) => budget.scope)).toContain('agent')

    const budgets = await service.listBudgets(organization.id)
    expect(budgets.find((budget) => budget.scope === 'agent')?.spentCents).toBe(400)
    expect(budgets.find((budget) => budget.scope === 'company')?.spentCents).toBe(400)
  })

  it('makes an idempotent spend count once', async () => {
    const { service } = await makeService()
    const organization = await createOrganization(service)
    expectValue(await service.setBudget(organization.id, { scope: 'company', limitCents: 10_000 }))

    const first = expectValue(
      await service.recordSpend(organization.id, { amountCents: 100, reason: 'Call', idempotencyKey: 'call-1' })
    )
    const second = expectValue(
      await service.recordSpend(organization.id, { amountCents: 100, reason: 'Call', idempotencyKey: 'call-1' })
    )
    expect(first.replayed).toBe(false)
    expect(second.replayed).toBe(true)
    expect(second.spend.id).toBe(first.spend.id)
    expect((await service.listBudgets(organization.id))[0].spentCents).toBe(100)
    expect(await service.listSpends(organization.id)).toHaveLength(1)
  })

  it('refuses lowering a limit below what was already spent', async () => {
    const { service } = await makeService()
    const organization = await createOrganization(service)
    expectValue(await service.setBudget(organization.id, { scope: 'company', limitCents: 10_000 }))
    expectValue(await service.recordSpend(organization.id, { amountCents: 4000, reason: 'Work' }))
    expect(expectFailure(await service.setBudget(organization.id, { scope: 'company', limitCents: 3999 })).code).toBe(
      'budget/limit-below-spend'
    )
    expectValue(await service.setBudget(organization.id, { scope: 'company', limitCents: 4000 }))
  })
})

/* ── heartbeat selection ─────────────────────────────────────────────────── */

describe('heartbeat selection', () => {
  const agents = [
    { id: 'a', status: 'active' as const },
    { id: 'b', status: 'active' as const },
    { id: 'c', status: 'paused' as const }
  ]

  it('coalesces per agent by trigger priority and respects schedules and status', () => {
    const heartbeats: Heartbeat[] = [
      heartbeatFixture({ id: 'hb_schedule', agentId: 'a', trigger: 'schedule', scheduledFor: EARLIER }),
      heartbeatFixture({ id: 'hb_comment', agentId: 'a', trigger: 'comment', scheduledFor: NOW }),
      heartbeatFixture({ id: 'hb_future', agentId: 'a', trigger: 'assignment', scheduledFor: LATER }),
      heartbeatFixture({ id: 'hb_approval', agentId: 'b', trigger: 'approval-resolution' }),
      heartbeatFixture({ id: 'hb_paused', agentId: 'c', trigger: 'manual' }),
      heartbeatFixture({ id: 'hb_dispatched', agentId: 'b', trigger: 'comment', status: 'dispatched' })
    ]

    expect(selectDueHeartbeats(heartbeats, { now: NOW, agents }).map((heartbeat) => heartbeat.id)).toEqual([
      'hb_approval',
      'hb_comment'
    ])
    expect(selectDueHeartbeats(heartbeats, { now: NOW, agents, maxPerTick: 1 }).map((heartbeat) => heartbeat.id)).toEqual([
      'hb_approval'
    ])
    expect(selectDueHeartbeats(heartbeats, { now: NOW }).map((heartbeat) => heartbeat.id)).toEqual([
      'hb_approval',
      'hb_comment',
      'hb_paused'
    ])
  })

  it('orders equal triggers by how long they have waited', () => {
    const heartbeats: Heartbeat[] = [
      heartbeatFixture({ id: 'hb_late', agentId: 'b', trigger: 'schedule', scheduledFor: NOW }),
      heartbeatFixture({ id: 'hb_early', agentId: 'a', trigger: 'schedule', scheduledFor: EARLIER })
    ]
    expect(selectDueHeartbeats(heartbeats, { now: NOW }).map((heartbeat) => heartbeat.id)).toEqual([
      'hb_early',
      'hb_late'
    ])
  })
})

/* ── heartbeat dispatch ──────────────────────────────────────────────────── */

describe('heartbeat dispatch', () => {
  it('hands accepted wakes to the runtime and keeps refusals queued', async () => {
    const requests: HeartbeatDispatchRequest[] = []
    const runtime: CompanyRuntimePort = {
      async dispatchHeartbeat(request) {
        requests.push(request)
        if (request.agent.name === 'Ada') return { accepted: true, runId: 'run_1' }
        return { accepted: false, reason: 'agent busy' }
      }
    }
    const { service } = await makeService({ runtime })
    const organization = await createOrganization(service)
    const root = await addRoot(service, organization.id, 'Ada')
    const child = expectValue(
      await service.addAgent(organization.id, {
        name: 'Grace',
        role: 'engineer',
        reportsTo: root.id,
        capabilities: ['fs.read']
      })
    )
    const rootWake = expectValue(await service.requestHeartbeat(organization.id, { agentId: root.id, trigger: 'manual' }))
    const childWake = expectValue(await service.requestHeartbeat(organization.id, { agentId: child.id, trigger: 'comment' }))

    expect(await service.dueHeartbeats(organization.id)).toHaveLength(2)
    const report: HeartbeatDispatchReport = await service.dispatchDue(organization.id)
    expect(report.dispatched).toEqual([
      { heartbeatId: rootWake.id, agentId: root.id, runId: 'run_1', approvalId: null }
    ])
    expect(report.refused).toEqual([{ heartbeatId: childWake.id, agentId: child.id, reason: 'agent busy' }])
    expect(requests.find((request) => request.agent.id === child.id)?.agent.capabilities).toEqual(['fs.read'])

    const heartbeats = await service.listHeartbeats(organization.id)
    expect(heartbeats.find((heartbeat) => heartbeat.id === rootWake.id)).toMatchObject({ status: 'dispatched', runId: 'run_1' })
    expect(heartbeats.find((heartbeat) => heartbeat.id === childWake.id)).toMatchObject({ status: 'queued', attempts: 1 })

    const kinds = (await service.listActivity(organization.id)).map((entry) => entry.kind)
    expect(kinds).toContain('heartbeat.dispatched')
    expect(kinds).toContain('heartbeat.refused')

    const completed = expectValue(await service.resolveHeartbeat(organization.id, rootWake.id, { status: 'completed' }))
    expect(completed.status).toBe('completed')
    expect(expectFailure(await service.resolveHeartbeat(organization.id, rootWake.id, { status: 'failed' })).code).toBe(
      'heartbeat/invalid-state'
    )
    expectValue(await service.resolveHeartbeat(organization.id, childWake.id, { status: 'cancelled' }))
  })

  it('leaves due wakes pending when no runtime is attached', async () => {
    const { service, dir } = await makeService()
    const organization = await createOrganization(service)
    const root = await addRoot(service, organization.id)
    expectValue(await service.requestHeartbeat(organization.id, { agentId: root.id, trigger: 'manual' }))

    const report = await service.dispatchDue(organization.id)
    expect(report.pending).toHaveLength(1)
    expect(report.dispatched).toEqual([])

    const reopened = await makeService({ dir })
    expect((await reopened.service.listHeartbeats(organization.id))[0]).toMatchObject({ status: 'queued', attempts: 0 })
  })

  it('does not select a heartbeat before its scheduled time', async () => {
    const { service } = await makeService()
    const organization = await createOrganization(service)
    const root = await addRoot(service, organization.id)
    expectValue(
      await service.requestHeartbeat(organization.id, { agentId: root.id, trigger: 'schedule', scheduledFor: LATER })
    )
    expect(await service.dueHeartbeats(organization.id, NOW)).toEqual([])
    expect(await service.dueHeartbeats(organization.id, LATER)).toHaveLength(1)
  })
})
