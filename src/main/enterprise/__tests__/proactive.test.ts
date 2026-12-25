/**
 * SelfImpulse Enterprise Agent Platform
 * src/__tests__/proactive.test.ts
 */

import { test } from 'vitest';
import * as assert from 'node:assert/strict';

import {
  PerceptionBuffer, RuleBasedAnticipation, ProactiveRewardModel,
  AutonomyAuthority, ProactiveEngine, featuresFor, normalizeTemplate, INITIAL_WEIGHTS,
} from '../proactive/engine.js';
import { AuditLog } from '../security/audit/audit-log.js';
import type { AutonomyCertificate, HumanPrincipal, Observation, ProactiveSignal } from '../core/types.js';

const principal: HumanPrincipal = {
  subjectId: 'sub-1', displayName: 'P', email: 'p@x.co', tenantId: 't1', groups: ['finance-analyst'],
  attributes: {}, authenticatedAt: new Date().toISOString(), amr: ['oidc'],
};

function signal(kind: ProactiveSignal['kind'], payload: Record<string, unknown>, id: string): ProactiveSignal {
  return { signalId: id, kind, source: 'test', payload, observedAtMs: Date.now(), confidence: 0.9, tenantId: 't1' };
}

test('perception buffer dedupes identical payloads inside the window', () => {
  const buffer = new PerceptionBuffer({ dedupeWindowMs: 60_000 });
  assert.equal(buffer.ingest(signal('ledger-anomaly', { id: 'A' }, 's1')), true);
  assert.equal(buffer.ingest(signal('ledger-anomaly', { id: 'A' }, 's2')), false);
  assert.equal(buffer.ingest(signal('ledger-anomaly', { id: 'B' }, 's3')), true);
  assert.equal(buffer.snapshot(Date.now()).length, 2);
});

test('rule-based anticipation predicts the top needs with evidence', async () => {
  const anticipation = new RuleBasedAnticipation();
  const signals = [
    signal('ledger-anomaly', { entryId: 'J-1' }, 's1'),
    signal('ticket-burst', { count: 14 }, 's2'),
    signal('calendar-event', { at: '17:00' }, 's3'),
  ];
  const needs = await anticipation.predict(signals, INITIAL_WEIGHTS);
  assert.ok(needs.length >= 2);
  assert.ok(needs.every((n) => n.predictedScore >= 0.35));
  assert.ok(needs.every((n) => n.evidenceSignalIds.length >= 1));
  const top = needs[0];
  assert.ok(top.rationale.includes('signal'));
});

test('reward model accepts low-risk predicted needs and rejects risky interruptions', () => {
  const reward = new ProactiveRewardModel();
  const accept = reward.judge(
    { predictionId: 'p1', objective: 'Prepare the compliance report', rationale: 'r', evidenceSignalIds: [], predictedScore: 0.9, autonomyLevel: 'L2-batched', riskTier: 'medium', suggestedFourTuple: null as never },
    { predictedScore: 0.9, historicalAcceptRate: 0.8, riskPenalty: 0.1, interruptionCost: 0.05, humanPresent: true },
  );
  assert.equal(accept.accepted, true);
  const reject = reward.judge(
    { predictionId: 'p2', objective: 'Rotate all production secrets', rationale: 'r', evidenceSignalIds: [], predictedScore: 0.5, autonomyLevel: 'L1-supervised', riskTier: 'critical', suggestedFourTuple: null as never },
    { predictedScore: 0.5, historicalAcceptRate: 0.2, riskPenalty: 1.0, interruptionCost: 0.9, humanPresent: false },
  );
  assert.equal(reject.accepted, false);
});

test('autonomy authority downgrades actions beyond the certificate', () => {
  const authority = new AutonomyAuthority();
  const now = Date.now();
  authority.issue({
    certificateId: 'cert-1', agentId: 'sub-1', level: 'L2-batched', scope: ['finance'],
    issuedByHumanSubjectId: 'h1', issuedAtMs: now, expiresAtMs: now + 3600_000, constraints: [],
  });
  assert.equal(authority.effectiveLevel('sub-1', 'finance', now), 'L2-batched');
  assert.equal(authority.effectiveLevel('sub-1', 'security', now), 'L0-advisory');
  assert.equal(authority.enforce('sub-1', 'finance', 'L4-full-autonomy', now), 'L2-batched');
  assert.equal(authority.enforce('sub-1', 'finance', 'L1-supervised', now), 'L1-supervised');
});

test('proactive engine executes accepted needs through the standard pipeline and learns', async () => {
  const audit = new AuditLog();
  const autonomy = new AutonomyAuthority();
  const now = Date.now();
  autonomy.issue({
    certificateId: 'cert-2', agentId: 'sub-1', level: 'L3-supervised-autonomy', scope: ['*'],
    issuedByHumanSubjectId: 'h1', issuedAtMs: now, expiresAtMs: now + 3600_000, constraints: [],
  });
  const executions: string[] = [];
  const engine = new ProactiveEngine({
    autonomy, audit,
    executeNeed: async (need) => {
      executions.push(need.objective);
      const observation: Observation = {
        agentId: 'proactive-runner', taskId: need.predictionId, status: 'success',
        summary: 'done', artifacts: [], criteriaResults: [], toolCallIds: [],
        costUsd: 0.01, durationMs: 5, policyViolations: [], awaitingApprovalGateId: null,
      };
      return observation;
    },
  });
  engine.observe(signal('ledger-anomaly', { entryId: 'J-9' }, 's1'));
  const outcomes = await engine.cycle('t1', principal);
  assert.ok(outcomes.length >= 1, 'at least one prediction outcome expected');
  assert.ok(executions.length >= 1, 'accepted need must be executed');
  const weightSnapshot = engine.currentWeights();
  assert.equal(weightSnapshot.totalPredictions, outcomes.length);
  assert.ok(Object.keys(weightSnapshot.objectiveTemplates).length >= 1, 'outcome learning recorded');
  // Human override flips the recorded decision.
  const firstPrediction = outcomes[0].prediction.predictionId;
  engine.overrideHuman(firstPrediction, 'reject');
  assert.equal(engine.recentOutcomes().some((o) => o.judgement.humanOverride === 'reject'), true);
});

test('engine rate limits executions per tenant per hour', async () => {
  const audit = new AuditLog();
  const autonomy = new AutonomyAuthority();
  const now = Date.now();
  autonomy.issue({
    certificateId: 'cert-rate', agentId: 'sub-1', level: 'L3-supervised-autonomy', scope: ['*'],
    issuedByHumanSubjectId: 'h1', issuedAtMs: now, expiresAtMs: now + 3600_000, constraints: [],
  });
  const engine = new ProactiveEngine({
    autonomy, audit,
    config: { maxPerHour: 2, minIntervalMs: 0, minPredictionScore: 0.35, requireFreshSessionForL3: false },
    executeNeed: async () => ({
      agentId: 'a', taskId: 't', status: 'success', summary: '', artifacts: [], criteriaResults: [],
      toolCallIds: [], costUsd: 0, durationMs: 0, policyViolations: [], awaitingApprovalGateId: null,
    }),
  });
  engine.observe(signal('ledger-anomaly', { id: 1 }, 'a'));
  engine.observe(signal('ledger-anomaly', { id: 2 }, 'b'));
  engine.observe(signal('ledger-anomaly', { id: 3 }, 'c'));
  engine.observe(signal('ledger-anomaly', { id: 4 }, 'd'));
  const first = await engine.cycle('t1', principal);
  assert.equal(first.length, 2); // capped at maxPerHour
  const second = await engine.cycle('t1', principal);
  assert.equal(second.length, 0); // window exhausted
});

test('normalizeTemplate produces stable learning keys', () => {
  assert.equal(normalizeTemplate('Reconcile the ledger'), normalizeTemplate('reconcile ledger'));
  assert.notEqual(normalizeTemplate('Reconcile the ledger'), normalizeTemplate('Patch the servers'));
});
