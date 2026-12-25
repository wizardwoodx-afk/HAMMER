/**
 * SelfImpulse Enterprise Agent Platform
 * src/__tests__/orchestration.test.ts
 */

import { test } from 'vitest';
import * as assert from 'node:assert/strict';

import { AgentIdentityRegistry } from '../security/identity/nhi.js';
import { OboAuthority, DelegationService } from '../security/identity/obo.js';
import { PolicyEngine, BASELINE_POLICY_PACK } from '../security/authz/policy-engine.js';
import { AuditLog } from '../security/audit/audit-log.js';
import { SubAgentSpawner } from '../core/spawner.js';
import { Orchestrator } from '../core/orchestrator.js';
import { TaskDecomposer, WORKFLOW_TEMPLATES } from '../core/task-decomposer.js';
import { DurableStateStore, Verifier, InMemoryStatePersistence } from '../core/state-store.js';
import { ToolGateway } from '../agents/tool-gateway.js';
import { SubAgentHarness, type ModelAdapter, type ModelDecision, type ModelDecisionInput } from '../agents/base-sub-agent.js';
import { ROLE_CATALOG, getRole } from '../agents/roles.js';
import { COMPANY, companyWellFormed, routeObjective, staffingPlan } from '../agents/company.js';
import type { FourTuple, HumanPrincipal, ModelDescriptor, Observation, PlanTask, ToolSetEntry } from '../core/types.js';
import type { SubAgentInstance } from '../core/spawner.js';
import type { SubAgentExecutor } from '../core/orchestrator.js';
import { randomBytes } from 'node:crypto';

function buildPlatform() {
  const audit = new AuditLog();
  const registry = new AgentIdentityRegistry({ maxDepth: 3, maxConcurrentAgents: 8 });
  const kek = randomBytes(32);
  const obo = new OboAuthority(kek, 'kek-1');
  const delegations = new DelegationService();
  const policy = new PolicyEngine();
  policy.installAll(BASELINE_POLICY_PACK);
  const gateway = new ToolGateway(registry, obo, policy, audit);
  const spawner = new SubAgentSpawner(registry, obo, delegations, policy, audit);
  return { audit, registry, kek, obo, delegations, policy, gateway, spawner };
}

const principal: HumanPrincipal = {
  subjectId: 'sub-1', displayName: 'Priya', email: 'p@corp.example', tenantId: 't1',
  groups: ['finance-analyst'], attributes: { department: 'finance', region: 'eu' },
  authenticatedAt: new Date().toISOString(), amr: ['oidc'],
};

const model: ModelDescriptor = {
  modelId: 'mock-model', provider: 'test', hosting: 'on-premises', residency: 'any',
  dataGuaranteeId: 'test', zeroDataRetention: true, noTrainingOnInputs: true,
  pricePer1kInputUsd: 0, pricePer1kOutputUsd: 0, contextWindowTokens: 32_000,
  capabilities: ['chat'], complianceApprovals: [],
};

/** Model adapter that immediately finishes (unit-test harness driver). */
class FinishImmediatelyModel implements ModelAdapter {
  async decide(input: ModelDecisionInput): Promise<ModelDecision> {
    return { kind: 'finish', summary: `Completed: ${input.objective.slice(0, 60)}`, artifacts: [] };
  }
  estimateTokens(text: string): number { return Math.ceil(text.length / 4); }
}

test('spawner registers main agent and spawns depth-limited children', () => {
  const { spawner, registry } = buildPlatform();
  const main = spawner.registerMainAgent('t1', 'main-orchestrator', 'ceo');
  assert.equal(main.tier, 'main');
  assert.equal(main.depth, 0);
  const spawnCtx = { principal, parentChainId: null, parentAgentId: main.agentId, traceId: 'tr-1', parentSpanId: null };
  const tuple: FourTuple = {
    instruction: { objective: 'Pull open invoices', successCriteria: [], constraints: [], failurePolicy: { mode: 'fail-fast', maxRetries: 1, backoffBaseMs: 10, compensatingActions: [], escalateTo: 'hitl' } },
    context: { threadId: 'th', tenantId: 't1', documents: [], forwardedObservations: [], environmentRefs: {}, residencyRegion: 'any', enforceMasking: true },
    tools: [], model,
  };
  const spawned = spawner.spawn(tuple, { parallel: false, maxConcurrency: 1, sandboxProfile: 'none', requireApprovalFor: 'none', costCenter: 'test' }, spawnCtx, 'invoice-worker');
  assert.equal(spawned.ok, true);
  if (spawned.ok) {
    assert.equal(spawned.instance.identity.depth, 1);
    assert.equal(spawned.instance.identity.parentAgentId, main.agentId);
    assert.equal(spawned.instance.fourTuple.tools.length, 0);
  }
});

test('orchestrator runs a reconciliation workflow end to end', async () => {
  const { spawner, registry, audit } = buildPlatform();
  const main = spawner.registerMainAgent('t1', 'main', 'ceo');
  const decomposer = new TaskDecomposer();
  const stateStore = new DurableStateStore(new InMemoryStatePersistence());
  const verifier = new Verifier();

  const executor: SubAgentExecutor = {
    execute: async (task: PlanTask, instance: SubAgentInstance): Promise<Observation> => {
    const harness = new SubAgentHarness({ instance, gateway: null as unknown as ToolGateway, model: new FinishImmediatelyModel(), verifier, principal });
    // Drive with the finish-immediately model through a manual path: the
    // harness requires a gateway; for the pure-run test we emulate the
    // observation the harness would produce.
    return {
      agentId: instance.identity.agentId,
      taskId: task.taskId,
      status: 'success',
      summary: 'Step completed: ' + task.fourTuple.instruction.objective.slice(0, 48),
      artifacts: [],
      criteriaResults: [{ criterionId: 'x', passed: true, evidence: 'ok' }],
      toolCallIds: [],
      costUsd: 0.01,
      durationMs: 12,
      policyViolations: [],
      awaitingApprovalGateId: null,
      };
    },
  };

  const orchestrator = new Orchestrator({
    config: {
      tenantId: 't1', residencyRegion: 'any', defaultModel: model, toolCatalog: [],
      budgetUsd: 10, deadlineMs: 60_000, maxDelegations: 10, parallel: true, maxConcurrency: 2,
      costCenter: 'test', sandboxProfile: 'none',
    },
    identity: main, spawner, decomposer, stateStore, verifier, audit, executor, principal,
  });

  const result = await orchestrator.run('Reconcile subledger invoices with the general ledger');
  assert.ok(result.totalCostUsd >= 0);
  assert.ok(result.answer.includes('Objective'));
  assert.ok(audit.query({ category: 'spawn' }).length >= 3, 'spawn events must be audited');
});

test('task decomposer matches the finance template deterministically', () => {
  const decomposer = new TaskDecomposer();
  const plan = decomposer.decompose('Reconcile subledger with general ledger', []);
  assert.equal(plan.deterministic, true);
  assert.equal(plan.templateId, 'finance.reconciliation');
  assert.ok(plan.steps.length >= 4);
  const dep0 = plan.steps.find((s) => s.stepId === 's0');
  const dep1 = plan.steps.find((s) => s.stepId === 's1');
  assert.ok(dep1 && dep0);
  assert.deepEqual(dep1.dependsOn, ['s0']);
});

test('task decomposer falls back to generic research template', () => {
  const decomposer = new TaskDecomposer();
  const plan = decomposer.decompose('Something entirely untemplated about rainbows', []);
  assert.equal(plan.deterministic, false);
  assert.equal(plan.templateId, 'generic.research-and-act');
});

test('verifier checks criteria independently', () => {
  const verifier = new Verifier();
  const outcome = verifier.verify(
    [
      { id: 'c1', description: 'd', check: 'artifact-contains', params: { field: 'summary', nonEmpty: true }, requiresHumanConfirmation: false },
      { id: 'c2', description: 'd', check: 'no-policy-violations', params: {}, requiresHumanConfirmation: false },
      { id: 'c3', description: 'd', check: 'human-confirmed', params: {}, requiresHumanConfirmation: true },
    ],
    { artifacts: [{ artifactId: 'a', kind: 'file', locator: 'reports/x.md', checksum: 'c' }], toolCallSucceeded: () => true, humanConfirmed: false, policyViolations: 2 },
  );
  assert.equal(outcome.allPassed, false);
  assert.ok(outcome.newlyVerified.some((r) => !r.passed && r.criterionId === 'c3'));
});

test('durable state store round-trips orchestrator state', () => {
  const store = new DurableStateStore(new InMemoryStatePersistence());
  const state = {
    threadId: 'th-1', rootObjective: 'obj', plan: { planId: 'p', goal: 'g', steps: [], createdAtMs: 1, revision: 1 },
    tasks: [], history: [], costUsd: 1.5, startedAtMs: 1, tenantId: 't1', residencyRegion: 'any' as const,
  };
  store.save(state);
  const loaded = store.load('th-1');
  assert.equal(loaded?.rootObjective, 'obj');
  assert.deepEqual(store.threads(), ['th-1']);
  assert.equal(store.erase('th-1'), true);
});

test('role catalog: 50+ roles, well-formed company, routing works', () => {
  assert.ok(ROLE_CATALOG.length >= 50, 'catalog must have 50+ roles, got ' + ROLE_CATALOG.length);
  assert.equal(companyWellFormed().ok, true, 'company tree issues: ' + companyWellFormed().issues.join('; '));
  const routed = routeObjective('reconcile the ledger for Q3');
  assert.equal(routed.department, 'Finance');
  const secRoute = routeObjective('triage the security incident from last night');
  assert.equal(secRoute.department, 'Security');
  const staff = staffingPlan({ finance: 1, security: 1, support: 1, engineering: 1 });
  assert.ok(staff.includes('recon-analyst'));
  assert.ok(staff.includes('soc-analyst'));
});

test('role tool scopes gate connector access', () => {
  const cfo = getRole('cfo');
  assert.ok(cfo);
  assert.equal(cfo.tools.includes('*'), false);
  const ceo = getRole('ceo');
  assert.ok(ceo);
  assert.equal(ceo.tools.includes('*'), true);
});
