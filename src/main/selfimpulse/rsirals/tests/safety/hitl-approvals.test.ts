/** HITL: approval lifecycle, risk scoring, expiry, quorum, diff presentation. */
import { describe, expect, it } from 'vitest';
import { ApprovalManager, MemoryApprovalStore } from '../../src/safety/hitl/approvals.js';
import { RiskScorer, scoreToLevel } from '../../src/safety/hitl/risk.js';
import { parseDiff, diffSummaryLine } from '../../src/safety/hitl/diff-presentation.js';
import { FixedSafetyClock } from '../../src/safety/ports.js';
import { ApprovalStateError } from '../../src/safety/errors.js';

function makeManager(opts: Partial<ConstructorParameters<typeof ApprovalManager>[4]> = {}) {
  const store = new MemoryApprovalStore();
  const clock = new FixedSafetyClock(1_000_000);
  const notifications: string[] = [];
  const notifier = {
    async notify(input: { approvalId: string }): Promise<void> {
      notifications.push(input.approvalId);
    },
    async notifyResolved(): Promise<void> {
      /* noop */
    },
  };
  const auditLog: Array<{ kind: string; approvalId: string }> = [];
  const mgr = new ApprovalManager(store, clock, notifier, { defaultTimeoutMs: 60_000, ...opts } as never, async (e) => {
    auditLog.push({ kind: e.kind, approvalId: e.approvalId });
  });
  return { mgr, store, clock, notifications, auditLog };
}

const lowRisk = { kind: 'tool-call', name: 'fs.read', params: {}, paths: ['workspace/notes.md'] };
const highRisk = { kind: 'command', name: 'shell.run', params: { command: 'rm -rf ./build' }, paths: ['src/core/'] };

describe('risk scoring', () => {
  it('low-risk reads are auto-approvable, destructive commands are not', () => {
    const s = new RiskScorer();
    const low = s.score(lowRisk);
    const high = s.score(highRisk);
    expect(low.score).toBeLessThan(high.score);
    expect(low.autoApprovable).toBe(true);
    expect(high.autoApprovable).toBe(false);
    expect(high.signals.some((x) => x.name === 'destructive-pattern')).toBe(true);
    expect(high.signals.some((x) => x.name === 'sensitive-path')).toBe(true);
  });

  it('maps scores to levels in order', () => {
    expect(scoreToLevel(0.1)).toBe('low');
    expect(scoreToLevel(0.4)).toBe('medium');
    expect(scoreToLevel(0.7)).toBe('high');
    expect(scoreToLevel(0.95)).toBe('critical');
  });

  it('novel actions and prior denials raise risk', () => {
    const s = new RiskScorer();
    const known = s.score({ ...lowRisk, knownActions: new Set(['fs.read']) });
    const novel = s.score({ ...lowRisk, knownActions: new Set(['other']) });
    expect(novel.score).toBeGreaterThan(known.score);
    const denied = s.score({ ...lowRisk, priorDenials: 3 });
    expect(denied.score).toBeGreaterThan(known.score);
  });
});

describe('approval lifecycle', () => {
  it('auto-approves low-risk actions without notification', async () => {
    const { mgr, notifications } = makeManager();
    const r = await mgr.request({ traceId: 't1', kind: 'tool-call', refId: 'r1', summary: 'read a file', riskInputs: lowRisk, reason: 'routine' });
    expect(r.route).toBe('auto');
    expect(r.approval!.status).toBe('approved');
    expect(r.approval!.decidedBy).toBe('system:auto-approve');
    expect(notifications).toHaveLength(0);
  });

  it('routes high-risk actions to humans and notifies', async () => {
    const { mgr, notifications, auditLog } = makeManager();
    const r = await mgr.request({ traceId: 't2', kind: 'tool-call', refId: 'r2', summary: 'delete build', riskInputs: highRisk, reason: 'policy' });
    expect(r.route).toBe('single');
    expect(r.approval!.status).toBe('pending');
    expect(notifications).toHaveLength(1);
    expect(auditLog.some((e) => e.kind === 'approval-request')).toBe(true);
    const decision = await mgr.decide(r.approval!.id, 'alice', true, 'safe path');
    expect(decision.status).toBe('approved');
    expect(decision.decidedBy).toBe('alice');
    expect(auditLog.some((e) => e.kind === 'approval-decision')).toBe(true);
  });

  it('rejection blocks regardless of other votes', async () => {
    const { mgr } = makeManager({ quorum: 2 });
    const r = await mgr.request({ traceId: 't', kind: 'patch-apply', refId: 'p', summary: 'patch', riskInputs: highRisk, reason: 'x' });
    const partial = await mgr.decide(r.approval!.id, 'alice', true);
    expect(partial.status).toBe('pending');
    const rejected = await mgr.decide(r.approval!.id, 'bob', false);
    expect(rejected.status).toBe('rejected');
  });

  it('quorum: approvals below quorum stay pending, at quorum resolve', async () => {
    const { mgr } = makeManager({ quorum: 2 });
    const r = await mgr.request({ traceId: 't', kind: 'patch-apply', refId: 'p', summary: 'patch', riskInputs: highRisk, reason: 'x' });
    await mgr.decide(r.approval!.id, 'alice', true);
    const final = await mgr.decide(r.approval!.id, 'bob', true);
    expect(final.status).toBe('approved');
  });

  it('double decisions by the same approver are rejected', async () => {
    const { mgr } = makeManager({ quorum: 3 });
    const r = await mgr.request({ traceId: 't', kind: 'patch-apply', refId: 'p', summary: 'x', riskInputs: highRisk, reason: 'x' });
    await mgr.decide(r.approval!.id, 'alice', true);
    await expect(mgr.decide(r.approval!.id, 'alice', true)).rejects.toThrow(ApprovalStateError);
  });

  it('deciding an already-resolved approval is a state error', async () => {
    const { mgr } = makeManager();
    const r = await mgr.request({ traceId: 't', kind: 'tool-call', refId: 'r', summary: 's', riskInputs: highRisk, reason: 'x' });
    await mgr.decide(r.approval!.id, 'alice', true);
    await expect(mgr.decide(r.approval!.id, 'bob', true)).rejects.toThrow(/already approved/);
  });

  it('serializes concurrent decisions so a later one cannot overwrite a terminal verdict', async () => {
    // A store with real await points between read and write: without the
    // per-approval lock both decides read `pending` before either writes, and
    // the second update silently overwrites the first verdict.
    const store = new MemoryApprovalStore();
    const slow: ConstructorParameters<typeof ApprovalManager>[0] = {
      create: (a) => store.create(a),
      get: async (id) => {
        await new Promise((r) => setTimeout(r, 5));
        return store.get(id);
      },
      listPending: () => store.listPending(),
      update: async (a) => {
        await new Promise((r) => setTimeout(r, 5));
        return store.update(a);
      },
    };
    const clock = new FixedSafetyClock(1_000_000);
    const notifier = { notify: async () => undefined, notifyResolved: async () => undefined };
    const mgr = new ApprovalManager(slow, clock, notifier, { defaultTimeoutMs: 60_000 });
    const r = await mgr.request({ traceId: 't', kind: 'tool-call', refId: 'r', summary: 's', riskInputs: highRisk, reason: 'x' });

    const results = await Promise.allSettled([
      mgr.decide(r.approval!.id, 'alice', true),
      mgr.decide(r.approval!.id, 'bob', false),
    ]);
    const fulfilled = results.filter((x): x is PromiseFulfilledResult<Awaited<ReturnType<typeof mgr.decide>>> => x.status === 'fulfilled');
    const rejected = results.filter((x): x is PromiseRejectedResult => x.status === 'rejected');
    // Exactly one verdict lands; the other sees the resolved record and refuses.
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0]!.reason).toBeInstanceOf(ApprovalStateError);
    const final = await store.get(r.approval!.id);
    expect(final!.status).toBe(fulfilled[0]!.value.status);
  });

  it('approvals expire at the deadline and expiry blocks decisions', async () => {
    const { mgr, clock } = makeManager({ defaultTimeoutMs: 1_000 });
    const r = await mgr.request({ traceId: 't', kind: 'tool-call', refId: 'r', summary: 's', riskInputs: highRisk, reason: 'x' });
    clock.advance(2_000);
    await expect(mgr.decide(r.approval!.id, 'alice', true)).rejects.toThrow(/expired/);
    const check = await mgr.checkUsable(r.approval!.id);
    expect(check.usable).toBe(false);
    expect(check.approval!.status).toBe('expired');
  });

  it('expireOverdue sweeps only overdue pending approvals', async () => {
    const { mgr, clock } = makeManager({ defaultTimeoutMs: 1_000 });
    const a = await mgr.request({ traceId: 't', kind: 'tool-call', refId: '1', summary: 's', riskInputs: highRisk, reason: 'x' });
    const b = await mgr.request({ traceId: 't', kind: 'tool-call', refId: '2', summary: 's', riskInputs: highRisk, reason: 'x' });
    clock.advance(500);
    const c = await mgr.request({ traceId: 't', kind: 'tool-call', refId: '3', summary: 's', riskInputs: highRisk, reason: 'x' });
    clock.advance(600);
    const expired = await mgr.expireOverdue();
    expect(expired.sort()).toEqual([a.approval!.id, b.approval!.id].sort());
    expect(expired).not.toContain(c.approval!.id);
    expect(await mgr.checkUsable(c.approval!.id)).toMatchObject({ usable: false }); // still pending, not approved
  });

  it('checkUsable re-checks expiry between decision and use', async () => {
    const { mgr, clock } = makeManager({ defaultTimeoutMs: 1_000 });
    const r = await mgr.request({ traceId: 't', kind: 'tool-call', refId: 'r', summary: 's', riskInputs: highRisk, reason: 'x' });
    await mgr.decide(r.approval!.id, 'alice', true);
    clock.advance(2_000);
    const check = await mgr.checkUsable(r.approval!.id);
    expect(check.usable).toBe(false);
    expect(check.reason).toMatch(/lapsed/);
  });

  it('per-kind quorum overrides apply', async () => {
    const { mgr } = makeManager({ quorum: 1, quorumByKind: { 'variant-promote': 3 } });
    const r = await mgr.request({ traceId: 't', kind: 'variant-promote', refId: 'v', summary: 's', riskInputs: highRisk, reason: 'x' });
    expect(r.route).toBe('quorum');
    await mgr.decide(r.approval!.id, 'a', true);
    const stillPending = await mgr.decide(r.approval!.id, 'b', true);
    expect(stillPending.status).toBe('pending');
    const done = await mgr.decide(r.approval!.id, 'c', true);
    expect(done.status).toBe('approved');
  });
});

describe('diff presentation', () => {
  const diff = `--- a/src/core/config.ts
+++ b/src/core/config.ts
@@ -1,4 +1,6 @@
 const x = 1;
-const y = 2;
+const y = 3;
+const password = "hunter2";
+execSync("rm -rf /tmp/x");
 context line
@@ -10,3 +12,4 @@
-old removed line
+new added line`;

  it('parses files, hunks and counts', () => {
    const p = parseDiff(diff);
    expect(p.files).toHaveLength(1);
    expect(p.files[0]!.path).toBe('src/core/config.ts');
    expect(p.files[0]!.hunks).toHaveLength(2);
    expect(p.totalAdded).toBe(4);
    expect(p.totalRemoved).toBe(2);
  });

  it('flags risky lines', () => {
    const p = parseDiff(diff);
    expect(p.flagged).toBeGreaterThanOrEqual(2);
    const flags = p.files[0]!.hunks.flat().filter((l) => l.flags.length > 0).flatMap((l) => l.flags);
    expect(flags).toContain('possible-secret');
    expect(flags).toContain('process-spawn');
  });

  it('renders text and markdown views', () => {
    const p = parseDiff(diff);
    expect(p.text).toContain('=== src/core/config.ts');
    expect(p.text).toMatch(/\[\w[\w-]*\]/); // flag tags rendered
    expect(p.markdown).toContain('```diff');
    expect(p.markdown).toContain('⚠️');
  });

  it('truncates giant diffs', () => {
    const big = Array.from({ length: 5000 }, (_, i) => `+line ${i}`).join('\n');
    const p = parseDiff(`--- a/f\n+++ b/f\n@@ -1,1 +1,1 @@\n${big}`);
    expect(p.files[0]!.truncated).toBe(true);
    expect(p.totalAdded).toBeLessThan(5000);
  });

  it('summary line is compact', () => {
    expect(diffSummaryLine(parseDiff(diff))).toMatch(/1 file\(s\) \+4\/-2, \d+ flagged: src\/core\/config\.ts/);
  });
});
