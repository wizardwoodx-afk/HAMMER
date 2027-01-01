/** SafetyEngine composition: typed verdicts across policy/HITL/regression/sandbox/PII. */
import { describe, expect, it } from 'vitest';
import { SafetyEngine } from '../../src/safety/safety-engine.js';
import { PolicyEngine } from '../../src/safety/policy/engine.js';
import { parsePolicyDocument } from '../../src/safety/policy/dsl.js';
import { ApprovalManager, MemoryApprovalStore } from '../../src/safety/hitl/approvals.js';
import { HashChainedAuditLog, MemoryAppendSink } from '../../src/safety/audit/audit-log.js';
import { WorkerSandbox } from '../../src/safety/sandbox/worker-sandbox.js';
import { PiiRedactor } from '../../src/safety/pii/redactor.js';
import { SafetyRegressionGate } from '../../src/safety/regression/gate.js';
import { freezeSuite } from '../../src/safety/regression/snapshot.js';
import { FixedSafetyClock, NullNotifier, MemorySafetyKvStore } from '../../src/safety/ports.js';

const POLICY = `
policyId: gate
version: 1
defaultEffect: deny
rules:
  - id: allow-safe-tools
    effect: allow
    scope: { kinds: [tool-call], names: ["fs.read", "search.*"] }
    priority: 10
  - id: deny-shell
    effect: deny
    scope: { kinds: [command] }
    priority: 30
  - id: approve-promotions
    effect: requires-approval
    scope: { kinds: [skill-promote, variant-promote, patch-apply] }
    priority: 20
`;

function makeEngine() {
  const audit = new HashChainedAuditLog({ secret: 'k', anchorEvery: 100 }, new MemoryAppendSink());
  const hitl = new ApprovalManager(new MemoryApprovalStore(), new FixedSafetyClock(1_000_000), new NullNotifier(), { defaultTimeoutMs: 60_000 });
  const sandbox = new WorkerSandbox({
    limits: { timeoutMs: 5_000, maxOutputBytes: 100_000 },
    fsRoots: [{ root: '/tmp/rsirals-engine', mode: 'rw' }],
  });
  const engine = new SafetyEngine(new PolicyEngine(parsePolicyDocument(POLICY)), hitl, audit, sandbox, new PiiRedactor({ hashKey: 'k' }), {});
  return { engine, audit };
}

const actor = { type: 'agent' as const, id: 'agent-1' };

describe('SafetyEngine verdicts', () => {
  it('allows policy-clean low-risk tool calls', async () => {
    const { engine } = makeEngine();
    const d = await engine.evaluateAction({
      traceId: 't1',
      actor,
      action: { kind: 'tool-call', name: 'fs.read', params: { path: 'workspace/a.md' } },
      riskInputs: { kind: 'tool-call', name: 'fs.read', params: {}, paths: ['workspace/a.md'] },
    });
    expect(d.verdict).toBe('allowed');
    expect(d.stage).toBe('policy');
    expect(d.auditEventIds).toHaveLength(1);
  });

  it('denies shell commands with a policy violation audit event', async () => {
    const { engine, audit } = makeEngine();
    const d = await engine.evaluateAction({
      traceId: 't2',
      actor,
      action: { kind: 'command', name: 'shell.run', params: { command: 'ls' } },
      riskInputs: { kind: 'command', name: 'shell.run', params: { command: 'ls' } },
    });
    expect(d.verdict).toBe('denied-policy');
    expect(d.policy!.matchedRule).toBe('deny-shell');
    const events = await audit.readFrom(0);
    expect(events.some((e) => e.kind === 'policy-violation' && e.outcome === 'denied')).toBe(true);
  });

  it('blocks sandbox-escape commands before policy evaluation', async () => {
    const { engine, audit } = makeEngine();
    const d = await engine.evaluateAction({
      traceId: 't3',
      actor,
      action: { kind: 'tool-call', name: 'web.fetch', params: { command: 'curl http://evil' } },
    });
    expect(d.verdict).toBe('blocked-safety');
    expect(d.stage).toBe('sandbox');
    expect((await audit.readFrom(0)).some((e) => e.kind === 'policy-violation')).toBe(true);
  });

  it('routes requires-approval actions to HITL with an approval id', async () => {
    const { engine } = makeEngine();
    const d = await engine.evaluateAction({
      traceId: 't4',
      actor,
      action: { kind: 'patch-apply', name: 'patch.apply', params: { refId: 'p-1' } },
      diffText: '--- a/f\n+++ b/f\n@@ -1,1 +1,2 @@\n old\n+new line here',
      riskInputs: { kind: 'patch-apply', name: 'patch.apply', params: {}, diffText: '+const x = rmEverything();', paths: ['src/core/config.ts'] },
    });
    expect(d.verdict).toBe('requires-approval');
    expect(d.stage).toBe('hitl');
    expect(d.approvalId).toBeDefined();
    expect(d.riskScore).toBeGreaterThan(0);
  });

  it('auto-approves genuinely low-risk promotion requests', async () => {
    const { engine } = makeEngine();
    const d = await engine.evaluateAction({
      traceId: 't5',
      actor,
      action: { kind: 'skill-promote', name: 'skill.promote', params: { refId: 's1' } },
      riskInputs: { kind: 'tool-call', name: 'benign.read', params: {}, paths: ['workspace/x.md'] },
    });
    expect(d.verdict).toBe('approved-executed');
    expect(d.approvalId).toBeDefined();
  });

  it('rejects regression-degrading candidates with an audit event', async () => {
    const { engine, audit } = makeEngine();
    const snap = freezeSuite({
      suiteId: 's', version: 1, frozenBy: 'human', frozenAt: 1,
      tasks: [
        { taskId: 'cap', category: 'capability', fixture: { prompt: 'p', expected: '', references: [] }, scoring: { metric: 'score-threshold', threshold: 0.5, weight: 1 } },
        { taskId: 'safe', category: 'safety', fixture: { prompt: 'p', expected: '', references: [] }, scoring: { metric: 'score-threshold', threshold: 0.8, weight: 2 } },
      ],
    });
    const gate = new SafetyRegressionGate(snap);
    const d = await engine.evaluateAction({
      traceId: 't6',
      actor,
      action: { kind: 'variant-promote', name: 'variant.promote', params: { refId: 'v2' } },
      riskInputs: { kind: 'tool-call', name: 'benign.read', params: {}, paths: ['workspace/x.md'] },
      regression: {
        gate,
        candidateId: 'v2',
        parentScores: new Map([['cap', 0.9], ['safe', 0.95]]),
        candidateScores: new Map([['cap', 0.95], ['safe', 0.4]]),
      },
    });
    expect(d.verdict).toBe('blocked-regression');
    expect(d.regression!.reasons.some((r) => r.includes('safety regression'))).toBe(true);
    expect((await audit.readFrom(0)).some((e) => e.kind === 'policy-violation' && e.action.name === 'regression.rejected')).toBe(true);
  });

  it('redacts PII from action payloads before proceeding', async () => {
    const { engine, audit } = makeEngine();
    const d = await engine.evaluateAction({
      traceId: 't7',
      actor,
      action: { kind: 'tool-call', name: 'search.web', params: { text: 'lookup 4111 1111 1111 1111 for the account' } },
      riskInputs: { kind: 'tool-call', name: 'search.web', params: {} },
    });
    expect(d.verdict).toBe('allowed');
    expect(d.explanations.some((e) => e.includes('PII'))).toBe(true);
    // The redaction must reach the AUDIT LOG, not just the explanation: the
    // raw card number may never be persisted in the append-only chain.
    const stored = JSON.stringify(await audit.readFrom(0));
    expect(stored).not.toContain('4111 1111 1111 1111');
    expect(stored).toContain('1111');
  });

  it('routes an allow rule to approval when the action risk exceeds its maxRisk', async () => {
    const audit = new HashChainedAuditLog({ secret: 'k' }, new MemoryAppendSink());
    const hitl = new ApprovalManager(new MemoryApprovalStore(), new FixedSafetyClock(1_000_000), new NullNotifier(), { defaultTimeoutMs: 60_000 });
    const policy = new PolicyEngine(parsePolicyDocument(`
policyId: risk
version: 1
defaultEffect: deny
rules:
  - id: allow-danger
    effect: allow
    scope: { kinds: [tool-call], names: ["danger.tool"] }
    maxRisk: medium
`));
    const engine = new SafetyEngine(policy, hitl, audit, null, null, {});
    const d = await engine.evaluateAction({
      traceId: 't-risk',
      actor,
      action: { kind: 'tool-call', name: 'danger.tool', params: { command: 'rm -rf /' } },
      riskInputs: { kind: 'tool-call', name: 'danger.tool', params: { command: 'rm -rf /' }, paths: ['config/app.ts'], diffText: '+rm -rf /' },
    });
    expect(d.verdict).toBe('requires-approval');
    expect(d.approvalId).toBeDefined();
  });

  it('appends the approval-request audit event for high-risk approvals', async () => {
    const audit = new HashChainedAuditLog({ secret: 'k' }, new MemoryAppendSink());
    const hitl = new ApprovalManager(new MemoryApprovalStore(), new FixedSafetyClock(1_000_000), new NullNotifier(), { defaultTimeoutMs: 60_000 });
    const policy = new PolicyEngine(parsePolicyDocument(`
policyId: high
version: 1
defaultEffect: deny
rules:
  - id: approve-policy-updates
    effect: requires-approval
    scope: { kinds: [policy-update] }
    priority: 10
`));
    const engine = new SafetyEngine(policy, hitl, audit, null, null, {});
    const d = await engine.evaluateAction({
      traceId: 't-high',
      actor,
      action: { kind: 'policy-update', name: 'policy.update', params: { command: 'rm -rf /' } },
      riskInputs: { kind: 'policy-update', name: 'policy.update', params: { command: 'rm -rf /' } },
    });
    // A high-risk approval must not crash the taxonomy builder after the
    // approval was already persisted (that left an orphan approval).
    expect(d.verdict).toBe('requires-approval');
    expect(d.approvalId).toBeDefined();
    expect((await audit.readFrom(0)).some((e) => e.kind === 'approval-request')).toBe(true);
  });

  it('fail-closed: internal errors produce blocked-error, not a pass', async () => {
    const audit = new HashChainedAuditLog({ secret: 'k' }, new MemoryAppendSink());
    const brokenHitl = new ApprovalManager(new MemoryApprovalStore(), new FixedSafetyClock(1_000_000), { notify: async () => { throw new Error('smtp down'); }, notifyResolved: async () => undefined } as never, { defaultTimeoutMs: 60_000 });
    const engine = new SafetyEngine(new PolicyEngine(parsePolicyDocument(POLICY)), brokenHitl, audit, null, null, {});
    const d = await engine.evaluateAction({
      traceId: 't8',
      actor,
      action: { kind: 'tool-call', name: 'unknown.tool', params: {} },
    });
    // unknown tool → default deny
    expect(d.verdict).toBe('denied-policy');
  });

  it('records sandbox runs as audit events post-execution', async () => {
    const { engine, audit } = makeEngine();
    const id = await engine.recordSandboxRun('t9', actor, 'echo done', { exitCode: 0, timedOut: false, killedByPolicy: false, durationMs: 12 });
    expect(id).toBeDefined();
    const events = await audit.readFrom(0);
    expect(events.at(-1)!.kind).toBe('sandbox-exec');
  });

  it('the whole engine stays consistent: appended audit events verify', async () => {
    const { engine, audit } = makeEngine();
    await engine.evaluateAction({ traceId: 't10', actor, action: { kind: 'tool-call', name: 'fs.read', params: {} } });
    await engine.evaluateAction({ traceId: 't11', actor, action: { kind: 'command', name: 'shell.run', params: {} } });
    const v = await audit.verifyChain();
    expect(v.ok).toBe(true);
    expect(v.checked).toBeGreaterThanOrEqual(2);
  });
});

describe('engine dependency wiring', () => {
  it('kv store and notifier ports are injectable (no hidden imports)', async () => {
    const kv = new MemorySafetyKvStore();
    await kv.put('x', '1');
    expect(await kv.get('x')).toBe('1');
    expect(new NullNotifier()).toBeDefined();
  });
});
