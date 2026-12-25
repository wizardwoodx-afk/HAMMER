/**
 * The control plane, tested where it can actually be wrong: revision
 * immutability, deployment admission, tenant isolation, RBAC refusals, the
 * append-only audit trail and what survives a round-trip through disk.
 *
 * Every test runs against a real temporary directory with an injected clock
 * and id factory, so assertions are about the model, not wall-clock luck.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DataPlaneDispatchRequest, DataPlanePort, DataPlaneReceipt } from './dataPlane'
import { revisionContentHash } from './hash'
import { canGrantRole } from './rbac'
import type {
  AgentRevisionResult,
  ControlPlaneResult,
  DeployResult,
  PermissionDecision
} from './service'
import { ControlPlaneService } from './index'
import { ControlPlaneStore } from './store'
import type { AgentRevisionSpec, Deployment, ServicePrincipal } from './schemas'

const NOW = '2026-01-02T03:04:05.000Z'

const SPEC: AgentRevisionSpec = {
  instructions: 'You are a careful reviewer.',
  model: 'subq-savant',
  tools: ['files.read', 'files.write'],
  executionMode: 'embedded'
}

let dirs: string[] = []
let sequence = 0

afterEach(async () => {
  for (const dir of dirs) await fs.rm(dir, { recursive: true, force: true })
  dirs = []
  sequence = 0
})

async function tempDir(): Promise<string> {
  const dir = await fs.mkdtemp(join(tmpdir(), 'si-control-plane-'))
  dirs.push(dir)
  return dir
}

interface Harness {
  service: ControlPlaneService
  store: ControlPlaneStore
  dir: string
  installationId: string
  namespaceId: string
  ownerId: string
}

async function makeHarness(options: { dataPlane?: DataPlanePort } = {}): Promise<Harness> {
  const dir = await tempDir()
  const store = new ControlPlaneStore({ dir })
  const service = new ControlPlaneService({
    store,
    dataPlane: options.dataPlane,
    clock: () => NOW,
    idFactory: (prefix) => `${prefix}_${++sequence}`
  })
  const installation = expectValue(await service.openInstallation({ name: 'Impulse Labs' }))
  const created = expectValue(
    await service.createNamespace(installation.id, {
      name: 'Engineering',
      owner: { name: 'Ada' }
    })
  )
  return {
    service,
    store,
    dir,
    installationId: installation.id,
    namespaceId: created.namespace.id,
    ownerId: created.owner.id
  }
}

function expectValue<T>(result: ControlPlaneResult<T>): T {
  if (!result.ok) throw new Error(`expected success, got ${result.code}: ${result.message}`)
  return result.value
}

function expectFailure<T>(result: ControlPlaneResult<T>) {
  if (result.ok) throw new Error(`expected a refusal, got ${JSON.stringify(result.value)}`)
  return result
}

async function addPrincipal(
  harness: Harness,
  name: string,
  role: 'viewer' | 'operator' | 'admin' | 'owner'
): Promise<ServicePrincipal> {
  const principal = expectValue(
    await harness.service.createServicePrincipal(
      harness.installationId,
      harness.namespaceId,
      harness.ownerId,
      { name }
    )
  )
  expectValue(
    await harness.service.bindRole(harness.installationId, harness.namespaceId, harness.ownerId, {
      principalId: principal.id,
      role
    })
  )
  return principal
}

async function defineAgent(
  harness: Harness,
  actorId = harness.ownerId,
  name = 'Reviewer'
): Promise<AgentRevisionResult> {
  return expectValue(
    await harness.service.defineAgent(harness.installationId, harness.namespaceId, actorId, {
      name,
      spec: SPEC
    })
  )
}

async function deploy(
  harness: Harness,
  actorId: string,
  revision: number,
  target = 'local://slot-a'
): Promise<DeployResult> {
  return expectValue(
    await harness.service.deployRevision(
      harness.installationId,
      harness.namespaceId,
      actorId,
      { agentId: expectValue(await latestAgentId(harness)).id, revision, target }
    )
  )
}

async function latestAgentId(harness: Harness): Promise<ControlPlaneResult<{ id: string }>> {
  const state = await harness.store.getNamespace(harness.namespaceId)
  const agent = state?.agents[state.agents.length - 1]
  return agent ? { ok: true, value: { id: agent.id } } : { ok: false, code: 'agent/not-found', message: 'no agent' }
}

function namespaceFile(harness: Harness): string {
  return join(harness.dir, 'namespaces', `${harness.namespaceId}.json`)
}

/* ── installation and tenancy ─────────────────────────────────────────────── */

describe('installation and namespace isolation', () => {
  it('opens one installation idempotently and refuses a different one', async () => {
    const harness = await makeHarness()
    expect((await harness.service.getInstallation(harness.installationId)).ok).toBe(true)

    const other = await harness.service.openInstallation({ id: 'ins_other', name: 'Elsewhere' })
    expect(expectFailure(other).code).toBe('installation/mismatch')

    const wrong = await harness.service.getNamespace(
      'ins_other',
      harness.namespaceId,
      harness.ownerId
    )
    expect(expectFailure(wrong).code).toBe('installation/mismatch')
  })

  it('bootstraps a namespace with an owner binding and scopes every record to it', async () => {
    const harness = await makeHarness()
    const created = expectValue(
      await harness.service.createNamespace(harness.installationId, {
        name: 'Research',
        owner: { name: 'Grace', kind: 'human' }
      })
    )
    expect(created.namespace).toMatchObject({
      installationId: harness.installationId,
      name: 'Research',
      status: 'active'
    })
    expect(created.owner).toMatchObject({ kind: 'human', namespaceId: created.namespace.id })

    const state = await harness.store.getNamespace(created.namespace.id)
    expect(state).not.toBeNull()
    expect(state!.namespace.installationId).toBe(harness.installationId)
    const tenantRecords = [
      ...state!.servicePrincipals,
      ...state!.roleBindings,
      ...state!.audit
    ]
    for (const record of tenantRecords) {
      expect(record.installationId).toBe(harness.installationId)
      expect(record.namespaceId).toBe(created.namespace.id)
    }
  })

  it('never lets one namespace actor read or write another namespace', async () => {
    const harness = await makeHarness()
    const second = expectValue(
      await harness.service.createNamespace(harness.installationId, {
        name: 'Other team',
        owner: { name: 'Mallory' }
      })
    )

    const read = await harness.service.getNamespace(
      harness.installationId,
      second.namespace.id,
      harness.ownerId
    )
    expect(expectFailure(read).code).toBe('rbac/denied')

    const write = await harness.service.defineAgent(
      harness.installationId,
      second.namespace.id,
      harness.ownerId,
      { name: 'Sneaky', spec: SPEC }
    )
    expect(expectFailure(write).code).toBe('rbac/denied')

    const listed = expectValue(
      await harness.service.listNamespaces(harness.installationId, harness.ownerId)
    )
    expect(listed.map((namespace) => namespace.id)).toEqual([harness.namespaceId])
  })

  it('refuses path traversal in ids before touching the filesystem', async () => {
    const harness = await makeHarness()
    const result = await harness.service.getNamespace(
      harness.installationId,
      '../escape',
      harness.ownerId
    )
    expect(expectFailure(result).code).toBe('validation/invalid')
  })

  it('refuses a tenant document copied under another namespace id', async () => {
    const harness = await makeHarness()
    const second = expectValue(
      await harness.service.createNamespace(harness.installationId, {
        name: 'Other team',
        owner: { name: 'Mallory' }
      })
    )
    const source = await fs.readFile(
      join(harness.dir, 'namespaces', `${second.namespace.id}.json`),
      'utf8'
    )
    await fs.writeFile(namespaceFile(harness), source, 'utf8')

    const freshStore = new ControlPlaneStore({ dir: harness.dir })
    await expect(freshStore.getNamespace(harness.namespaceId)).rejects.toThrow(
      /belongs to namespace/
    )
  })
})

/* ── immutable revisions ─────────────────────────────────────────────────── */

describe('immutable agent revisions', () => {
  it('appends revisions and never rewrites an earlier one', async () => {
    const harness = await makeHarness()
    const first = await defineAgent(harness)
    expect(first.agent.latestRevision).toBe(1)
    const firstSnapshot = structuredClone(first.revision)

    const second = expectValue(
      await harness.service.updateAgent(
        harness.installationId,
        harness.namespaceId,
        harness.ownerId,
        {
          agentId: first.agent.id,
          name: 'Senior Reviewer',
          spec: { instructions: 'Review twice.', model: 'subq-savant-pro' }
        }
      )
    )
    expect(second.agent.latestRevision).toBe(2)
    expect(second.revision.revision).toBe(2)
    // A partial spec merges over the latest revision.
    expect(second.revision.spec).toMatchObject({
      instructions: 'Review twice.',
      model: 'subq-savant-pro',
      tools: SPEC.tools,
      executionMode: SPEC.executionMode
    })

    const history = expectValue(
      await harness.service.listRevisions(
        harness.installationId,
        harness.namespaceId,
        harness.ownerId,
        first.agent.id
      )
    )
    expect(history.map((revision) => revision.revision)).toEqual([1, 2])
    expect(history[0]).toEqual(firstSnapshot)
    expect(history[0].contentHash).toBe(revisionContentHash(history[0].spec))

    // Returning a revision must not hand out a writable reference into the store.
    history[0].spec.instructions = 'tampered in memory'
    const reread = expectValue(
      await harness.service.listRevisions(
        harness.installationId,
        harness.namespaceId,
        harness.ownerId,
        first.agent.id
      )
    )
    expect(reread[0].spec.instructions).toBe(firstSnapshot.spec.instructions)
  })

  it('refuses an update that would create an identical revision', async () => {
    const harness = await makeHarness()
    const first = await defineAgent(harness)
    const same = await harness.service.updateAgent(
      harness.installationId,
      harness.namespaceId,
      harness.ownerId,
      { agentId: first.agent.id, spec: { model: SPEC.model } }
    )
    expect(expectFailure(same).code).toBe('agent/no-change')
  })

  it('refuses a revision edited on disk after admission', async () => {
    const harness = await makeHarness()
    const first = await defineAgent(harness)

    const file = namespaceFile(harness)
    const document = JSON.parse(await fs.readFile(file, 'utf8')) as {
      revisions: Array<{ spec: { instructions: string } }>
    }
    document.revisions[0].spec.instructions = 'quietly rewritten'
    await fs.writeFile(file, JSON.stringify(document), 'utf8')

    const freshStore = new ControlPlaneStore({ dir: harness.dir })
    const freshService = new ControlPlaneService({
      store: freshStore,
      clock: () => NOW,
      idFactory: (prefix) => `${prefix}_${++sequence}`
    })
    await expect(
      freshService.listRevisions(
        harness.installationId,
        harness.namespaceId,
        harness.ownerId,
        first.agent.id
      )
    ).rejects.toThrow(/content hash|inconsistent/)
  })
})

/* ── deployment admission ───────────────────────────────────────────────── */

describe('deployment admission', () => {
  it('deploys only an existing, latest revision and records the driver target', async () => {
    const harness = await makeHarness()
    const first = await defineAgent(harness)

    const deployed = await deploy(harness, harness.ownerId, 1)
    expect(deployed.deployment).toMatchObject({
      agentId: first.agent.id,
      revision: 1,
      computeDriver: 'dry-run',
      computeTarget: 'local://slot-a',
      status: 'pending'
    })
    expect(deployed.plan).toMatchObject({ driver: 'dry-run', dryRun: true, accepted: true })

    const second = expectValue(
      await harness.service.updateAgent(
        harness.installationId,
        harness.namespaceId,
        harness.ownerId,
        { agentId: first.agent.id, spec: { instructions: 'Second revision.' } }
      )
    )
    expect(second.revision.revision).toBe(2)

    const stale = await harness.service.deployRevision(
      harness.installationId,
      harness.namespaceId,
      harness.ownerId,
      { agentId: first.agent.id, revision: 1, driver: 'dry-run', target: 'local://slot-a' }
    )
    expect(expectFailure(stale).code).toBe('revision/stale')

    const missing = await harness.service.deployRevision(
      harness.installationId,
      harness.namespaceId,
      harness.ownerId,
      { agentId: first.agent.id, revision: 99, driver: 'dry-run', target: 'local://slot-a' }
    )
    expect(expectFailure(missing).code).toBe('revision/not-found')
  })

  it('supersedes the previous deployment and rolls back by creating a new one', async () => {
    const harness = await makeHarness()
    const first = await defineAgent(harness)
    const one = await deploy(harness, harness.ownerId, 1)
    expectValue(
      await harness.service.updateAgent(
        harness.installationId,
        harness.namespaceId,
        harness.ownerId,
        { agentId: first.agent.id, spec: { instructions: 'Second revision.' } }
      )
    )
    const two = await deploy(harness, harness.ownerId, 2)

    const afterTwo = expectValue(
      await harness.service.listDeployments(
        harness.installationId,
        harness.namespaceId,
        harness.ownerId,
        first.agent.id
      )
    )
    expect(afterTwo.find((deployment) => deployment.id === one.deployment.id)?.status).toBe(
      'superseded'
    )
    expect(afterTwo.find((deployment) => deployment.id === two.deployment.id)?.status).toBe(
      'pending'
    )

    const rolledBack = expectValue(
      await harness.service.rollbackRevision(
        harness.installationId,
        harness.namespaceId,
        harness.ownerId,
        { agentId: first.agent.id, toRevision: 1, driver: 'dry-run', target: 'local://slot-b' }
      )
    )
    expect(rolledBack.deployment).toMatchObject({ revision: 1, computeTarget: 'local://slot-b' })

    const notOlder = await harness.service.rollbackRevision(
      harness.installationId,
      harness.namespaceId,
      harness.ownerId,
      { agentId: first.agent.id, toRevision: 2, driver: 'dry-run', target: 'local://slot-a' }
    )
    expect(expectFailure(notOlder).code).toBe('revision/not-rollbackable')

    const missing = await harness.service.rollbackRevision(
      harness.installationId,
      harness.namespaceId,
      harness.ownerId,
      { agentId: first.agent.id, toRevision: 99, driver: 'dry-run', target: 'local://slot-a' }
    )
    expect(expectFailure(missing).code).toBe('revision/not-found')
  })

  it('refuses an invalid target and an unregistered driver', async () => {
    const harness = await makeHarness()
    const first = await defineAgent(harness)

    const badTarget = await harness.service.deployRevision(
      harness.installationId,
      harness.namespaceId,
      harness.ownerId,
      { agentId: first.agent.id, revision: 1, driver: 'dry-run', target: 'https://not-a-slot' }
    )
    expect(expectFailure(badTarget).code).toBe('compute/invalid-target')

    const noDriver = await harness.service.deployRevision(
      harness.installationId,
      harness.namespaceId,
      harness.ownerId,
      { agentId: first.agent.id, revision: 1, driver: 'kubernetes', target: 'workload-a' }
    )
    expect(expectFailure(noDriver).code).toBe('compute/unavailable')
  })

  it('hands a durable deployment to the data plane instead of running it itself', async () => {
    const received: DataPlaneDispatchRequest[] = []
    const dataPlane: DataPlanePort = {
      id: 'test-data-plane',
      async dispatch(request): Promise<DataPlaneReceipt> {
        received.push(request)
        return { accepted: true, externalId: 'workload-1' }
      }
    }
    const harness = await makeHarness({ dataPlane })
    const first = await defineAgent(harness)
    const result = await deploy(harness, harness.ownerId, 1)

    expect(received).toHaveLength(1)
    expect(received[0]).toMatchObject({
      deploymentId: result.deployment.id,
      agentId: first.agent.id,
      revisionId: result.deployment.revisionId,
      revision: 1,
      driver: 'dry-run',
      target: 'local://slot-a'
    })
    expect(result.deployment.status).toBe('active')
    expect(result.receipt).toMatchObject({ accepted: true, externalId: 'workload-1' })

    const audit = expectValue(
      await harness.service.listAudit(
        harness.installationId,
        harness.namespaceId,
        harness.ownerId
      )
    )
    expect(audit.map((entry) => entry.action)).toContain('deployment.requested')
    expect(audit.map((entry) => entry.action)).toContain('deployment.dispatched')
  })

  it('serializes deployments for one agent so only one is ever current', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let signalStarted!: () => void
    const started = new Promise<void>((resolve) => {
      signalStarted = resolve
    })
    const received: DataPlaneDispatchRequest[] = []
    const dataPlane: DataPlanePort = {
      id: 'gated-data-plane',
      async dispatch(request): Promise<DataPlaneReceipt> {
        received.push(request)
        signalStarted()
        await gate
        return { accepted: true }
      }
    }
    const harness = await makeHarness({ dataPlane })
    const first = await defineAgent(harness)
    const input = { agentId: first.agent.id, revision: 1, driver: 'dry-run' as const, target: 'local://slot-a' }

    const one = harness.service.deployRevision(
      harness.installationId,
      harness.namespaceId,
      harness.ownerId,
      input
    )
    const two = harness.service.deployRevision(
      harness.installationId,
      harness.namespaceId,
      harness.ownerId,
      input
    )
    await started
    // Give the second pipeline every chance to run ahead if it were not queued.
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(received).toHaveLength(1)
    release()
    expectValue(await one)
    expectValue(await two)

    const deployments = expectValue(
      await harness.service.listDeployments(
        harness.installationId,
        harness.namespaceId,
        harness.ownerId,
        first.agent.id
      )
    )
    expect(deployments.filter((deployment) => deployment.status === 'active')).toHaveLength(1)
    expect(deployments.filter((deployment) => deployment.status === 'superseded')).toHaveLength(1)
  })

  it('records a refusal when the data plane will not take the deployment', async () => {
    const dataPlane: DataPlanePort = {
      id: 'refusing-data-plane',
      async dispatch(): Promise<DataPlaneReceipt> {
        return { accepted: false, message: 'no capacity' }
      }
    }
    const harness = await makeHarness({ dataPlane })
    const first = await defineAgent(harness)
    const result = await harness.service.deployRevision(
      harness.installationId,
      harness.namespaceId,
      harness.ownerId,
      { agentId: first.agent.id, revision: 1, driver: 'dry-run', target: 'local://slot-a' }
    )
    expect(expectFailure(result).code).toBe('dataPlane/refused')

    const deployments = expectValue(
      await harness.service.listDeployments(
        harness.installationId,
        harness.namespaceId,
        harness.ownerId,
        first.agent.id
      )
    )
    expect(deployments).toHaveLength(1)
    expect(deployments[0].status).toBe('failed')
    const agent = expectValue(
      await harness.service.getAgent(
        harness.installationId,
        harness.namespaceId,
        harness.ownerId,
        first.agent.id
      )
    )
    expect(agent.currentDeploymentId).toBeNull()
  })
})

/* ── RBAC ───────────────────────────────────────────────────────────────── */

describe('RBAC', () => {
  it('refuses every role below the permission it lacks', async () => {
    const harness = await makeHarness()
    const viewer = await addPrincipal(harness, 'Viewer', 'viewer')
    const operator = await addPrincipal(harness, 'Operator', 'operator')
    const admin = await addPrincipal(harness, 'Admin', 'admin')

    const viewerDefine = await harness.service.defineAgent(
      harness.installationId,
      harness.namespaceId,
      viewer.id,
      { name: 'Nope', spec: SPEC }
    )
    expect(expectFailure(viewerDefine).code).toBe('rbac/denied')

    const first = await defineAgent(harness)
    const viewerDeploy = await harness.service.deployRevision(
      harness.installationId,
      harness.namespaceId,
      viewer.id,
      { agentId: first.agent.id, revision: 1, driver: 'dry-run', target: 'local://slot-a' }
    )
    expect(expectFailure(viewerDeploy).code).toBe('rbac/denied')

    // Operator may deploy but may not define or manage principals.
    expectValue(
      await harness.service.deployRevision(
        harness.installationId,
        harness.namespaceId,
        operator.id,
        { agentId: first.agent.id, revision: 1, driver: 'dry-run', target: 'local://slot-a' }
      )
    )
    const operatorDefine = await harness.service.defineAgent(
      harness.installationId,
      harness.namespaceId,
      operator.id,
      { name: 'Nope 2', spec: SPEC }
    )
    expect(expectFailure(operatorDefine).code).toBe('rbac/denied')

    // Admin may define and manage principals, but not roles.
    expectValue(
      await harness.service.defineAgent(
        harness.installationId,
        harness.namespaceId,
        admin.id,
        { name: 'Admin Agent', spec: SPEC }
      )
    )
    expectValue(
      await harness.service.createServicePrincipal(
        harness.installationId,
        harness.namespaceId,
        admin.id,
        { name: 'Admin made this' }
      )
    )
    const adminBind = await harness.service.bindRole(
      harness.installationId,
      harness.namespaceId,
      admin.id,
      { principalId: viewer.id, role: 'operator' }
    )
    expect(expectFailure(adminBind).code).toBe('rbac/denied')
  })

  it('answers checkPermission with roles and reasons, and refuses unknown principals', async () => {
    const harness = await makeHarness()
    const viewer = await addPrincipal(harness, 'Viewer', 'viewer')

    const read = expectValue<PermissionDecision>(
      await harness.service.checkPermission(
        harness.installationId,
        harness.namespaceId,
        harness.ownerId,
        { principalId: viewer.id, permission: 'agent.read' }
      )
    )
    expect(read).toMatchObject({ principalId: viewer.id, allowed: true, roles: ['viewer'] })

    const write = expectValue<PermissionDecision>(
      await harness.service.checkPermission(
        harness.installationId,
        harness.namespaceId,
        harness.ownerId,
        { principalId: viewer.id, permission: 'agent.write' }
      )
    )
    expect(write.allowed).toBe(false)
    expect(write.reason).toMatch(/viewer/)

    const unknown = await harness.service.checkPermission(
      harness.installationId,
      harness.namespaceId,
      harness.ownerId,
      { principalId: 'sp_missing', permission: 'agent.read' }
    )
    expect(expectFailure(unknown).code).toBe('principal/not-found')
  })

  it('refuses a duplicate role binding', async () => {
    const harness = await makeHarness()
    const viewer = await addPrincipal(harness, 'Viewer', 'viewer')
    const duplicate = await harness.service.bindRole(
      harness.installationId,
      harness.namespaceId,
      harness.ownerId,
      { principalId: viewer.id, role: 'viewer' }
    )
    expect(expectFailure(duplicate).code).toBe('roleBinding/exists')
  })

  it('never grants a role above the actor rank', () => {
    expect(canGrantRole(['viewer'], 'operator')).toBe(false)
    expect(canGrantRole(['operator'], 'operator')).toBe(true)
    expect(canGrantRole(['admin'], 'owner')).toBe(false)
    expect(canGrantRole(['owner'], 'owner')).toBe(true)
    expect(canGrantRole([], 'viewer')).toBe(false)
  })
})

/* ── audit ──────────────────────────────────────────────────────────────── */

describe('append-only audit', () => {
  it('appends one success record per mutation and never rewrites earlier records', async () => {
    const harness = await makeHarness()
    const first = await defineAgent(harness)
    const earlier = expectValue(
      await harness.service.listAudit(
        harness.installationId,
        harness.namespaceId,
        harness.ownerId
      )
    )
    expect(earlier.map((entry) => entry.action)).toEqual(['namespace.created', 'agent.defined'])

    expectValue(
      await harness.service.updateAgent(
        harness.installationId,
        harness.namespaceId,
        harness.ownerId,
        { agentId: first.agent.id, spec: { instructions: 'Changed.' } }
      )
    )
    await deploy(harness, harness.ownerId, 2)
    const principal = await addPrincipal(harness, 'Auditor', 'viewer')

    const later = expectValue(
      await harness.service.listAudit(
        harness.installationId,
        harness.namespaceId,
        harness.ownerId
      )
    )
    expect(later.slice(0, earlier.length)).toEqual(earlier)
    expect(later.map((entry) => entry.action)).toEqual([
      'namespace.created',
      'agent.defined',
      'agent.revision.created',
      'deployment.requested',
      'servicePrincipal.created',
      'roleBinding.created'
    ])
    expect(later.at(-1)?.actorId).toBe(harness.ownerId)
    expect(later.every((entry) => entry.outcome === 'success')).toBe(true)

    // A viewer may read the trail; a principal outside the namespace may not.
    const viewerRead = await harness.service.listAudit(
      harness.installationId,
      harness.namespaceId,
      principal.id
    )
    expect(viewerRead.ok).toBe(true)
    const outsiderRead = await harness.service.listAudit(
      harness.installationId,
      harness.namespaceId,
      'sp_outsider'
    )
    expect(expectFailure(outsiderRead).code).toBe('rbac/denied')

    const limited = expectValue(
      await harness.service.listAudit(
        harness.installationId,
        harness.namespaceId,
        harness.ownerId,
        2
      )
    )
    expect(limited).toEqual(later.slice(-2))
  })

  it('does not append anything for a refused mutation', async () => {
    const harness = await makeHarness()
    await defineAgent(harness)
    const before = expectValue(
      await harness.service.listAudit(
        harness.installationId,
        harness.namespaceId,
        harness.ownerId
      )
    )
    const refused = await harness.service.defineAgent(
      harness.installationId,
      harness.namespaceId,
      harness.ownerId,
      { name: 'Reviewer', spec: SPEC }
    )
    expect(expectFailure(refused).code).toBe('agent/exists')
    const after = expectValue(
      await harness.service.listAudit(
        harness.installationId,
        harness.namespaceId,
        harness.ownerId
      )
    )
    expect(after).toEqual(before)
  })
})

/* ── persistence ────────────────────────────────────────────────────────── */

describe('persistence round-trip', () => {
  it('reloads every record from a fresh store on the same directory', async () => {
    const harness = await makeHarness()
    const first = await defineAgent(harness)
    expectValue(
      await harness.service.updateAgent(
        harness.installationId,
        harness.namespaceId,
        harness.ownerId,
        { agentId: first.agent.id, spec: { instructions: 'Second revision.' } }
      )
    )
    const deployed = await deploy(harness, harness.ownerId, 2)
    const principal = await addPrincipal(harness, 'Viewer', 'viewer')

    const revisionsBefore = expectValue(
      await harness.service.listRevisions(
        harness.installationId,
        harness.namespaceId,
        harness.ownerId,
        first.agent.id
      )
    )
    const deploymentsBefore: Deployment[] = expectValue(
      await harness.service.listDeployments(
        harness.installationId,
        harness.namespaceId,
        harness.ownerId,
        first.agent.id
      )
    )
    const auditBefore = expectValue(
      await harness.service.listAudit(
        harness.installationId,
        harness.namespaceId,
        harness.ownerId
      )
    )

    await expect(
      fs.stat(join(harness.dir, 'installation.json'))
    ).resolves.toBeTruthy()
    await expect(fs.stat(namespaceFile(harness))).resolves.toBeTruthy()

    const freshStore = new ControlPlaneStore({ dir: harness.dir })
    const freshService = new ControlPlaneService({
      store: freshStore,
      clock: () => NOW,
      idFactory: (prefix) => `${prefix}_${++sequence}`
    })

    expect(
      expectValue(await freshService.getInstallation(harness.installationId))
    ).toMatchObject({ id: harness.installationId, name: 'Impulse Labs' })
    expect(
      expectValue(
        await freshService.listRevisions(
          harness.installationId,
          harness.namespaceId,
          harness.ownerId,
          first.agent.id
        )
      )
    ).toEqual(revisionsBefore)
    expect(
      expectValue(
        await freshService.listDeployments(
          harness.installationId,
          harness.namespaceId,
          harness.ownerId,
          first.agent.id
        )
      )
    ).toEqual(deploymentsBefore)
    expect(
      expectValue(
        await freshService.listAudit(
          harness.installationId,
          harness.namespaceId,
          harness.ownerId
        )
      )
    ).toEqual(auditBefore)
    expect(
      expectValue(
        await freshService.checkPermission(
          harness.installationId,
          harness.namespaceId,
          harness.ownerId,
          { principalId: principal.id, permission: 'agent.read' }
        )
      )
    ).toMatchObject({ allowed: true, roles: ['viewer'] })
    expect(deployed.deployment.status).toBe('pending')
  })
})
