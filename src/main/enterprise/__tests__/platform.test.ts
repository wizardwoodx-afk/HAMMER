/**
 * SelfImpulse Enterprise Agent Platform
 * src/__tests__/platform.test.ts
 */

import { test } from 'vitest';
import * as assert from 'node:assert/strict';

import {
  ReferenceSandboxRuntime, evaluateEgress, SANDBOX_LIMITS, COLD_START_TARGETS_MS, prewarmPlan,
} from '../sandbox/isolation.js';
import {
  fullComplianceScan, REFERENCE_DEPLOYMENT_EVIDENCE, ALL_FRAMEWORKS, aiDisclosureRequired, AI_DISCLOSURE_TEXTS,
} from '../compliance/frameworks.js';
import { TraceCollector, FinOpsLedger, clusterFailures } from '../observability/tracing.js';
import { ModelRouter, REFERENCE_MODEL_CATALOG, buildPortableExport, fourTupleModelGuaranteesOk } from '../model/router.js';
import {
  USE_CASE_PACKS, FINANCE_RECON_PACK, checkRefundEntitlement, checkPatchEntitlement,
  evaluateDeterministicRules, principalMayRunPack, seedFourTuple,
} from '../usecases/index.js';
import type { Observation, HumanPrincipal } from '../core/types.js';

const principal: HumanPrincipal = {
  subjectId: 's1', displayName: 'D', email: 'd@x.co', tenantId: 't1', groups: ['finance-analyst'],
  attributes: { department: 'finance' }, authenticatedAt: new Date().toISOString(), amr: ['oidc'],
};

test('sandbox: no-network profile refuses network code, interpreter runs safe subset', async () => {
  const runtime = new ReferenceSandboxRuntime();
  const handle = await runtime.start('container-basic', 'agent-1', 't1');
  const networkAttempt = await runtime.execute(handle, { code: 'fetch("https://evil.example")', expectedOutputKind: 'none', stepTimeoutMs: 1000, envRefs: {} });
  assert.equal(networkAttempt.ok, false);
  if (!networkAttempt.ok) assert.equal(networkAttempt.code, 'EGRESS_BLOCKED');
  const safe = await runtime.execute(handle, { code: '1 + 2 * 3', expectedOutputKind: 'json', stepTimeoutMs: 1000, envRefs: {} });
  assert.equal(safe.ok, true);
  const malicious = await runtime.execute(handle, { code: 'process.exit(1)', expectedOutputKind: 'none', stepTimeoutMs: 1000, envRefs: {} });
  assert.equal(malicious.ok, false);
});

test('sandbox: the reference interpreter cannot be escaped via the Function constructor', async () => {
  const runtime = new ReferenceSandboxRuntime();
  const handle = await runtime.start('container-basic', 'agent-1', 't1');
  for (const code of [
    "[].constructor.constructor('return globalThis')()",
    "[].constructor.constructor('return globalThis[\"pro\"+\"cess\"]')()",
    "this.constructor.constructor('return 1')()",
    'globalThis',
    'process'
  ]) {
    const attempt = await runtime.execute(handle, { code, expectedOutputKind: 'none', stepTimeoutMs: 1000, envRefs: {} });
    assert.equal(attempt.ok, false, `must refuse: ${code}`);
  }
  const json = await runtime.execute(handle, { code: '{"a": [1, 2, 3], "b": "x" + 2}', expectedOutputKind: 'json', stepTimeoutMs: 1000, envRefs: {} });
  assert.equal(json.ok, true);
  if (json.ok) assert.deepEqual(json.result, { a: [1, 2, 3], b: 'x2' });
});

test('sandbox: snapshot and restore preserve identity', async () => {
  const runtime = new ReferenceSandboxRuntime();
  const handle = await runtime.start('microvm', 'agent-1', 't1');
  const snapshot = await runtime.snapshot(handle, 3);
  assert.equal(snapshot.sandboxId, handle.sandboxId);
  const restored = await runtime.restore(snapshot);
  assert.equal(restored.profile, 'microvm');
  assert.equal(restored.state, 'running');
});

test('egress rules allowlist domains and block private ranges', () => {
  const rule = { allowDomains: ['gateway.internal.selfimpulse'], allowPorts: [443], denyPrivateRanges: true };
  assert.equal(evaluateEgress(rule, 'gateway.internal.selfimpulse', 443).allowed, true);
  assert.equal(evaluateEgress(rule, 'api.vendor.example', 443).allowed, false);
  assert.equal(evaluateEgress(rule, 'gateway.internal.selfimpulse', 8443).allowed, false);
  assert.equal(evaluateEgress(rule, '10.0.0.5', 443).allowed, false);
});

test('egress rules classify IPv6 literals like IPv4', () => {
  const rule = { allowDomains: ['gateway.internal.selfimpulse'], allowPorts: [443], denyPrivateRanges: true };
  const denied = [
    '::1', // loopback
    '[::1]',
    '::', // unspecified
    'fc00::1', // unique local
    'fd12:3456::1', // unique local
    'fe80::1', // link-local
    'fec0::1', // deprecated site-local
    'ff02::1', // multicast
    '2001:db8::1', // documentation
    '::ffff:10.0.0.1', // IPv4-mapped private
    '::ffff:127.0.0.1', // IPv4-mapped loopback
    '::ffff:169.254.169.254', // IPv4-mapped metadata
    '64:ff9b::192.168.1.1', // NAT64
    '2002:0a00:0001::', // 6to4 embedding 10.0.0.1
    'metadata.google.internal', // metadata service name
  ];
  for (const host of denied) {
    assert.equal(evaluateEgress(rule, host, 443).allowed, false, `must deny ${host}`);
  }
  // A public IPv6 address passes the private-range check and is then judged
  // by the allowlist, like any other public host.
  const publicRule = { allowDomains: ['2606:4700:4700::1111'], allowPorts: [443], denyPrivateRanges: true };
  assert.equal(evaluateEgress(publicRule, '2606:4700:4700::1111', 443).allowed, true);
  assert.equal(evaluateEgress(rule, '2606:4700:4700::1111', 443).allowed, false);
});

test('sandbox limits and cold-start targets are sane', () => {
  assert.equal(SANDBOX_LIMITS['container-basic'].network, 'none');
  assert.equal(SANDBOX_LIMITS.microvm.network, 'gateway-only');
  assert.ok(COLD_START_TARGETS_MS.microvm > 0);
  const plan = prewarmPlan(20, 'container-basic');
  assert.ok(plan.poolSize >= 2);
});

test('compliance scan reports readiness across all frameworks', () => {
  const reports = fullComplianceScan(REFERENCE_DEPLOYMENT_EVIDENCE);
  assert.equal(reports.length, ALL_FRAMEWORKS.length);
  for (const report of reports) {
    assert.ok(report.readinessPercent >= 80, `${report.frameworkId} readiness too low: ${report.readinessPercent}%`);
  }
  const degraded = fullComplianceScan({});
  for (const report of degraded) {
    assert.equal(report.readinessPercent, 0, 'no evidence must mean 0% readiness');
  }
  assert.equal(aiDisclosureRequired('web'), true);
  assert.ok(AI_DISCLOSURE_TEXTS.web.includes('AI agent'));
});

test('trace collector builds spans, costs and latency stats', () => {
  const collector = new TraceCollector();
  const root = collector.startSpan('trace-1', 'orchestrator.run', null, { 'finops.cost_center': 'test' });
  const child = collector.startSpan('trace-1', 'sub-agent.run', root, {});
  collector.attachCost(child, 0.05, 'test');
  collector.addEvent(child, 'tool.result', { tool: 'sap.invoice.list' });
  collector.endSpan(child, 'ok');
  collector.endSpan(root, 'ok');
  const trace = collector.exportTrace('trace-1');
  const spans = trace.resourceSpans[0].scopeSpans[0].spans;
  assert.equal(spans.length, 2);
  const subSpan = spans.find((s) => s.name === 'sub-agent.run');
  assert.ok(subSpan);
  assert.equal(subSpan?.costUsd, 0.05);
  assert.equal(collector.latencyStats().count, 2);
  assert.equal(collector.latencySpikes(-1).length, 2);
});

test('FinOps ledger allocates cost per team and alerts on budgets', () => {
  const ledger = new FinOpsLedger();
  for (let i = 0; i < 4; i++) {
    ledger.record({
      lineItemId: 'li' + i, tenantId: 't1', team: 'finance', costCenter: 'agents:finance',
      workflow: 'recon', agentId: 'a' + i, modelId: 'm', inputTokens: 100, outputTokens: 100,
      toolCostUsd: 0.01, modelCostUsd: 0.02, totalCostUsd: 0.03, recordedAtMs: Date.now(),
    });
  }
  const report = ledger.report('t1', 60_000);
  assert.equal(report.byTeam.finance, 0.12);
  const alerts = ledger.budgetAlerts('t1', { finance: 0.14 }, 60_000);
  assert.equal(alerts.length, 1);
  assert.ok(alerts[0].ratio >= 0.8);
});

test('failure clustering groups errors by code', () => {
  const observations: Observation[] = [
    mkObs('TOOL_CALL_FAILED', 'a1'), mkObs('TOOL_CALL_FAILED', 'a1'),
    mkObs('MODEL_TIMEOUT', 'a2'), mkObs('TOOL_CALL_FAILED', 'a3'),
  ];
  const clusters = clusterFailures(observations);
  const toolCluster = clusters.find((c) => c.code === 'TOOL_CALL_FAILED');
  assert.equal(toolCluster?.count, 3);
  assert.equal(toolCluster?.affectedAgents.length, 2);
});

function mkObs(code: string, agentId: string): Observation {
  return {
    agentId, taskId: 't', status: 'failed', summary: 'x', artifacts: [],
    error: { code: code as Observation['error'] extends { code: infer C } ? C : never, message: 'm', origin: 'o', retryable: false, compensated: false },
    criteriaResults: [], toolCallIds: [], costUsd: 0, durationMs: 0, policyViolations: [], awaitingApprovalGateId: null,
  };
}

test('model router enforces residency and guarantees', () => {
  const router = new ModelRouter();
  router.registerAll(REFERENCE_MODEL_CATALOG);
  const euRoute = router.route({ capabilities: ['chat'], residency: 'eu', complianceApprovals: [], requireZeroRetention: true, preference: 'cost' });
  assert.equal(euRoute.ok, true);
  if (euRoute.ok) assert.equal(euRoute.model.residency, 'eu');
  const usOk = router.route({ capabilities: ['chat'], residency: 'us', complianceApprovals: ['hipaa-baa'], requireZeroRetention: true, preference: 'quality' });
  assert.equal(usOk.ok, true);
  const impossible = router.route({ capabilities: ['embedding'], residency: 'apac', complianceApprovals: ['hipaa-baa'], requireZeroRetention: true, preference: 'cost' });
  assert.equal(impossible.ok, false);
});

test('portable export bundles workflows, audit, observations and costs', () => {
  const bundle = buildPortableExport({
    tenantId: 't1', workflows: [{ id: 'w1' }], auditRecords: [{ seq: 1 }],
    observations: [{ id: 'o1' }], costLedger: [{ id: 'c1' }],
  });
  assert.equal(bundle.format, 'selfimpulse-export-v1');
  assert.equal(bundle.tenantId, 't1');
  assert.equal(bundle.workflows.length, 1);
});

test('four-tuple model guarantees are enforced', () => {
  const strict = {
    instruction: { objective: 'o', successCriteria: [], constraints: [], failurePolicy: { mode: 'fail-fast' as const, maxRetries: 1, backoffBaseMs: 1, compensatingActions: [], escalateTo: 'x' } },
    context: { threadId: 't', tenantId: 't1', documents: [], forwardedObservations: [], environmentRefs: {}, residencyRegion: 'eu' as const, enforceMasking: true },
    tools: [],
    model: { ...REFERENCE_MODEL_CATALOG[2] },
  };
  assert.equal(fourTupleModelGuaranteesOk(strict).ok, true);
  const wrongResidency = { ...strict, context: { ...strict.context, residencyRegion: 'us' as const } };
  assert.equal(fourTupleModelGuaranteesOk(wrongResidency).ok, false);
});

test('refund and patch entitlement matrices', () => {
  const entitled = checkRefundEntitlement({ amountUsd: 120, refundCount90d: 1, accountAgeDays: 90 });
  assert.equal(entitled.entitled, true);
  const tooBig = checkRefundEntitlement({ amountUsd: 900, refundCount90d: 0, accountAgeDays: 400 });
  assert.equal(tooBig.entitled, false);
  assert.equal(tooBig.decidedBy, 'cs.refund.cap');
  const patch = checkPatchEntitlement({ cveScore: 5.3, assetCriticalityTier: 4, maintenanceWindowOpen: true });
  assert.equal(patch.entitled, true);
  const critical = checkPatchEntitlement({ cveScore: 9.8, assetCriticalityTier: 5, maintenanceWindowOpen: true });
  assert.equal(critical.entitled, false);
});

test('deterministic rules evaluate against facts', () => {
  const rules = FINANCE_RECON_PACK.deterministicRules;
  const pass = evaluateDeterministicRules(rules, { matchBreakAbs: 0.005, poNumberPresent: 1, vendorVerified: 1 });
  assert.equal(pass.pass, true);
  const fail = evaluateDeterministicRules(rules, { matchBreakAbs: 0.9, poNumberPresent: 1, vendorVerified: 1 });
  assert.equal(fail.pass, false);
  assert.equal(fail.failures[0].onFail, 'require-human');
});

test('pack entitlement gates principals by role', () => {
  assert.equal(principalMayRunPack(principal, FINANCE_RECON_PACK), true);
  const outsider: HumanPrincipal = { ...principal, groups: ['sales'] };
  assert.equal(principalMayRunPack(outsider, FINANCE_RECON_PACK), false);
});

test('four-tuple seeds derive per-step criteria', () => {
  const pack = USE_CASE_PACKS[0];
  const step = pack.steps[0];
  const tuple = seedFourTuple(pack, step, REFERENCE_MODEL_CATALOG[3], [], 't1');
  assert.equal(tuple.instruction.objective, step.description);
  assert.ok(tuple.instruction.successCriteria.length >= 2);
});
