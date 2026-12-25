/**
 * Cross-record invariants for one persisted namespace document.
 *
 * The zod schemas prove each record is well formed. These checks prove the
 * records agree with each other: one tenant per file, unique ids, a contiguous
 * immutable revision history whose hashes still match, deployments that point
 * at the revision they claim, resolvable principals, at least one owner, and an
 * audit trail that only ever moved forward. They run before a write and after
 * a load, so a hand-edited or copied file is refused instead of served.
 */
import { revisionContentHash } from './hash'
import type { ControlPlaneState } from './schemas'

export interface StateProblem {
  code: string
  message: string
}

function duplicates(kind: string, ids: readonly string[]): StateProblem[] {
  const seen = new Set<string>()
  const repeated = new Set<string>()
  for (const id of ids) {
    if (seen.has(id)) repeated.add(id)
    seen.add(id)
  }
  return [...repeated].sort().map((id) => ({
    code: 'state/duplicate-id',
    message: `${kind} id "${id}" appears more than once.`
  }))
}

export function controlPlaneStateProblems(state: ControlPlaneState): StateProblem[] {
  const problems: StateProblem[] = []
  const installationId = state.installationId
  const namespaceId = state.namespace.id

  const tenant = (
    kind: string,
    id: string,
    recordInstallationId: string,
    recordNamespaceId: string
  ): void => {
    if (recordInstallationId !== installationId) {
      problems.push({
        code: 'tenant/installation-mismatch',
        message: `${kind} "${id}" belongs to installation "${recordInstallationId}", not "${installationId}".`
      })
    }
    if (recordNamespaceId !== namespaceId) {
      problems.push({
        code: 'tenant/namespace-mismatch',
        message: `${kind} "${id}" belongs to namespace "${recordNamespaceId}", not "${namespaceId}".`
      })
    }
  }

  if (state.namespace.installationId !== installationId) {
    problems.push({
      code: 'tenant/installation-mismatch',
      message: `Namespace "${namespaceId}" belongs to installation "${state.namespace.installationId}", not "${installationId}".`
    })
  }

  for (const agent of state.agents) tenant('Agent', agent.id, agent.installationId, agent.namespaceId)
  for (const revision of state.revisions) {
    tenant('AgentRevision', revision.id, revision.installationId, revision.namespaceId)
  }
  for (const deployment of state.deployments) {
    tenant('Deployment', deployment.id, deployment.installationId, deployment.namespaceId)
  }
  for (const principal of state.servicePrincipals) {
    tenant('ServicePrincipal', principal.id, principal.installationId, principal.namespaceId)
  }
  for (const binding of state.roleBindings) {
    tenant('RoleBinding', binding.id, binding.installationId, binding.namespaceId)
  }
  for (const entry of state.audit) tenant('AuditRecord', entry.id, entry.installationId, entry.namespaceId)

  problems.push(
    ...duplicates('Agent', state.agents.map((agent) => agent.id)),
    ...duplicates('Agent name', state.agents.map((agent) => agent.name)),
    ...duplicates('AgentRevision', state.revisions.map((revision) => revision.id)),
    ...duplicates('Deployment', state.deployments.map((deployment) => deployment.id)),
    ...duplicates('ServicePrincipal', state.servicePrincipals.map((principal) => principal.id)),
    ...duplicates('ServicePrincipal name', state.servicePrincipals.map((principal) => principal.name)),
    ...duplicates('RoleBinding', state.roleBindings.map((binding) => binding.id)),
    ...duplicates('AuditRecord', state.audit.map((entry) => entry.id))
  )

  const principals = new Map(state.servicePrincipals.map((principal) => [principal.id, principal]))
  const agents = new Map(state.agents.map((agent) => [agent.id, agent]))
  const revisions = new Map(state.revisions.map((revision) => [revision.id, revision]))

  for (const agent of state.agents) {
    if (!principals.has(agent.servicePrincipalId)) {
      problems.push({
        code: 'agent/unknown-principal',
        message: `Agent "${agent.id}" names service principal "${agent.servicePrincipalId}", which does not exist.`
      })
    }
    const owned = state.revisions
      .filter((revision) => revision.agentId === agent.id)
      .map((revision) => revision.revision)
      .sort((a, b) => a - b)
    if (owned.length !== agent.latestRevision) {
      problems.push({
        code: 'revision/latest-mismatch',
        message: `Agent "${agent.id}" points at revision ${agent.latestRevision} but owns ${owned.length} revision(s).`
      })
    }
    for (let index = 0; index < owned.length; index += 1) {
      if (owned[index] !== index + 1) {
        problems.push({
          code: 'revision/non-contiguous',
          message: `Agent "${agent.id}" revision history has a gap at ${index + 1}.`
        })
        break
      }
    }
  }

  for (const revision of state.revisions) {
    const owner = agents.get(revision.agentId)
    if (!owner) {
      problems.push({
        code: 'revision/orphan',
        message: `AgentRevision "${revision.id}" belongs to agent "${revision.agentId}", which does not exist.`
      })
    } else if (revision.revision > owner.latestRevision) {
      problems.push({
        code: 'revision/beyond-latest',
        message: `AgentRevision "${revision.id}" is number ${revision.revision}, beyond latest ${owner.latestRevision}.`
      })
    }
    if (revisionContentHash(revision.spec) !== revision.contentHash) {
      problems.push({
        code: 'revision/hash-mismatch',
        message: `AgentRevision "${revision.id}" no longer matches its content hash; it was edited after admission.`
      })
    }
  }

  const currentByAgent = new Map<string, string>()
  for (const deployment of state.deployments) {
    const revision = revisions.get(deployment.revisionId)
    if (
      !revision ||
      revision.agentId !== deployment.agentId ||
      revision.revision !== deployment.revision
    ) {
      problems.push({
        code: 'deployment/revision-mismatch',
        message: `Deployment "${deployment.id}" names revision "${deployment.revisionId}" (#${deployment.revision}) that does not belong to agent "${deployment.agentId}".`
      })
    }
    if (deployment.status === 'pending' || deployment.status === 'active') {
      const existing = currentByAgent.get(deployment.agentId)
      if (existing) {
        problems.push({
          code: 'deployment/multiple-current',
          message: `Agent "${deployment.agentId}" has two current deployments: "${existing}" and "${deployment.id}".`
        })
      } else {
        currentByAgent.set(deployment.agentId, deployment.id)
      }
    }
  }

  for (const agent of state.agents) {
    const current = currentByAgent.get(agent.id) ?? null
    if ((agent.currentDeploymentId ?? null) !== current) {
      problems.push({
        code: 'deployment/current-mismatch',
        message: `Agent "${agent.id}" points at current deployment "${agent.currentDeploymentId ?? 'none'}" but the deployment records say "${current ?? 'none'}".`
      })
    }
  }

  for (const binding of state.roleBindings) {
    const principal = principals.get(binding.principalId)
    if (!principal) {
      problems.push({
        code: 'roleBinding/unknown-principal',
        message: `RoleBinding "${binding.id}" names principal "${binding.principalId}", which does not exist.`
      })
    } else if (principal.disabled) {
      problems.push({
        code: 'roleBinding/disabled-principal',
        message: `RoleBinding "${binding.id}" names disabled principal "${binding.principalId}".`
      })
    }
  }
  if (!state.roleBindings.some((binding) => binding.role === 'owner')) {
    problems.push({
      code: 'roleBinding/no-owner',
      message: `Namespace "${namespaceId}" has no owner binding.`
    })
  }

  for (let index = 1; index < state.audit.length; index += 1) {
    if (state.audit[index].at < state.audit[index - 1].at) {
      problems.push({
        code: 'audit/out-of-order',
        message: `Audit record "${state.audit[index].id}" is older than the record before it; the trail is append-only.`
      })
      break
    }
  }

  return problems
}
