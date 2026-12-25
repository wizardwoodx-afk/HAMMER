/**
 * Agent Authority contract: identity registration (least-privilege defaults,
 * unique ids), fail-closed checks for unknown/revoked/expired agents, agent
 * deny patterns, intent-grant narrowing, high-stakes approval step-up with
 * one-use five-minute tokens, pending-approval expiry, and both kill
 * switches. Deterministic via an injected clock.
 */
import { describe, expect, it } from 'vitest'
import {
  AgentAuthority,
  AgentAuthorityError,
  isHighStakesTool,
  toolMatches
} from './agentAuthority'

const MINUTE = 60_000

function makeAuthority(startIso = '2026-01-01T00:00:00.000Z') {
  let nowMs = Date.parse(startIso)
  const auth = new AgentAuthority({ now: () => new Date(nowMs) })
  return {
    auth,
    advance(ms: number): void {
      nowMs += ms
    }
  }
}

function registerReader(auth: AgentAuthority, extra: { scopes?: string[]; denies?: string[] } = {}) {
  return auth.registerAgent({
    id: 'reader-1',
    owner: 'operator@example.test',
    purpose: 'reads team documents and summarizes them',
    scopes: extra.scopes ?? ['file_read'],
    denies: extra.denies ?? []
  })
}

describe('toolMatches', () => {
  it('matches exact names and trailing-* prefixes', () => {
    expect(toolMatches('file_read', 'file_read')).toBe(true)
    expect(toolMatches('file_read', 'file_write')).toBe(false)
    expect(toolMatches('file_*', 'file_read')).toBe(true)
    expect(toolMatches('file_*', 'shell_run')).toBe(false)
    expect(toolMatches('*', 'anything_at_all')).toBe(true)
    expect(toolMatches('fi*e_read', 'file_read')).toBe(false)
  })
})

describe('isHighStakesTool', () => {
  it('flags outward, irreversible, and executing tools', () => {
    for (const tool of [
      'send_email',
      'send_message',
      'draft_email_reply',
      'post_update',
      'publish_page',
      'pay_invoice',
      'charge_card',
      'transfer_funds',
      'submit_form',
      'delete_file',
      'drop_table',
      'shell_run',
      'run_command',
      'execute_code'
    ]) {
      expect(isHighStakesTool(tool), tool).toBe(true)
    }
  })

  it('leaves ordinary read/write tools alone', () => {
    expect(isHighStakesTool('file_read')).toBe(false)
    expect(isHighStakesTool('file_write')).toBe(false)
    expect(isHighStakesTool('search_docs')).toBe(false)
  })
})

describe('registerAgent', () => {
  it('requires id, owner, and purpose and enforces unique ids', () => {
    const { auth } = makeAuthority()
    expect(() =>
      auth.registerAgent({ id: '', owner: 'o@example.test', purpose: 'p' })
    ).toThrow(AgentAuthorityError)
    expect(() =>
      auth.registerAgent({ id: 'a1', owner: '  ', purpose: 'p' })
    ).toThrow(AgentAuthorityError)
    expect(() =>
      auth.registerAgent({ id: 'a1', owner: 'o@example.test', purpose: '' })
    ).toThrow(AgentAuthorityError)

    const identity = registerReader(auth)
    expect(identity.revoked).toBe(false)
    expect(() => registerReader(auth)).toThrow(AgentAuthorityError)
  })

  it('defaults to no scopes (least privilege) and labels default to the id', () => {
    const { auth } = makeAuthority()
    const identity = auth.registerAgent({
      id: 'narrow-1',
      owner: 'operator@example.test',
      purpose: 'summarizes one inbox'
    })
    expect(identity.scopes).toEqual([])
    expect(identity.denies).toEqual([])
    expect(identity.label).toBe('narrow-1')
    expect(identity.createdAt).toBe('2026-01-01T00:00:00.000Z')
    expect(auth.getIdentity('narrow-1')?.id).toBe('narrow-1')
    expect(auth.getIdentity('missing')).toBeNull()
    expect(auth.listAgents().map((agent) => agent.id)).toEqual(['narrow-1'])
    // Nothing allowed until scoped: even a plain read needs approval.
    expect(auth.check({ agentId: 'narrow-1', tool: 'file_read' }).verdict).toBe('require_approval')
  })
})

describe('check basics', () => {
  it('denies unregistered agents outright', () => {
    const { auth } = makeAuthority()
    const decision = auth.check({ agentId: 'ghost', tool: 'file_read' })
    expect(decision.verdict).toBe('deny')
    expect(decision.reason).toBe('unknown_agent')
  })

  it('allows in-scope tools and gates out-of-scope tools behind approval', () => {
    const { auth } = makeAuthority()
    registerReader(auth)

    const allowed = auth.check({ agentId: 'reader-1', tool: 'file_read' })
    expect(allowed.verdict).toBe('allow')
    expect(allowed.reason).toBe('in_scope')

    const gated = auth.check({ agentId: 'reader-1', tool: 'file_write' })
    expect(gated.verdict).toBe('require_approval')
    expect(gated.approvalId).toBeDefined()
    const pending = auth.listPendingApprovals()
    expect(pending).toHaveLength(1)
    expect(pending[0].id).toBe(gated.approvalId)
    expect(pending[0].agentId).toBe('reader-1')
    expect(pending[0].tool).toBe('file_write')
  })

  it('explicit agent denies override any scope', () => {
    const { auth } = makeAuthority()
    registerReader(auth, { scopes: ['*'], denies: ['secret_*'] })
    const decision = auth.check({ agentId: 'reader-1', tool: 'secret_read' })
    expect(decision.verdict).toBe('deny')
    expect(decision.reason).toBe('agent_denied')
  })

  it('denies expired agents', () => {
    const { auth, advance } = makeAuthority()
    auth.registerAgent({
      id: 'temp-1',
      owner: 'operator@example.test',
      purpose: 'short-lived summarizer',
      scopes: ['file_read'],
      ttlMs: 1000
    })
    expect(auth.check({ agentId: 'temp-1', tool: 'file_read' }).verdict).toBe('allow')
    advance(1001)
    const decision = auth.check({ agentId: 'temp-1', tool: 'file_read' })
    expect(decision.verdict).toBe('deny')
    expect(decision.reason).toBe('agent_expired')
    expect(() =>
      auth.grantIntent('temp-1', {
        intent: 'summarize inbox',
        tools: ['file_read'],
        grantedBy: 'operator@example.test'
      })
    ).toThrow(AgentAuthorityError)
  })
})

describe('revokeAgent and the global kill switch', () => {
  it('per-agent revoke denies, stores the reason, and revokes its grants', () => {
    const { auth } = makeAuthority()
    registerReader(auth)
    const grant = auth.grantIntent('reader-1', {
      intent: 'summarize the weekly report',
      tools: ['file_read'],
      grantedBy: 'operator@example.test'
    })

    const revoked = auth.revokeAgent('reader-1', 'owner reported a leak')
    expect(revoked.revoked).toBe(true)
    expect(revoked.revocationReason).toBe('owner reported a leak')

    const decision = auth.check({ agentId: 'reader-1', tool: 'file_read' })
    expect(decision.verdict).toBe('deny')
    expect(decision.reason).toBe('agent_revoked')
    expect(auth.activeGrants('reader-1')).toHaveLength(0)
    expect(auth.check({ agentId: 'reader-1', tool: 'file_read', intentId: grant.id }).verdict).toBe(
      'deny'
    )
    expect(() => auth.revokeAgent('missing', 'cleanup')).toThrow(AgentAuthorityError)
  })

  it('global kill switch denies even in-scope calls until cleared', () => {
    const { auth } = makeAuthority()
    registerReader(auth)

    auth.killSwitch('incident: credential spill suspected')
    const active = auth.isKillSwitchActive()
    expect(active.active).toBe(true)
    expect(active.reason).toBe('incident: credential spill suspected')
    expect(active.at).toBeDefined()

    const blocked = auth.check({ agentId: 'reader-1', tool: 'file_read' })
    expect(blocked.verdict).toBe('deny')
    expect(blocked.reason).toBe('kill_switch_active')

    auth.clearKillSwitch('operator@example.test')
    expect(auth.isKillSwitchActive()).toEqual({ active: false })
    expect(auth.check({ agentId: 'reader-1', tool: 'file_read' }).verdict).toBe('allow')
  })
})

describe('intent grants', () => {
  it('narrows tools and resources to the granted delegation', () => {
    const { auth } = makeAuthority()
    registerReader(auth, { scopes: [] })
    const grant = auth.grantIntent('reader-1', {
      intent: 'summarize doc-a for the standup',
      tools: ['file_read'],
      resources: ['doc-a'],
      grantedBy: 'operator@example.test'
    })
    expect(grant.revoked).toBe(false)
    expect(grant.expiresAt).toBe('2026-01-01T01:00:00.000Z')
    expect(auth.activeGrants('reader-1').map((g) => g.id)).toEqual([grant.id])

    expect(
      auth.check({ agentId: 'reader-1', tool: 'file_read', resource: 'doc-a', intentId: grant.id })
        .verdict
    ).toBe('allow')
    // Tool outside the grant: deny, not an approval queue entry.
    expect(
      auth.check({ agentId: 'reader-1', tool: 'noweb', resource: 'doc-a', intentId: grant.id })
        .verdict
    ).toBe('deny')
    // Resource outside the grant, or missing entirely: deny.
    expect(
      auth.check({ agentId: 'reader-1', tool: 'file_read', resource: 'doc-b', intentId: grant.id })
        .verdict
    ).toBe('deny')
    expect(auth.check({ agentId: 'reader-1', tool: 'file_read', intentId: grant.id }).verdict).toBe(
      'deny'
    )
  })

  it('rejects grants for unknown or revoked agents and empty tool lists', () => {
    const { auth } = makeAuthority()
    expect(() =>
      auth.grantIntent('ghost', {
        intent: 'do a thing',
        tools: ['file_read'],
        grantedBy: 'operator@example.test'
      })
    ).toThrow(AgentAuthorityError)
    registerReader(auth)
    expect(() =>
      auth.grantIntent('reader-1', {
        intent: 'do a thing',
        tools: [],
        grantedBy: 'operator@example.test'
      })
    ).toThrow(AgentAuthorityError)
    auth.revokeAgent('reader-1', 'standing down')
    expect(() =>
      auth.grantIntent('reader-1', {
        intent: 'do a thing',
        tools: ['file_read'],
        grantedBy: 'operator@example.test'
      })
    ).toThrow(AgentAuthorityError)
  })

  it('denies expired and revoked intents', () => {
    const { auth, advance } = makeAuthority()
    registerReader(auth, { scopes: ['*'] })

    const shortGrant = auth.grantIntent('reader-1', {
      intent: 'one quick read',
      tools: ['file_read'],
      grantedBy: 'operator@example.test',
      ttlMs: 1000
    })
    advance(1001)
    const expired = auth.check({ agentId: 'reader-1', tool: 'file_read', intentId: shortGrant.id })
    expect(expired.verdict).toBe('deny')
    expect(expired.reason).toBe('intent_expired')
    expect(auth.activeGrants('reader-1')).toHaveLength(0)

    const grant = auth.grantIntent('reader-1', {
      intent: 'read the report',
      tools: ['file_read'],
      grantedBy: 'operator@example.test'
    })
    expect(auth.revokeIntent(grant.id)).toBe(true)
    expect(auth.revokeIntent(grant.id)).toBe(false)
    const revoked = auth.check({ agentId: 'reader-1', tool: 'file_read', intentId: grant.id })
    expect(revoked.verdict).toBe('deny')
    expect(revoked.reason).toBe('intent_revoked')
  })
})

describe('approvals', () => {
  it('high-stakes tools require approval even in scope; approving allows exactly once', () => {
    const { auth } = makeAuthority()
    registerReader(auth, { scopes: ['*'] })

    const first = auth.check({ agentId: 'reader-1', tool: 'send_email' })
    expect(first.verdict).toBe('require_approval')
    expect(first.approvalId).toBeDefined()

    const decided = auth.decideApproval(first.approvalId as string, true, 'duty-officer@example.test')
    expect(decided.agentId).toBe('reader-1')
    expect(decided.tool).toBe('send_email')
    expect(auth.listPendingApprovals()).toHaveLength(0)

    const allowed = auth.check({ agentId: 'reader-1', tool: 'send_email' })
    expect(allowed.verdict).toBe('allow')
    expect(allowed.reason).toBe('approval_token_consumed')
    // The token is one-use: it is gone, for check() and for direct callers.
    expect(auth.consumeApproval('reader-1', 'send_email')).toBe(false)

    const gatedAgain = auth.check({ agentId: 'reader-1', tool: 'send_email' })
    expect(gatedAgain.verdict).toBe('require_approval')
    expect(gatedAgain.approvalId).toBeDefined()
    expect(gatedAgain.approvalId).not.toBe(first.approvalId)
  })

  it('coalesces repeat checks for the same call into one pending approval', () => {
    const { auth } = makeAuthority()
    registerReader(auth)

    const first = auth.check({ agentId: 'reader-1', tool: 'file_write', resource: 'doc-1' })
    const second = auth.check({ agentId: 'reader-1', tool: 'file_write', resource: 'doc-1' })
    expect(first.verdict).toBe('require_approval')
    expect(second.verdict).toBe('require_approval')
    expect(second.approvalId).toBe(first.approvalId)
    expect(auth.listPendingApprovals()).toHaveLength(1)

    // A different resource is a different pending request.
    const other = auth.check({ agentId: 'reader-1', tool: 'file_write', resource: 'doc-2' })
    expect(other.approvalId).not.toBe(first.approvalId)
    expect(auth.listPendingApprovals()).toHaveLength(2)
  })

  it('a denied approval leaves the call gated', () => {
    const { auth } = makeAuthority()
    registerReader(auth)

    const first = auth.check({ agentId: 'reader-1', tool: 'file_write' })
    expect(first.verdict).toBe('require_approval')
    auth.decideApproval(first.approvalId as string, false, 'duty-officer@example.test')

    const again = auth.check({ agentId: 'reader-1', tool: 'file_write' })
    expect(again.verdict).toBe('require_approval')
    expect(again.approvalId).not.toBe(first.approvalId)
  })

  it('approval tokens expire after five minutes', () => {
    const { auth, advance } = makeAuthority()
    registerReader(auth)

    const { approvalId } = auth.requestApproval({ agentId: 'reader-1', tool: 'file_write' })
    auth.decideApproval(approvalId, true, 'duty-officer@example.test')
    advance(5 * MINUTE + 1)

    expect(auth.consumeApproval('reader-1', 'file_write')).toBe(false)
    expect(auth.check({ agentId: 'reader-1', tool: 'file_write' }).verdict).toBe('require_approval')
  })

  it('expired pending approvals are dropped fail-closed', () => {
    const { auth, advance } = makeAuthority()
    registerReader(auth)

    const first = auth.check({ agentId: 'reader-1', tool: 'file_write' })
    const approvalId = first.approvalId as string
    advance(31 * MINUTE)

    expect(auth.listPendingApprovals()).toHaveLength(0)
    expect(() =>
      auth.decideApproval(approvalId, true, 'duty-officer@example.test')
    ).toThrow(AgentAuthorityError)
    // Still gated: the stale request created no token and no allowance.
    expect(auth.check({ agentId: 'reader-1', tool: 'file_write' }).verdict).toBe('require_approval')
    expect(auth.consumeApproval('reader-1', 'file_write')).toBe(false)
  })
})

describe('clock and ttl hardening', () => {
  it('fails closed when the injected clock returns an invalid date', () => {
    let nowMs = Date.parse('2026-01-01T00:00:00.000Z')
    const auth = new AgentAuthority({ now: () => new Date(nowMs) })
    registerReader(auth, { scopes: ['file_read'] })
    nowMs = Number.NaN
    // check() must deny, never treat NaN comparisons as "not expired".
    expect(auth.check({ agentId: 'reader-1', tool: 'file_read' }).verdict).toBe('deny')
    expect(() =>
      auth.registerAgent({ id: 'late-1', owner: 'o@example.test', purpose: 'p' })
    ).toThrow(AgentAuthorityError)
  })

  it('rejects non-positive ttlMs at registration and grant time', () => {
    const { auth } = makeAuthority()
    expect(() =>
      auth.registerAgent({ id: 'bad-ttl', owner: 'o@example.test', purpose: 'p', ttlMs: -1 })
    ).toThrow(AgentAuthorityError)
    registerReader(auth)
    expect(() =>
      auth.grantIntent('reader-1', {
        intent: 'read',
        tools: ['file_read'],
        grantedBy: 'o@example.test',
        ttlMs: 0
      })
    ).toThrow(AgentAuthorityError)
  })
})

describe('activitySnapshot', () => {
  it('reports the kill switch, per-agent pendings, and active grants', () => {
    const { auth } = makeAuthority()
    registerReader(auth)
    auth.registerAgent({
      id: 'writer-1',
      label: 'Writer',
      owner: 'operator@example.test',
      purpose: 'drafts summaries for review',
      scopes: ['file_write']
    })
    auth.grantIntent('reader-1', {
      intent: 'read the weekly report',
      tools: ['file_read'],
      grantedBy: 'operator@example.test'
    })
    const gated = auth.check({ agentId: 'reader-1', tool: 'file_write' })
    expect(gated.verdict).toBe('require_approval')

    const snapshot = auth.activitySnapshot()
    expect(snapshot.killSwitchActive).toBe(false)
    expect(snapshot.pendingApprovals).toBe(1)
    expect(snapshot.agents).toEqual([
      { id: 'reader-1', label: 'reader-1', revoked: false, pendingApprovals: 1, activeGrants: 1 },
      { id: 'writer-1', label: 'Writer', revoked: false, pendingApprovals: 0, activeGrants: 0 }
    ])

    auth.killSwitch('nightly freeze')
    expect(auth.activitySnapshot().killSwitchActive).toBe(true)
  })
})
