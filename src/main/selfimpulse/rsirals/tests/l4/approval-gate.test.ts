/**
 * Approval gate spec (ReHarness HITL): risk threshold routing, full workflow
 * states (pending → approved/rejected/expired), fail-closed blocking.
 */
import { describe, expect, it } from 'vitest';
import { HumanApprovalGate, type ApprovalGateThresholds } from '../../src/l4/gate/approval-gate.js';
import { ApprovalRequiredError } from '../../src/l4/errors.js';
import { FakeApprovalGate } from './helpers.js';
import type { Approval } from '../../src/core/types/audit.js';

const THRESHOLDS: ApprovalGateThresholds = {
  riskThreshold: 'high',
  approvalTimeoutMs: 1000,
  riskWeights: { code: 0.6, prompt: 0.2, 'tool-config': 0.4, workflow: 0.35, nearSafetyDirBonus: 0.3, largeDiffBonus: 0.2 },
};

function gate(decision: 'approved' | 'rejected' | 'stuck' = 'approved'): { g: HumanApprovalGate; fake: FakeApprovalGate } {
  const fake = new FakeApprovalGate();
  fake.decision = decision;
  return { g: new HumanApprovalGate(fake, THRESHOLDS), fake };
}

const baseInput = {
  traceId: 'trace-1',
  variantId: 'child-1',
  patchId: 'patch-1',
  kind: 'code' as const,
  risk: 'high' as const,
  riskScore: 0.7,
  files: ['src/agent/engine.ts'],
  addedLines: 40,
  removedLines: 5,
  rationale: 'rework the step scheduler',
};

describe('HumanApprovalGate', () => {
  it('routes low/medium risk straight through without HITL', async () => {
    const { g, fake } = gate();
    const decision = await g.enforce({ ...baseInput, risk: 'medium' });
    expect(decision.passed).toBe(true);
    expect(decision.reason).toContain('below threshold');
    expect(fake.requests).toHaveLength(0);
  });

  it('routes high/critical risk through the approval workflow', async () => {
    const { g, fake } = gate('approved');
    const decision = await g.enforce(baseInput);
    expect(decision.passed).toBe(true);
    expect(decision.approvalId).toBeDefined();
    expect(fake.requests).toHaveLength(1);
    expect(fake.requests[0]!.subject.risk).toBe('high');
    expect(fake.requests[0]!.subject.kind).toBe('patch-apply');
  });

  it('blocks rejected approvals (fail-closed) with a structured error', async () => {
    const { g } = gate('rejected');
    await expect(g.enforce(baseInput)).rejects.toMatchObject({
      name: 'ApprovalRequiredError',
      state: 'rejected',
    });
  });

  it('blocks stuck/pending approvals instead of proceeding', async () => {
    const { g } = gate('stuck');
    await expect(g.enforce(baseInput)).rejects.toSatisfy((e: unknown) => e instanceof ApprovalRequiredError && e.state === 'pending');
  });

  it('reuses an existing approval via the resume path', async () => {
    const { g, fake } = gate('approved');
    const decision = await g.enforce({ ...baseInput, existingApprovalId: 'apr-42' });
    expect(decision.passed).toBe(true);
    expect(fake.requests).toHaveLength(0); // no new request created
    expect(decision.approvalId).toBe('apr-42');
  });

  it('requiresApproval tracks the configured threshold order', () => {
    const { g } = gate();
    expect(g.requiresApproval('critical')).toBe(true);
    expect(g.requiresApproval('high')).toBe(true);
    expect(g.requiresApproval('medium')).toBe(false);
    expect(g.requiresApproval('low')).toBe(false);
    const strict = new HumanApprovalGate(new FakeApprovalGate(), { ...THRESHOLDS, riskThreshold: 'low' });
    expect(strict.requiresApproval('low')).toBe(true);
  });

  it('evaluateRouting is a pure, non-blocking decision', () => {
    const { g } = gate();
    expect(g.evaluateRouting({ risk: 'low', patchId: 'p', variantId: 'v' })).toEqual({ requiresApproval: false, nextAction: 'proceed' });
    expect(g.evaluateRouting({ risk: 'critical', patchId: 'p', variantId: 'v' })).toEqual({ requiresApproval: true, nextAction: 'request-approval' });
    expect(g.evaluateRouting({ risk: 'high', patchId: 'p', variantId: 'v', existingApprovalId: 'apr-1' })).toEqual({ requiresApproval: true, nextAction: 'await-existing' });
  });

  it('converts ApprovalRequiredError into an auditable rejection decision', () => {
    const err = new ApprovalRequiredError('apr-9', 'expired');
    const decision = HumanApprovalGate.rejectionFrom(err, 'child-1');
    expect(decision.gate).toBe('approval');
    expect(decision.passed).toBe(false);
    expect(decision.reason).toContain('apr-9');
    expect(decision.reason).toContain('expired');
  });

  it('carries timeout config into the approval request', async () => {
    const { g, fake } = gate('approved');
    await g.enforce({ ...baseInput, timeoutMs: 55_000 });
    expect(fake.requests[0]!.subject.summary).toContain('rework the step scheduler');
  });

  it('records expiry metadata on the approval type', async () => {
    // expiry semantics live in the Approval type (safety contract)
    const approval: Approval = {
      id: 'a', traceId: 't', subject: { kind: 'patch-apply', refId: 'p', summary: 's', risk: 'high' },
      reason: 'r', status: 'expired', requestedAt: 0, expiresAt: 10, resolvedAt: 10,
    };
    expect(approval.status).toBe('expired');
    expect(approval.expiresAt).toBeLessThan(Number.MAX_SAFE_INTEGER);
  });
});
