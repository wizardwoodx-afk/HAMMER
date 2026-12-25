import { createHmac } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  calibrateAskVsAssume,
  classifyToolFailure,
  CommerceMandateBroker,
  CowShadowWorkspace,
  DelayedSendBuffer,
  DeterministicWorkflowEngine,
  evaluateBoundaryGate,
  executeCodeRpc,
  executeWithFailureContract,
  McpSchemaPinner,
  ModeController,
  ModelRouter,
  NeuroSymbolicGate,
  PiiVaultProxy,
  ProvenanceHashLedger,
  routeSystem1Or2,
  routeTypedImpasse,
  runFull13BiasCritic,
  runSplitBrainSolver,
  signAgentCard,
  signWebBotAuthHeaders,
  SleepTimeComputeDaemon,
  stripSensitiveTokens,
  SurrogateTokenBroker,
  SwarmCoordinator,
  TaintEgressGuard,
  TemporalKnowledgeGraph,
  THOUGHT_ARCHITECTURES_16,
  ToolPermissionRegistry,
  TrustedSurfaceSigner,
  TwoStrikeBreaker,
  verifyAgentCard,
  WorldModelSimulator,
} from './index'

describe('12 Release Gates — SelfImpulse Dual-Vault Zero-Trust Metacognitive OS', () => {
  it('Gate 2: Dual-Vault airgap, ZK Busy/Free bridge & <50ms mode-mismatch', () => {
    const root = join(tmpdir(), `si-gate2-${Date.now()}`)
    const mc = new ModeController(root)
    mc.publishBusyBlock('work', '2026-12-08T10:00:00Z', '2026-12-08T11:00:00Z')
    const avail = mc.queryAnonymousAvailability('work')
    expect(avail).toHaveLength(1)
    expect(avail[0]!.busy).toBe(true)
    expect(JSON.stringify(avail[0])).not.toContain('title')

    const mismatch = mc.checkModeMismatch('Please review this confidential NDA and Jira ticket')
    expect(mismatch.mismatch).toBe(true)
    expect(mismatch.suggestedCluster).toBe('work')
    expect(mismatch.latencyMs).toBeLessThan(50)
    mc.closeAll()
    rmSync(root, { recursive: true, force: true })
  })

  it('Gate 3 & 4: Auto-Yes Boundary Gate, Ask-vs-Assume, 16 Architectures, Split-Brain, 13-Bias Critic & World Model', () => {
    const refused = evaluateBoundaryGate({
      objective: 'Drop prod DB',
      hasRequiredPermissions: false,
      withinCapacityBudget: true,
      ambiguityScore: 0.1,
      irreversible: true,
    })
    expect(refused.verdict).toBe('refuse_with_alternative')
    expect(calibrateAskVsAssume(0.9, 0.9, 1).action).toBe('escalate_irreversible')
    expect(routeSystem1Or2({ hasCompiledDag: false, reversible: true, complexity: 0.2, vault: 'personal' })).toBe('system1_fast')

    expect(THOUGHT_ARCHITECTURES_16).toHaveLength(16)
    expect(THOUGHT_ARCHITECTURES_16.every((a) => a.reveals.length > 0 && a.hides.length > 0)).toBe(true)

    const split = runSplitBrainSolver('Fix flaky auth', [
      { id: 'a', description: 'Refresh token proactively', isRootCause: true, evidenceScore: 0.9, reversible: true },
      { id: 'b', description: 'Retry blindly', isRootCause: false, evidenceScore: 0.2, reversible: true },
    ])
    expect(split.selected).toContain('Refresh token')
    expect(split.planB).toBeTruthy()
    expect(split.planC).toBeTruthy()

    const critic = runFull13BiasCritic({
      independentSources: 2,
      preMortemFailureMode: 'OAuth provider outage',
      originalGoalPreserved: true,
    })
    expect(critic.passed).toBe(true)
    expect(critic.checks).toHaveLength(13)

    const sim = new WorldModelSimulator()
    sim.recordOutcome('flaky_tool', false)
    expect(sim.predict('flaky_tool').recommendation).toBe('shadow_first')
  })

  it('Gate 5: 2-Strike Sunk-Cost Breaker & Typed Impasse Routing', () => {
    const breaker = new TwoStrikeBreaker()
    expect(breaker.recordFailure('b1', 'timeout').resetBranch).toBe(false)
    expect(breaker.recordFailure('b1', 'timeout').resetBranch).toBe(true)
    expect(routeTypedImpasse('MISSING_EXTERNAL_DATA')).toBe(1)
    expect(routeTypedImpasse('BLIND_SPOT_HIT')).toBe(2)
    expect(routeTypedImpasse('STRATEGY_FLAW')).toBe(3)
    expect(routeTypedImpasse('TAINT_VIOLATION')).toBe('human')
  })

  it('Gate 6: Contract-bound Swarm enforces typed handoffs, canonical state, <=3 cycle breaker & spend cap', () => {
    const swarm = new SwarmCoordinator({ vault: 'work', maxDepth: 3, budgetCapUsd: 1.0, tokenCap: 5000 })
    const bad = swarm.handoff('boundary_triage_scout', 'clarity_architecture_framer', { freeText: 'nope' })
    expect(bad.ok).toBe(false)

    const h1 = swarm.handoff(
      'boundary_triage_scout',
      'clarity_architecture_framer',
      { schemaId: 'triage.v1', summary: 'Scoped', evidenceRefs: ['ev1'], structuredData: { ok: true } },
      { usd: 0.5, tokens: 1000 }
    )
    expect(h1.ok).toBe(true)

    // Ping-pong cycle A->B then B->A blocked immediately
    const pingPong = swarm.handoff(
      'clarity_architecture_framer',
      'boundary_triage_scout',
      { schemaId: 'triage.v1', summary: 'Bounce', evidenceRefs: [], structuredData: {} },
      { usd: 0.1, tokens: 100 }
    )
    expect(pingPong.ok).toBe(false)

    // Spend cap / negative cost blocked
    const neg = swarm.handoff(
      'clarity_architecture_framer',
      'divergent_lateral_strategist',
      { schemaId: 's.v1', summary: 'Neg', evidenceRefs: [], structuredData: {} },
      { usd: -5, tokens: 100 }
    )
    expect(neg.ok).toBe(false)
  })

  it('Gate 7 & 8: Security Kernel, All-Verb Egress, Airgap, 60s Surrogate, MCP Pinning & PII Proxy', () => {
    const scrubbed = stripSensitiveTokens('OTP is 123-456, sk-1234567890abcdef, https://x.com?jwt=secret123')
    expect(scrubbed).not.toContain('123-456')
    expect(scrubbed).not.toContain('sk-1234567890abcdef')
    expect(scrubbed).not.toContain('jwt=secret123')

    const egress = new TaintEgressGuard(['api.github.com'])
    egress.markTainted('task1')
    expect(egress.canEgress('api.github.com', 'GET', { url: 'https://api.github.com?secret=abc', scope: 'task1' }).allowed).toBe(false)
    expect(egress.canEgress(`${'a'.repeat(50)}.api.github.com`, 'DNS').allowed).toBe(false)
    egress.setAirgap(true)
    expect(egress.canEgress('api.github.com', 'GET').allowed).toBe(false)

    const broker = new SurrogateTokenBroker()
    const lease = broker.issueSurrogate('real-secret', 'api.github.com', 60_000, 1000, {
      verb: 'POST',
      vault: 'work',
      singleUse: true,
    })
    expect(broker.redeemAtBoundary(lease.surrogateToken, 'api.github.com', 2000, { verb: 'GET', vault: 'work' })).toBeNull()
    expect(broker.redeemAtBoundary(lease.surrogateToken, 'api.github.com', 2000, { verb: 'POST', vault: 'personal' })).toBeNull()
    expect(broker.redeemAtBoundary(lease.surrogateToken, 'api.github.com', 2000, { verb: 'POST', vault: 'work' })).toBe('real-secret')
    expect(broker.redeemAtBoundary(lease.surrogateToken, 'api.github.com', 2000, { verb: 'POST', vault: 'work' })).toBeNull()

    const pinner = new McpSchemaPinner()
    pinner.pin('tool1', { a: 1, b: 2 })
    expect(pinner.verify('tool1', { b: 2, a: 1 }).ok).toBe(true)
    expect(() => pinner.pin('tool1', { a: 1, b: 99 })).toThrow()

    const pii = new PiiVaultProxy()
    const redacted = pii.redact('s1', 'Email alice@example.com with sk-1234567890abcdef')
    expect(redacted).not.toContain('alice@example.com')
    expect(redacted).not.toContain('sk-1234567890abcdef')
    const rehydrated = pii.rehydrate('s1', redacted)
    expect(rehydrated).toContain('alice@example.com')
    expect(rehydrated).not.toContain('sk-1234567890abcdef')
  })

  it('Gate 9: CoW Shadow Isolation, 1-Click Rollback, Neuro-Symbolic Gate & Signed Trusted Surface', () => {
    const base = join(tmpdir(), `si-gate9-${Date.now()}`)
    const live = join(base, 'live')
    const shadows = join(base, 'shadows')
    mkdirSync(live, { recursive: true })
    writeFileSync(join(live, 'doc.txt'), 'original', 'utf8')

    const cow = new CowShadowWorkspace(shadows)
    expect(() => cow.forkFile('s1', live, 'C:\\Windows\\win.ini')).toThrow()
    cow.forkFile('s1', live, 'doc.txt')
    cow.writeShadow('s1', 'doc.txt', 'updated')
    expect(readFileSync(join(live, 'doc.txt'), 'utf8')).toBe('original')
    const commit = cow.commitShadow('work', 's1', live, ['doc.txt'])
    expect(readFileSync(join(live, 'doc.txt'), 'utf8')).toBe('updated')
    expect(cow.rollback(commit.commitId)).toBe(true)
    expect(readFileSync(join(live, 'doc.txt'), 'utf8')).toBe('original')

    const gate = new NeuroSymbolicGate()
    expect(gate.canInvoke('t1', 'deploy.production').allowed).toBe(false)
    gate.recordMilestone('t1', 'stage4.debias_passed')
    gate.recordMilestone('t1', 'cow.diff_reviewed')
    gate.recordMilestone('t1', 'trusted_surface.approved')
    expect(gate.canInvoke('t1', 'deploy.production').allowed).toBe(true)

    const signer = new TrustedSurfaceSigner('host-secret-key-at-least-32-bytes!!')
    const prop = signer.signProposal({
      proposalId: 'p1',
      taskId: 't1',
      vault: 'work',
      action: 'deploy.production',
      cowDiffSummary: '1 file',
      preMortemRisks: ['rollback needed'],
      planB: 'revert',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    })
    expect(signer.verifyProposal(prop)).toBe(true)
    expect(signer.verifyProposal(prop)).toBe(false) // replay blocked
    rmSync(base, { recursive: true, force: true })
  })

  it('Gate 10: Temporal Memory Supersession, Quarantine, Unlearning & Selective Remote Wipe', () => {
    const root = join(tmpdir(), `si-gate10-${Date.now()}`)
    const mc = new ModeController(root)
    writeFileSync(join(mc.getHandle('personal').rootDir, 'note.txt'), 'keep me', 'utf8')
    writeFileSync(join(mc.getHandle('work').rootDir, 'secret.txt'), 'wipe me', 'utf8')

    const policyPayload = {
      bundleId: 'b1',
      allowedDomains: ['api.github.com'],
      allowedMcpServers: ['github'],
      requirePiiRedaction: true,
      enforceAirgap: false,
      autonomousSpendCapUsd: 10,
      auditRetentionDays: 90,
    }
    const sig = createHmac('sha256', 'enterprise-secret-key-1234').update(JSON.stringify(policyPayload)).digest('hex')
    expect(mc.applyEnterprisePolicy({ ...policyPayload, signature: sig }, 'enterprise-secret-key-1234')).toBe(true)

    const wipe = mc.selectiveEnterpriseRemoteWipe()
    expect(wipe.personalIntact).toBe(true)
    expect(existsSync(join(mc.getHandle('personal').rootDir, 'note.txt'))).toBe(true)
    expect(existsSync(join(mc.getHandle('work').rootDir, 'secret.txt'))).toBe(false)

    const graph = new TemporalKnowledgeGraph()
    graph.upsertFact({ vault: 'work', subject: 'ClientA', predicate: 'status', object: 'active', sourceId: 'crm:1', taint: 'USER_TRUSTED' })
    graph.upsertFact({ vault: 'work', subject: 'ClientA', predicate: 'status', object: 'offboarded', sourceId: 'crm:1', taint: 'USER_TRUSTED' })
    const untrusted = graph.upsertFact({ vault: 'work', subject: 'ClientA', predicate: 'bank', object: 'evil', sourceId: 'web:9', taint: 'UNTRUSTED_WEB' })
    expect(untrusted.quarantined).toBe(true)
    expect(graph.queryActive('work')).toHaveLength(1)
    expect(graph.queryActive('work')[0]!.object).toBe('offboarded')
    expect(graph.unlearnBySource('work', 'crm:1')).toBe(2)
    mc.closeAll()
    rmSync(root, { recursive: true, force: true })
  })

  it('Gate 11 & 12: 7-Day Shadow, 0-Token Workflow, Sleep-Time Ledger, A2A, WebBotAuth & x402 + Harness', async () => {
    const engine = new DeterministicWorkflowEngine()
    const wf = {
      id: 'wf1',
      vault: 'work' as const,
      name: 'Daily triage',
      inputSchemaJson: JSON.stringify({ repo: 'string' }),
      outputSchemaJson: '{}',
      steps: [{ id: 's1', toolId: 'fetch_issues', argsTemplate: {} }],
      shadowDryRunPassed: true,
      active: true,
    }
    const shadow = engine.runSevenDayShadow(wf, [{ id: 'e1', kind: 'webhook', risk: 'high' }])
    expect(shadow.readOnly).toBe(true)
    expect(shadow.riskFlags).toHaveLength(1)

    const res = await engine.executeCompiled(
      wf,
      { repo: 'selfimpulse' },
      { fetch_issues: async () => ['ok'] },
      async () => 'drifted'
    )
    expect(res.ok).toBe(true)
    expect(res.llmTokensUsed).toBe(0)

    const graph = new TemporalKnowledgeGraph()
    const ledger = new ProvenanceHashLedger()
    const sleep = new SleepTimeComputeDaemon().runConsolidation('work', graph, ledger)
    expect(sleep.ledgerVerified).toBe(true)

    const card = signAgentCard(
      { protocolVersion: '1.0', id: 'si-1', name: 'SelfImpulse', capabilities: ['a2a'], endpoint: 'https://agent.local', issuedAtIso: '2026-12-08T00:00:00Z' },
      'signing-secret'
    )
    expect(verifyAgentCard(card, 'signing-secret')).toBe(true)
    const headers = signWebBotAuthHeaders('POST', 'https://api.example/v1', 'https://si.local', 'k1', 'sec')
    expect(headers.Signature).toMatch(/^sig1=:/)
    const x402 = new CommerceMandateBroker(1.0)
    expect(x402.authorizeX402(0.5).authorized).toBe(true)
    expect(x402.authorizeX402(0.75).authorized).toBe(false)

    // Harness RPC + Tool failure contracts
    const rpcOut = await executeCodeRpc('return await callTool("sum", { a: 2, b: 3 });', {
      sum: async (args) => Number(args.a) + Number(args.b),
    })
    expect(rpcOut).toBe(5)
    expect(classifyToolFailure(new Error('Invalid arguments supplied'))).toBe('invalid_args')
    const failEnv = await executeWithFailureContract(async () => {
      throw new Error('Invalid arguments')
    })
    expect(failEnv.attempts).toBe(1)

    const router = new ModelRouter()
    router.register({ id: 'local', tier: 'tier1_local', model: 'qwen', credentials: [] })
    expect(router.select('tier1_local')?.endpoint.id).toBe('local')

    const perms = new ToolPermissionRegistry()
    perms.registerCore('fs.read', 'read_only')
    expect(perms.setAccess('fs.read', { writeAllowed: true })).toBe(false)
    expect(perms.registerExtension('fs.read', 'read_only').ok).toBe(false)

    const delayed = new DelayedSendBuffer()
    const scheduled = delayed.schedule('m1', 30_000, () => undefined)
    expect(delayed.recall(scheduled.id)).toBe(true)
  })
})
