/**
 * Agent Identity & Access contract: stable agent principals with no
 * inherited rights, role validation, fail-closed authorization (unknown
 * principal, no grant, restriction wins, namespace and resource scoping),
 * the Sandbox Grants denial-to-grant flow, and persistence across
 * instances. Tmp-dir backed; no profile touched.
 */
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { AgentIam, AgentIamError } from './agentIam'
import type { PermissionAction } from './agentIam'

function makeService(): { service: AgentIam; dir: string; storeFile: string } {
  const dir = mkdtempSync(join(tmpdir(), 'si-agent-iam-'))
  return {
    service: new AgentIam({ rootDir: dir }),
    dir,
    storeFile: join(dir, 'agent-iam', 'store.json')
  }
}

/** A principal with a read grant on documents in ns-a, unless overridden. */
function setupAllowed(
  service: AgentIam,
  overrides: { namespaceId?: string; resourceId?: string } = {}
): { principalId: string; roleId: string; bindingId: string } {
  const principal = service.ensureAgentPrincipal('agent-1', 'ns-a')
  const role = service.createRole({
    name: 'reader',
    permissions: [{ action: 'read', resourceKind: 'document' }]
  })
  const binding = service.bind({
    subjectId: principal.id,
    roleId: role.id,
    namespaceId: overrides.namespaceId ?? 'ns-a',
    ...(overrides.resourceId
      ? { resourceKind: 'document', resourceId: overrides.resourceId }
      : {})
  })
  return { principalId: principal.id, roleId: role.id, bindingId: binding.id }
}

describe('agent principals', () => {
  it('are stable and idempotent per agent id', () => {
    const { service } = makeService()
    const first = service.ensureAgentPrincipal('agent-1', 'ns-a', 'Researcher')
    const second = service.ensureAgentPrincipal('agent-1', 'ns-a', 'Renamed')
    expect(second.id).toBe(first.id)
    expect(second.createdAt).toBe(first.createdAt)
    expect(second.kind).toBe('agent')

    const other = service.ensureAgentPrincipal('agent-2', 'ns-a')
    expect(other.id).not.toBe(first.id)
  })

  it('start with no rights — nothing is inherited from a creator', () => {
    const { service } = makeService()
    // Even the human who will create bindings has rights only via a binding;
    // a freshly minted agent principal has none at all.
    const human = service.ensurePrincipal({ kind: 'human', namespaceId: 'ns-a' })
    const role = service.createRole({
      permissions: [{ action: 'administer', resourceKind: 'workspace' }]
    })
    service.bind({ subjectId: human.id, roleId: role.id, namespaceId: 'ns-a' })

    const agent = service.ensureAgentPrincipal('agent-1', 'ns-a')
    expect(
      service.authorize({
        principalId: agent.id,
        action: 'administer',
        resourceKind: 'workspace',
        namespaceId: 'ns-a'
      })
    ).toEqual({ allowed: false, reason: 'no_grant' })
  })

  it('mints service and human principals, and refuses agent kind there', () => {
    const { service } = makeService()
    const svc = service.ensurePrincipal({ kind: 'service', namespaceId: 'ns-a', label: 'build' })
    expect(svc.kind).toBe('service')
    expect(svc.label).toBe('build')
    expect(
      service.ensurePrincipal({ kind: 'human', namespaceId: 'ns-a' }).kind
    ).toBe('human')
    expect(() =>
      service.ensurePrincipal({ kind: 'agent' as never, namespaceId: 'ns-a' })
    ).toThrow(AgentIamError)
    expect(() => service.ensureAgentPrincipal('  ', 'ns-a')).toThrow(AgentIamError)
    expect(() => service.ensureAgentPrincipal('agent-1', ' ')).toThrow(AgentIamError)
  })
})

describe('roles and bindings', () => {
  it('validates role permissions and dedupes them', () => {
    const { service } = makeService()
    expect(() => service.createRole({ permissions: [] })).toThrow(AgentIamError)
    expect(() =>
      service.createRole({
        permissions: [{ action: 'fly' as never, resourceKind: 'document' }]
      })
    ).toThrow(AgentIamError)
    expect(() =>
      service.createRole({ permissions: [{ action: 'read', resourceKind: ' ' }] })
    ).toThrow(AgentIamError)

    const role = service.createRole({
      permissions: [
        { action: 'read', resourceKind: 'document' },
        { action: 'read', resourceKind: 'document' },
        { action: 'update', resourceKind: 'document' }
      ]
    })
    expect(role.permissions).toEqual([
      { action: 'read', resourceKind: 'document' },
      { action: 'update', resourceKind: 'document' }
    ])
  })

  it('requires known subject and role, and both-or-neither resource scoping', () => {
    const { service } = makeService()
    const principal = service.ensureAgentPrincipal('agent-1', 'ns-a')
    const role = service.createRole({
      permissions: [{ action: 'read', resourceKind: 'document' }]
    })
    expect(() =>
      service.bind({ subjectId: 'missing', roleId: role.id })
    ).toThrow(AgentIamError)
    expect(() =>
      service.bind({ subjectId: principal.id, roleId: 'missing' })
    ).toThrow(AgentIamError)
    expect(() =>
      service.bind({ subjectId: principal.id, roleId: role.id, resourceKind: 'document' })
    ).toThrow(AgentIamError)
    expect(() =>
      service.bind({ subjectId: principal.id, roleId: role.id, resourceId: 'doc-1' })
    ).toThrow(AgentIamError)
  })

  it('revokes a binding so the grant stops allowing', () => {
    const { service } = makeService()
    const { principalId, bindingId } = setupAllowed(service)
    const request = {
      principalId,
      action: 'read' as PermissionAction,
      resourceKind: 'document',
      namespaceId: 'ns-a'
    }
    expect(service.authorize(request).allowed).toBe(true)
    expect(service.revokeBinding(bindingId)).toBe(true)
    expect(service.authorize(request)).toEqual({ allowed: false, reason: 'no_grant' })
    expect(service.revokeBinding(bindingId)).toBe(false)
    expect(service.revokeBinding('missing')).toBe(false)
  })
})

describe('authorization (fail-closed)', () => {
  it('allows via an exact binding and reports the role', () => {
    const { service } = makeService()
    const { principalId, roleId } = setupAllowed(service)
    expect(
      service.authorize({
        principalId,
        action: 'read',
        resourceKind: 'document',
        namespaceId: 'ns-a'
      })
    ).toEqual({ allowed: true, reason: 'allowed', roleId })
  })

  it('denies with no grant, and for actions or kinds the role does not cover', () => {
    const { service } = makeService()
    const { principalId } = setupAllowed(service)
    expect(
      service.authorize({
        principalId,
        action: 'delete',
        resourceKind: 'document',
        namespaceId: 'ns-a'
      })
    ).toEqual({ allowed: false, reason: 'no_grant' })
    expect(
      service.authorize({
        principalId,
        action: 'read',
        resourceKind: 'spreadsheet',
        namespaceId: 'ns-a'
      })
    ).toEqual({ allowed: false, reason: 'no_grant' })
  })

  it('denies an unknown principal', () => {
    const { service } = makeService()
    expect(
      service.authorize({
        principalId: 'nobody',
        action: 'read',
        resourceKind: 'document',
        namespaceId: 'ns-a'
      })
    ).toEqual({ allowed: false, reason: 'unknown_principal' })
  })

  it('lets a restriction override an otherwise allowing grant', () => {
    const { service } = makeService()
    const { principalId } = setupAllowed(service)
    service.restrict({ action: 'read', resourceKind: 'document', namespaceId: 'ns-a' })
    expect(
      service.authorize({
        principalId,
        action: 'read',
        resourceKind: 'document',
        namespaceId: 'ns-a'
      })
    ).toEqual({ allowed: false, reason: 'restriction' })
  })

  it('applies an installation-wide restriction (no namespace) everywhere', () => {
    const { service } = makeService()
    const { principalId } = setupAllowed(service)
    service.restrict({ action: 'read', resourceKind: 'document' })
    expect(
      service.authorize({
        principalId,
        action: 'read',
        resourceKind: 'document',
        namespaceId: 'ns-a'
      })
    ).toEqual({ allowed: false, reason: 'restriction' })
  })

  it('does not apply a restriction outside its namespace', () => {
    const { service } = makeService()
    const { principalId } = setupAllowed(service)
    service.restrict({ action: 'read', resourceKind: 'document', namespaceId: 'ns-b' })
    expect(
      service.authorize({
        principalId,
        action: 'read',
        resourceKind: 'document',
        namespaceId: 'ns-a'
      }).allowed
    ).toBe(true)
  })

  it('scopes grants to their namespace: ns-a does not allow ns-b', () => {
    const { service } = makeService()
    const { principalId } = setupAllowed(service)
    expect(
      service.authorize({
        principalId,
        action: 'read',
        resourceKind: 'document',
        namespaceId: 'ns-b'
      })
    ).toEqual({ allowed: false, reason: 'no_grant' })
  })

  it('scopes grants to one exact resource when both kind and id are given', () => {
    const { service } = makeService()
    const { principalId } = setupAllowed(service, { resourceId: 'doc-1' })
    const base = { principalId, action: 'read' as PermissionAction, resourceKind: 'document', namespaceId: 'ns-a' }
    expect(service.authorize({ ...base, resourceId: 'doc-1' }).allowed).toBe(true)
    expect(service.authorize({ ...base, resourceId: 'doc-2' })).toEqual({
      allowed: false,
      reason: 'no_grant'
    })
    expect(service.authorize(base)).toEqual({ allowed: false, reason: 'no_grant' })
  })

  it('fails closed on invalid input instead of throwing', () => {
    const { service } = makeService()
    const { principalId } = setupAllowed(service)
    expect(
      service.authorize({
        principalId,
        action: 'fly' as never,
        resourceKind: 'document',
        namespaceId: 'ns-a'
      }).allowed
    ).toBe(false)
    expect(
      service.authorize({ principalId, action: 'read', resourceKind: ' ', namespaceId: 'ns-a' })
        .allowed
    ).toBe(false)
  })

  it('does not let a caller mutate its way into a grant via returned objects', () => {
    const { service } = makeService()
    const principal = service.ensureAgentPrincipal('agent-1', 'ns-a')
    const role = service.createRole({
      permissions: [{ action: 'read', resourceKind: 'document' }]
    })
    // Rewriting the returned role copy must not rewrite the stored role.
    role.permissions.push({ action: 'administer', resourceKind: 'workspace' })
    service.bind({ subjectId: principal.id, roleId: role.id, namespaceId: 'ns-a' })
    expect(
      service.authorize({
        principalId: principal.id,
        action: 'administer',
        resourceKind: 'workspace',
        namespaceId: 'ns-a'
      }).allowed
    ).toBe(false)
  })
})

describe('Sandbox Grants', () => {
  it('records a denial, grants it on approval, and stops matching after revoke', () => {
    const { service } = makeService()
    const agent = service.ensureAgentPrincipal('agent-1', 'ns-a')
    const denial = service.recordDenial({
      principalId: agent.id,
      namespaceId: 'ns-a',
      kind: 'network',
      detail: 'connect to api.example.com:443'
    })
    expect(denial.status).toBe('open')
    expect(service.listDenials('ns-a')).toHaveLength(1)
    expect(service.listDenials('ns-b')).toHaveLength(0)
    expect(service.hasSandboxGrant('ns-a', 'network', 'api.example.com')).toBe(false)

    const grant = service.grantFromDenial(denial.id, agent.id)
    expect(grant).toMatchObject({
      denialId: denial.id,
      namespaceId: 'ns-a',
      kind: 'network',
      detail: 'connect to api.example.com:443',
      approvedBy: agent.id,
      revoked: false
    })
    expect(service.listDenials()[0]!.status).toBe('granted')
    expect(service.listGrants('ns-a')).toHaveLength(1)
    expect(service.hasSandboxGrant('ns-a', 'network', 'api.example.com')).toBe(true)
    expect(service.hasSandboxGrant('ns-a', 'network', 'other.example.com')).toBe(false)
    expect(service.hasSandboxGrant('ns-b', 'network', 'api.example.com')).toBe(false)
    expect(service.hasSandboxGrant('ns-a', 'filesystem', 'api.example.com')).toBe(false)

    // A granted denial cannot be granted again.
    expect(() => service.grantFromDenial(denial.id, agent.id)).toThrow(AgentIamError)

    expect(service.revokeGrant(grant.id)).toBe(true)
    expect(service.hasSandboxGrant('ns-a', 'network', 'api.example.com')).toBe(false)
    expect(service.listGrants()[0]!.revoked).toBe(true)
    expect(service.revokeGrant(grant.id)).toBe(false)
    expect(service.revokeGrant('missing')).toBe(false)
  })

  it('dismisses an open denial and refuses to grant it afterwards', () => {
    const { service } = makeService()
    const agent = service.ensureAgentPrincipal('agent-1', 'ns-a')
    const denial = service.recordDenial({
      principalId: agent.id,
      namespaceId: 'ns-a',
      kind: 'process',
      detail: 'spawn helper-binary'
    })
    expect(service.dismissDenial(denial.id).status).toBe('dismissed')
    expect(() => service.grantFromDenial(denial.id, agent.id)).toThrow(AgentIamError)
    expect(service.hasSandboxGrant('ns-a', 'process', 'helper-binary')).toBe(false)

    expect(() => service.dismissDenial('missing')).toThrow(AgentIamError)
    expect(() => service.grantFromDenial('missing', agent.id)).toThrow(AgentIamError)
    expect(() =>
      service.recordDenial({
        principalId: agent.id,
        namespaceId: 'ns-a',
        kind: 'socket' as never,
        detail: 'anything'
      })
    ).toThrow(AgentIamError)
  })
})

describe('persistence', () => {
  it('round-trips through disk across instances', () => {
    const { service, dir } = makeService()
    const { principalId, roleId } = setupAllowed(service)
    const agent = service.ensureAgentPrincipal('agent-1', 'ns-a')
    const denial = service.recordDenial({
      principalId: agent.id,
      namespaceId: 'ns-a',
      kind: 'filesystem',
      detail: 'write to shared/reports'
    })
    const grant = service.grantFromDenial(denial.id, principalId)

    const reopened = new AgentIam({ rootDir: dir })
    // Agent principal identity is stable across instances too.
    expect(reopened.ensureAgentPrincipal('agent-1', 'ns-a').id).toBe(agent.id)
    expect(
      reopened.authorize({
        principalId,
        action: 'read',
        resourceKind: 'document',
        namespaceId: 'ns-a'
      })
    ).toEqual({ allowed: true, reason: 'allowed', roleId })
    expect(reopened.listDenials('ns-a')[0]!.status).toBe('granted')
    expect(reopened.listGrants('ns-a')[0]!.id).toBe(grant.id)
    expect(reopened.hasSandboxGrant('ns-a', 'filesystem', 'shared/reports')).toBe(true)
  })

  it('writes the store under agent-iam/store.json', () => {
    const { service, storeFile } = makeService()
    service.ensureAgentPrincipal('agent-1', 'ns-a')
    expect(existsSync(storeFile)).toBe(true)
    const parsed = JSON.parse(readFileSync(storeFile, 'utf8')) as { version: number }
    expect(parsed.version).toBe(1)
  })

  it('fails closed on a corrupt store and leaves the file unchanged', () => {
    const { service, dir, storeFile } = makeService()
    const { principalId } = setupAllowed(service)
    // Corrupt the file on disk, then reopen: authorization must deny and
    // mutations must refuse rather than overwrite the bytes.
    writeFileSync(storeFile, 'not json', 'utf8')

    const reopened = new AgentIam({ rootDir: dir })
    expect(
      reopened.authorize({
        principalId,
        action: 'read',
        resourceKind: 'document',
        namespaceId: 'ns-a'
      }).allowed
    ).toBe(false)
    expect(() => reopened.ensureAgentPrincipal('agent-9', 'ns-a')).toThrow(AgentIamError)
    expect(readFileSync(storeFile, 'utf8')).toBe('not json')
  })
})

describe('dispatch-ready IAM helpers', () => {
  /** A principal with an operate grant on one exact tool in ns-a. */
  function setupToolAllowed(
    service: AgentIam,
    toolName = 'run_command'
  ): { principalId: string; roleId: string; bindingId: string } {
    const principal = service.ensureAgentPrincipal('agent-1', 'ns-a')
    const role = service.createRole({
      name: 'operator',
      permissions: [{ action: 'operate', resourceKind: 'tool' }]
    })
    const binding = service.bind({
      subjectId: principal.id,
      roleId: role.id,
      namespaceId: 'ns-a',
      resourceKind: 'tool',
      resourceId: toolName
    })
    return { principalId: principal.id, roleId: role.id, bindingId: binding.id }
  }

  it('hasAnyPolicy is false before a bind, true after, and false after revokeBinding', () => {
    const { service } = makeService()
    const principal = service.ensureAgentPrincipal('agent-1', 'ns-a')
    expect(service.hasAnyPolicy(principal.id)).toBe(false)

    const role = service.createRole({
      permissions: [{ action: 'read', resourceKind: 'document' }]
    })
    const binding = service.bind({
      subjectId: principal.id,
      roleId: role.id,
      namespaceId: 'ns-a'
    })
    expect(service.hasAnyPolicy(principal.id)).toBe(true)

    expect(service.revokeBinding(binding.id)).toBe(true)
    expect(service.hasAnyPolicy(principal.id)).toBe(false)
  })

  it('hasAnyPolicy does not count restrictions alone (they are not subject-bound)', () => {
    const { service } = makeService()
    const principal = service.ensureAgentPrincipal('agent-1', 'ns-a')
    service.restrict({ action: 'operate', resourceKind: 'tool', namespaceId: 'ns-a' })
    expect(service.hasAnyPolicy(principal.id)).toBe(false)
    expect(service.policiesForPrincipal(principal.id)).toEqual({ bindings: [], roleIds: [] })
  })

  it('returns false/empty for an unknown principal without throwing', () => {
    const { service } = makeService()
    service.ensureAgentPrincipal('agent-1', 'ns-a')
    expect(service.hasAnyPolicy('nobody')).toBe(false)
    expect(service.hasAnyPolicy('  ')).toBe(false)
    expect(service.policiesForPrincipal('nobody')).toEqual({ bindings: [], roleIds: [] })
    expect(service.policiesForPrincipal('')).toEqual({ bindings: [], roleIds: [] })
    expect(
      service.authorizeToolUsage({
        principalId: 'nobody',
        namespaceId: 'ns-a',
        toolName: 'run_command',
        permission: 'operate'
      })
    ).toEqual({ allowed: false, reason: 'unknown_principal' })
  })

  it('authorizeToolUsage allows via a tool-resource binding and denies other tools/permissions', () => {
    const { service } = makeService()
    const { principalId, roleId } = setupToolAllowed(service)
    expect(
      service.authorizeToolUsage({
        principalId,
        namespaceId: 'ns-a',
        toolName: 'run_command',
        permission: 'operate'
      })
    ).toEqual({ allowed: true, reason: 'allowed', roleId })
    expect(
      service.authorizeToolUsage({
        principalId,
        namespaceId: 'ns-a',
        toolName: 'other_tool',
        permission: 'operate'
      })
    ).toEqual({ allowed: false, reason: 'no_grant' })
    expect(
      service.authorizeToolUsage({
        principalId,
        namespaceId: 'ns-a',
        toolName: 'run_command',
        permission: 'read'
      })
    ).toEqual({ allowed: false, reason: 'no_grant' })
    expect(
      service.authorizeToolUsage({
        principalId,
        namespaceId: 'ns-b',
        toolName: 'run_command',
        permission: 'operate'
      })
    ).toEqual({ allowed: false, reason: 'no_grant' })
  })

  it('authorizeToolUsage denies without a binding', () => {
    const { service } = makeService()
    const principal = service.ensureAgentPrincipal('agent-1', 'ns-a')
    // A role existing is not enough — only a binding for this principal grants.
    service.createRole({ permissions: [{ action: 'operate', resourceKind: 'tool' }] })
    expect(
      service.authorizeToolUsage({
        principalId: principal.id,
        namespaceId: 'ns-a',
        toolName: 'run_command',
        permission: 'operate'
      })
    ).toEqual({ allowed: false, reason: 'no_grant' })
  })

  it('authorizeToolUsage is denied when a restriction on the tool kind overrides the grant', () => {
    const { service } = makeService()
    const { principalId } = setupToolAllowed(service)
    service.restrict({
      action: 'operate',
      resourceKind: 'tool',
      namespaceId: 'ns-a',
      resourceId: 'run_command'
    })
    expect(
      service.authorizeToolUsage({
        principalId,
        namespaceId: 'ns-a',
        toolName: 'run_command',
        permission: 'operate'
      })
    ).toEqual({ allowed: false, reason: 'restriction' })
  })

  it('policiesForPrincipal returns copies — mutating them does not affect the store', () => {
    const { service } = makeService()
    const { principalId, roleId } = setupToolAllowed(service)

    const first = service.policiesForPrincipal(principalId)
    expect(first.bindings).toHaveLength(1)
    expect(first.bindings[0]).toMatchObject({
      subjectId: principalId,
      roleId,
      namespaceId: 'ns-a',
      resourceKind: 'tool',
      resourceId: 'run_command'
    })
    expect(first.roleIds).toEqual([roleId])

    // Mutate everything the caller was handed back.
    first.bindings[0]!.subjectId = 'evil'
    first.bindings[0]!.roleId = 'evil-role'
    first.bindings.push({ id: 'fake-binding', subjectId: 'evil', roleId: 'evil-role' })
    first.roleIds.push('evil-role')

    const second = service.policiesForPrincipal(principalId)
    expect(second.bindings).toHaveLength(1)
    expect(second.bindings[0]).toMatchObject({
      subjectId: principalId,
      roleId,
      resourceKind: 'tool',
      resourceId: 'run_command'
    })
    expect(second.roleIds).toEqual([roleId])
    expect(service.hasAnyPolicy(principalId)).toBe(true)
    expect(
      service.authorizeToolUsage({
        principalId,
        namespaceId: 'ns-a',
        toolName: 'run_command',
        permission: 'operate'
      }).allowed
    ).toBe(true)
  })

  it('fails closed on a corrupt store: false/empty/deny, like authorize', () => {
    const { service, dir, storeFile } = makeService()
    const { principalId } = setupToolAllowed(service)
    writeFileSync(storeFile, 'not json', 'utf8')

    const reopened = new AgentIam({ rootDir: dir })
    expect(reopened.hasAnyPolicy(principalId)).toBe(false)
    expect(reopened.policiesForPrincipal(principalId)).toEqual({ bindings: [], roleIds: [] })
    expect(
      reopened.authorizeToolUsage({
        principalId,
        namespaceId: 'ns-a',
        toolName: 'run_command',
        permission: 'operate'
      }).allowed
    ).toBe(false)
  })
})
