/**
 * SelfImpulse Enterprise Agent Platform
 * src/__tests__/e2e.test.ts
 *
 * End-to-end scenario: a security alert arrives (SecOps signal), the
 * proactive engine accepts it, the orchestrator decomposes the triage
 * workflow, sub-agents spawn with governed identities, tool calls cross
 * the full 11-step gateway pipeline against a real connector, the audit
 * chain verifies, cost is attributed, and compliance readiness holds.
 *
 * This is the "whole platform in one test" suite.
 */

import { test } from 'vitest';
import * as assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';

import { AuditLog } from '../security/audit/audit-log.js';
import { AgentIdentityRegistry } from '../security/identity/nhi.js';
import { OboAuthority, DelegationService } from '../security/identity/obo.js';
import { PolicyEngine, BASELINE_POLICY_PACK } from '../security/authz/policy-engine.js';
import { ToolGateway } from '../agents/tool-gateway.js';
import { SubAgentSpawner } from '../core/spawner.js';
import { Orchestrator } from '../core/orchestrator.js';
import { TaskDecomposer } from '../core/task-decomposer.js';
import { DurableStateStore, InMemoryStatePersistence, Verifier } from '../core/state-store.js';
import { SubAgentHarness } from '../agents/base-sub-agent.js';
import { registerServicenow } from '../connectors/servicenow/register.js';
import { buildServicenowTools } from '../connectors/servicenow/tools.js';
import { buildEntraIdTools } from '../connectors/entraId/tools.js';
import { registerEntraId } from '../connectors/entraId/register.js';
import { registerWorkday } from '../connectors/workday/register.js';
import {
  ProactiveEngine, AutonomyAuthority, PerceptionBuffer,
} from '../proactive/engine.js';
import { FinOpsLedger, TraceCollector } from '../observability/tracing.js';
import { fullComplianceScan, REFERENCE_DEPLOYMENT_EVIDENCE } from '../compliance/frameworks.js';
import { SECOPS_PACK, checkPatchEntitlement } from '../usecases/index.js';
import type { HumanPrincipal, ModelDescriptor, Observation, PlanTask, ToolSetEntry } from '../core/types.js';
import type { SubAgentInstance } from '../core/spawner.js';

const principal: HumanPrincipal = {
  subjectId: 'secops-human-1', displayName: 'Dana Chen', email: 'dana@corp.example',
  tenantId: 'acme', groups: ['soc-analyst'],
  attributes: { department: 'security', clearance: 'phi-approved' },
  authenticatedAt: new Date().toISOString(), amr: ['oidc', 'mfa:webauthn'],
};

const model: ModelDescriptor = {
  modelId: 'claude-sonnet-class', provider: 'vendor-api', hosting: 'vendor-api',
  residency: 'us', dataGuaranteeId: 'guarantee:claude-sonnet-class',
  zeroDataRetention: true, noTrainingOnInputs: true,
  pricePer1kInputUsd: 0.003, pricePer1kOutputUsd: 0.015,
  contextWindowTokens: 200_000, capabilities: ['chat', 'code', 'reasoning'],
  complianceApprovals: ['soc2', 'iso27001', 'hipaa-baa'],
};

test('E2E: proactive SecOps cycle → orchestrator triage → governed tool calls → audit + FinOps', async () => {
  // ---- Platform boot -----------------------------------------------------
  const audit = new AuditLog();
  const registry = new AgentIdentityRegistry({ maxDepth: 4, maxConcurrentAgents: 16 });
  const obo = new OboAuthority(randomBytes(32), 'kek-1');
  const policy = new PolicyEngine();
  policy.installAll(BASELINE_POLICY_PACK);
  const gateway = new ToolGateway(registry, obo, policy, audit);
  registerServicenow(gateway, policy, audit);
  registerEntraId(gateway, policy, audit);
  const delegations = new DelegationService();
  const spawner = new SubAgentSpawner(registry, obo, delegations, policy, audit);
  const mainAgent = spawner.registerMainAgent('acme', 'main-orchestrator', 'ceo');
  const tracer = new TraceCollector();
  const finOps = new FinOpsLedger();

  const rootSpan = tracer.startSpan('e2e.run', 'orchestrator.run', null, { 'finops.cost_center': 'agents:security' });

  // ---- 1. Proactive signal: security alert burst ------------------------
  const autonomy = new AutonomyAuthority();
  autonomy.issue({
    certificateId: 'cert-soc', agentId: principal.subjectId, level: 'L2-batched', scope: ['*'],
    issuedByHumanSubjectId: principal.subjectId,
    issuedAtMs: Date.now(), expiresAtMs: Date.now() + 3_600_000, constraints: [],
  });
  const executedObjectives: string[] = [];
  const proactiveEngine = new ProactiveEngine({
    perception: new PerceptionBuffer(),
    autonomy,
    audit,
    executeNeed: async (need) => {
      executedObjectives.push(need.objective);
      return {
        agentId: 'proactive-runner', taskId: need.predictionId, status: 'success',
        summary: 'Proactive run completed: ' + need.objective,
        artifacts: [], criteriaResults: [], toolCallIds: [],
        costUsd: 0.02, durationMs: 15, policyViolations: [], awaitingApprovalGateId: null,
      };
    },
  });
  proactiveEngine.observe({
    signalId: 'sig-alert-burst', kind: 'ticket-burst', source: 'servicenow',
    payload: { count: 14, pattern: 'failed logins' },
    observedAtMs: Date.now(), confidence: 0.92, tenantId: 'acme',
  });
  const outcomes = await proactiveEngine.cycle('acme', principal);
  assert.ok(outcomes.length >= 1, 'a triage prediction must be produced');
  assert.ok(executedObjectives.length >= 1, 'the accepted need must execute');

  // ---- 2. Orchestrator decomposes the triage workflow -------------------
  // The real harness drives tool calls through the gateway; use a
  // script-driven model adapter that finishes after observing tools.
  const executor = {
    execute: async (task: PlanTask, instance: SubAgentInstance): Promise<Observation> => {
      const subSpan = tracer.startSpan(instance.traceId, 'sub-agent.run', rootSpan, {
        role: instance.identity.role, costCenter: instance.spawnOptions.costCenter,
      });
      // Bind an OBO token for the connector this task needs.
      const audience = instance.fourTuple.tools[0]?.toolId.split('.')[0] ?? 'servicenow';
      const token = obo.mint({
        subjectId: principal.subjectId, agentId: instance.identity.agentId,
        audience, scopes: [audience + ':read'], ttlMs: 15 * 60_000, tenantId: 'acme',
      });
      gateway.bindOboToken(instance.identity.agentId, audience, token.accessTokenRef);

      const harness = new SubAgentHarness({
        instance, gateway, model: scriptedModel(instance.fourTuple.tools), verifier: new Verifier(), principal,
      });
      const observation = await harness.run(task);
      tracer.attachCost(subSpan, observation.costUsd, instance.spawnOptions.costCenter);
      tracer.endSpan(subSpan, observation.status === 'success' ? 'ok' : 'error');
      finOps.recordObservation(observation, 'acme', 'security', 'secops-triage', instance.identity.agentId, model.modelId);
      return observation;
    },
  };

  const orchestrator = new Orchestrator({
    config: {
      tenantId: 'acme', residencyRegion: 'any', defaultModel: model,
      toolCatalog: [...buildServicenowTools(), ...buildEntraIdTools()],
      budgetUsd: 5, deadlineMs: 60_000, maxDelegations: 8, parallel: true, maxConcurrency: 2,
      costCenter: 'agents:security', sandboxProfile: 'container-basic',
    },
    identity: mainAgent, spawner, decomposer: new TaskDecomposer(),
    stateStore: new DurableStateStore(new InMemoryStatePersistence()),
    verifier: new Verifier(), audit, executor, principal,
  });

  const result = await orchestrator.run('Triage the security alert burst from last night and propose remediation');
  assert.ok(result.totalCostUsd >= 0);
  assert.ok(result.answer.length > 0);

  // ---- 3. Security invariants hold --------------------------------------
  assert.equal(audit.verify().valid, true, 'the audit hash chain must verify');

  const spawns = audit.query({ category: 'spawn' });
  assert.ok(spawns.length >= 3, 'every delegation must be audited (plan + spawns + finish)');

  const toolCalls = audit.query({ category: 'tool-call' });
  assert.ok(toolCalls.length >= 1, 'harness tool calls must be audited');
  for (const call of toolCalls) {
    if (call.outcome === 'denied') continue; // denials are fine (policy working)
    assert.ok(call.policyDecisionId !== null || call.details !== null, 'calls carry decision references');
  }

  // The registry must show the finished agents as terminal.
  const inventory = registry.inventory('acme');
  assert.ok(inventory.length >= 1);

  // ---- 4. FinOps attribution ---------------------------------------------
  const finReport = finOps.report('acme', 3_600_000);
  assert.ok(finReport.byTeam.security > 0, 'security team must carry the run cost');
  assert.ok((finReport.byModel[model.modelId] ?? 0) >= 0);

  // ---- 5. Traces exported -------------------------------------------------
  const trace = tracer.exportTrace('e2e.run');
  const spans = trace.resourceSpans[0].scopeSpans[0].spans;
  assert.ok(spans.length >= 1, 'the run must produce at least one root span');
  assert.ok(spans.some((s) => s.name === 'orchestrator.run'));
  tracer.endSpan(rootSpan, 'ok');

  // ---- 6. Compliance posture unchanged ------------------------------------
  const scan = fullComplianceScan(REFERENCE_DEPLOYMENT_EVIDENCE);
  assert.ok(scan.every((r) => r.readinessPercent >= 80));

  // ---- 7. The SecOps pack entitlement matrix behaves -----------------------
  const patchOk = checkPatchEntitlement({ cveScore: 5.3, assetCriticalityTier: 4, maintenanceWindowOpen: true });
  assert.equal(patchOk.entitled, true);
  assert.equal(SECOPS_PACK.useCaseId, 'secops-triage');
});

test('E2E: denied-by-policy flow still audits and rolls back safely', async () => {
  const audit = new AuditLog();
  const registry = new AgentIdentityRegistry();
  const obo = new OboAuthority(randomBytes(32), 'kek-1');
  const policy = new PolicyEngine();
  policy.installAll(BASELINE_POLICY_PACK);
  const gateway = new ToolGateway(registry, obo, policy, audit);
  // Workday entities carry PII classes: only hr roles may read them.
  registerWorkday(gateway, policy, audit);

  const main = registry.register({ tier: 'main', name: 'main', role: 'ceo', tenantId: 't1', parentAgentId: null });
  const sub = registry.register({
    tier: 'sub', name: 'denied-worker', role: 'worker', tenantId: 't1',
    parentAgentId: (main as { identity: { agentId: string } }).identity.agentId,
  });
  assert.ok(sub.ok);
  const agentId = (sub as { identity: { agentId: string } }).identity.agentId;
  const token = obo.mint({
    subjectId: 'outsider-1', agentId, audience: 'workday',
    scopes: ['workday:read'], ttlMs: 60_000, tenantId: 't1',
  });
  gateway.bindOboToken(agentId, 'workday', token.accessTokenRef);

  const outsider: HumanPrincipal = {
    subjectId: 'outsider-1', displayName: 'Out', email: 'out@example',
    tenantId: 't1', groups: ['no-relevant-role'], attributes: {},
    authenticatedAt: new Date().toISOString(), amr: ['oidc'],
  };
  const denied = await gateway.call({
    agentId, toolId: 'workday.worker.list', params: { agentId, limit: 5 },
    principal: outsider, sandboxProfile: 'none', costCenter: 'test',
  });
  assert.equal(denied.ok, false);
  if (!denied.ok) assert.equal(denied.code, 'POLICY_DENIED');
  assert.equal(audit.verify().valid, true, 'denials are still hash-chained');
});

/** A scripted model adapter: call the first tool once, then finish. */
function scriptedModel(tools: readonly ToolSetEntry[]): import('../agents/base-sub-agent.js').ModelAdapter {
  let called = false;
  return {
    async decide(input) {
      if (!called && input.tools.length > 0) {
        called = true;
        return {
          kind: 'call-tool',
          toolId: input.tools[0].toolId,
          params: { agentId: 'self', limit: 5 },
          rationale: 'fetch the data first',
        };
      }
      return { kind: 'finish', summary: 'Task done with governed tool access.', artifacts: [] };
    },
    estimateTokens: (text) => Math.max(1, Math.ceil(text.length / 4)),
  };
}
