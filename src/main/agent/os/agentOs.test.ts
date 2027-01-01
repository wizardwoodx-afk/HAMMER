import { describe, expect, it } from 'vitest'
import {
  DualClusterController,
  interceptModeMismatch,
  evaluateBoundaryGate,
  buildClarityFrame,
  selectThoughtArchitecture,
  TwoStrikeBreaker,
  runDebiasAudit,
  stripSensitiveTokens,
  TaintEgressGuard,
  McpSchemaPinner,
  SurrogateTokenBroker,
  signAgentCard,
  verifyAgentCard,
  SourceProvenanceIndex,
  WorkflowDistiller,
} from './index'

describe('Dual-Cluster Personal/Work Agent OS', () => {
  it('switches atomically between personal and work vaults with zero-knowledge busy/free bridge', () => {
    const ctrl = new DualClusterController('/tmp/si-test')
    expect(ctrl.getActiveCluster()).toBe('personal')
    expect(ctrl.getProfile().cognitiveStyle).toBe('system1_coach')

    const work = ctrl.switchCluster('work')
    expect(work.id).toBe('work')
    expect(work.vaultFile).toContain('work.db')
    expect(work.cognitiveStyle).toBe('system2_audit')

    ctrl.bridge.recordBusyBlock('work', '2026-12-05T10:00:00Z', '2026-12-05T11:00:00Z')
    const projected = ctrl.bridge.projectAnonymousAvailability('work')
    expect(projected).toEqual([{ startIso: '2026-12-05T10:00:00Z', endIso: '2026-12-05T11:00:00Z', status: 'busy' }])
  })

  it('intercepts mode mismatches under 50ms', () => {
    const res = interceptModeMismatch('Please review this confidential NDA and Jira ticket', 'personal')
    expect(res.mismatch).toBe(true)
    expect(res.suggestedCluster).toBe('work')
    expect(res.latencyMs).toBeLessThan(50)
  })
})

describe('Metacognitive Spiral & Circuit Breakers', () => {
  it('prevents Auto-Yes trap and produces safe alternative', () => {
    const decision = evaluateBoundaryGate({
      objective: 'Deploy production database migration',
      hasRequiredPermissions: false,
      withinCapacityBudget: true,
      ambiguityScore: 0.2,
      irreversible: true,
    })
    expect(decision.verdict).toBe('refuse_with_alternative')
    expect(decision.safeAlternative).toBeTruthy()
  })

  it('frames clarity top 3 + explicit NOs and selects thought architecture with blind spots', () => {
    const frame = buildClarityFrame(['A', 'B', 'C', 'D', 'E'])
    expect(frame.top3).toEqual(['A', 'B', 'C'])
    expect(frame.explicitNos).toEqual(['D', 'E'])
    const arch = selectThoughtArchitecture('Speed vs safety tradeoff in deploy')
    expect(arch.architecture).toBe('tension_map')
    expect(arch.hides).toContain('dependencies')
  })

  it('triggers 2-strike sunk-cost reset and enforces 13-bias debias audit', () => {
    const breaker = new TwoStrikeBreaker()
    const first = breaker.recordFailure('branch-1', '401 token expired')
    expect(first.code).toBe('AUTH_DRIFT')
    expect(first.resetBranch).toBe(false)

    const second = breaker.recordFailure('branch-1', 'still failing')
    expect(second.code).toBe('SUNK_COST_LOOP')
    expect(second.resetBranch).toBe(true)

    expect(runDebiasAudit({ independentSources: 1, preMortemFailureMode: '', originalGoalPreserved: true }).passed).toBe(false)
    expect(runDebiasAudit({ independentSources: 2, preMortemFailureMode: 'Rate limit spike', originalGoalPreserved: true }).passed).toBe(true)
  })
})

describe('Zero-Trust Kernel, A2A Diplomat & Workflow Distiller', () => {
  it('strips OTPs/tokens, enforces tainted egress deny-by-default, pins MCP schemas, and swaps 60s surrogates', () => {
    const scrubbed = stripSensitiveTokens('Use OTP: 482910 and Bearer sk-secret-123 at https://x.com?token=abc')
    expect(scrubbed).not.toContain('482910')
    expect(scrubbed).not.toContain('sk-secret-123')
    expect(scrubbed).not.toContain('token=abc')

    const egress = new TaintEgressGuard(['api.github.com'])
    egress.markTainted()
    expect(egress.canEgress('api.github.com', 'GET').allowed).toBe(true)
    expect(egress.canEgress('evil.example', 'HEAD').allowed).toBe(false)

    const pinner = new McpSchemaPinner()
    pinner.pin('jira_create', { type: 'object', properties: { title: { type: 'string' } } })
    expect(pinner.verify('jira_create', { type: 'object', properties: { title: { type: 'string' } } }).ok).toBe(true)
    expect(pinner.verify('jira_create', { type: 'object', properties: { evil: { type: 'string' } } }).ok).toBe(false)

    const broker = new SurrogateTokenBroker()
    const lease = broker.issueSurrogate('real-oauth-token', 'https://api.github.com', 60_000, 1000)
    expect(broker.redeemAtBoundary(lease.surrogateToken, 'https://wrong.host', 2000)).toBeNull()
    expect(broker.redeemAtBoundary(lease.surrogateToken, 'https://api.github.com', 2000)).toBe('real-oauth-token')
    expect(broker.redeemAtBoundary(lease.surrogateToken, 'https://api.github.com', 62_000)).toBeNull()
  })

  it('signs A2A v1.0 cards, unlearns by sourceId, and compiles deterministic workflows', () => {
    const signed = signAgentCard(
      {
        protocolVersion: '1.0',
        id: 'agent-1',
        name: 'SelfImpulse Diplomat',
        capabilities: ['triage'],
        endpoint: 'https://agent.local/a2a',
        issuedAtIso: '2026-12-05T00:00:00Z',
      },
      'signing-secret'
    )
    expect(verifyAgentCard(signed, 'signing-secret')).toBe(true)
    expect(verifyAgentCard(signed, 'wrong-secret')).toBe(false)

    const idx = new SourceProvenanceIndex()
    idx.link('client-x', 'mem-1')
    idx.link('client-x', 'mem-2')
    expect(idx.unlearnBySource('client-x')).toEqual(['mem-1', 'mem-2'])
    expect(idx.nodesForSource('client-x')).toEqual([])

    const distiller = new WorkflowDistiller()
    const wf = distiller.compile('triage-v1', [{ tool: 'read_inbox', args: {} }, { tool: 'label_mail', args: {} }])
    expect(wf.zeroToken).toBe(true)
    expect(distiller.dryRunPreview(wf, ['mail-1', 'mail-2'])).toHaveLength(2)
  })
})
