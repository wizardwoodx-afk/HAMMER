/** Audit taxonomy, SIEM exports, retention and redaction. */
import { describe, expect, it } from 'vitest';
import { toolCallEvent, policyViolationEvent, approvalEvent, sandboxExecEvent, systemErrorEvent } from '../../src/safety/audit/taxonomy.js';
import { exportJsonLines, exportCef, exportRfc5424 } from '../../src/safety/audit/export.js';
import { evaluateRetention, partitionByRetention, redactEvent } from '../../src/safety/audit/retention.js';
import { HashChainedAuditLog, MemoryAppendSink, type StoredAuditEvent } from '../../src/safety/audit/audit-log.js';

const base = { traceId: 'tr-9', actor: { type: 'agent' as const, id: 'agent-1' }, now: 1700000000000 };

describe('event taxonomy', () => {
  it('tool-call events carry who/what/when', async () => {
    const log = new HashChainedAuditLog({ secret: 's' }, new MemoryAppendSink());
    const e = await log.append(toolCallEvent(base, { tool: 'fs.write', params: { path: '/w/x' }, outcome: 'success' }));
    expect(e.actor).toEqual({ type: 'agent', id: 'agent-1' });
    expect(e.action.name).toBe('fs.write');
    expect(e.timestamp).toBe(base.now);
    expect(e.kind).toBe('tool-call');
  });

  it('warning+ severity events require a reason', () => {
    expect(() => policyViolationEvent(base, { rule: 'deny-rm', kind: 'command', name: 'rm', params: {} })).toThrow(/reason/);
  });

  it('policy violation events are warnings with rule context', async () => {
    const log = new HashChainedAuditLog({ secret: 's' }, new MemoryAppendSink());
    const e = await log.append(policyViolationEvent({ ...base, reason: 'unauthorized delete' }, { rule: 'deny-rm', kind: 'command', name: 'rm', params: {} }));
    expect(e.severity).toBe('warning');
    expect(e.outcome).toBe('denied');
    expect((e as unknown as StoredAuditEvent).context).toMatchObject({ rule: 'deny-rm' });
  });

  it('approval events map decisions to outcomes', async () => {
    const log = new HashChainedAuditLog({ secret: 's' }, new MemoryAppendSink());
    const approved = await log.append(approvalEvent({ ...base, reason: 'high-risk patch' }, { phase: 'decided', approvalId: 'a1', subjectKind: 'patch-apply', risk: 'high', decidedBy: 'alice', decision: 'approved' }));
    expect(approved.outcome).toBe('success');
    expect(approved.actor).toEqual({ type: 'human', id: 'alice' });
    const rejected = await log.append(approvalEvent({ ...base, reason: 'high-risk patch' }, { phase: 'decided', approvalId: 'a2', subjectKind: 'patch-apply', risk: 'high', decidedBy: 'bob', decision: 'rejected' }));
    expect(rejected.outcome).toBe('denied');
  });

  it('sandbox kills map to critical severity', async () => {
    const log = new HashChainedAuditLog({ secret: 's' }, new MemoryAppendSink());
    const e = await log.append(sandboxExecEvent({ ...base, reason: 'tool exec' }, { command: 'curl evil', exitCode: 137, timedOut: false, killedByPolicy: true, durationMs: 50 }));
    expect(e.severity).toBe('critical');
    expect(e.outcome).toBe('denied');
  });

  it('fatal system errors are critical', async () => {
    const log = new HashChainedAuditLog({ secret: 's' }, new MemoryAppendSink());
    const e = await log.append(systemErrorEvent({ ...base, reason: 'store corrupted' }, { component: 'l2-trainer', error: { name: 'StoreError', code: 'STORE_FAILURE', message: 'boom' }, fatal: true }));
    expect(e.severity).toBe('critical');
    expect(e.actor.type).toBe('system');
  });
});

describe('SIEM exports', () => {
  it('JSON-lines export includes a verified meta line', async () => {
    const log = new HashChainedAuditLog({ secret: 's' }, new MemoryAppendSink());
    await log.append(toolCallEvent(base, { tool: 'a', params: {}, outcome: 'success' }));
    const events = await log.readFrom(0);
    const v = await log.verifyChain();
    const out = exportJsonLines(events, { chainHead: log.getHead(), verified: v.ok, exportedAt: 1 });
    const lines = out.trim().split('\n');
    expect(lines).toHaveLength(2);
    const meta = JSON.parse(lines[1]!);
    expect(meta).toMatchObject({ rsirals: 'audit-export', verified: true, events: 1 });
    expect(JSON.parse(lines[0]!).seq).toBe(0);
  });

  it('CEF export has valid CEF:0 headers and escapes equals signs', async () => {
    const log = new HashChainedAuditLog({ secret: 's' }, new MemoryAppendSink());
    await log.append(toolCallEvent(base, { tool: 'a=b', params: {}, outcome: 'denied' }));
    const events = await log.readFrom(0);
    const cef = exportCef(events);
    expect(cef).toMatch(/^CEF:0\|RSIRALS\|rsirals-audit\|1\.0\|100\|ToolCall\|\d+\|/);
    expect(cef).toContain('a\\=b');
    expect(cef).toContain('cs6=');
  });

  it('RFC5424 export carries structured data', async () => {
    const log = new HashChainedAuditLog({ secret: 's' }, new MemoryAppendSink());
    await log.append(toolCallEvent(base, { tool: 'x', params: {}, outcome: 'success' }));
    const events = await log.readFrom(0);
    const out = exportRfc5424(events);
    expect(out).toMatch(/^<\d+>1 \d{4}-/);
    expect(out).toContain('rsirals@32473');
  });
});

describe('retention + redaction', () => {
  const now = 1700000000000;
  function makeEvent(seq: number, timestamp: number, severity: StoredAuditEvent['severity']): StoredAuditEvent {
    return {
      id: `e${seq}`, seq, kind: 'tool-call', severity, traceId: 't', actor: { type: 'agent', id: 'a' },
      action: { name: 'n', params: {} }, outcome: 'success', timestamp,
      hash: 'h'.padEnd(64, '0'), signature: 's'.padEnd(64, '0'), prevHash: 'p'.padEnd(64, '0'),
      context: { apiKey: 'sk-secret', env: { FOO: 'bar' }, note: 'keep me' },
    };
  }

  it('keeps events inside the retain window and purges after', () => {
    const rules = [{ retainMs: 10_000, onExpire: 'purge' as const }];
    expect(evaluateRetention(makeEvent(0, now - 5_000, 'info'), rules, now).action).toBe('keep');
    expect(evaluateRetention(makeEvent(1, now - 20_000, 'info'), rules, now).action).toBe('purge');
  });

  it('critical events can be archived while info events purge', () => {
    const rules = [
      { severities: ['critical' as const], retainMs: 1, onExpire: 'archive' as const },
      { retainMs: 1, onExpire: 'purge' as const },
    ];
    const { archive, purge } = partitionByRetention([makeEvent(0, 0, 'critical'), makeEvent(1, 0, 'info')], rules, now);
    expect(archive).toHaveLength(1);
    expect(purge).toHaveLength(1);
  });

  it('redaction strips credentials from context copies without touching the original', () => {
    const original = makeEvent(0, now, 'info');
    const { event: redacted, redactedPaths } = redactEvent(original);
    expect(redactedPaths).toContain('context');
    const ctx = redacted.context as Record<string, unknown>;
    expect(ctx.apiKey).toBe('[REDACTED]');
    expect(ctx.env).toBe('[REDACTED]');
    expect(ctx.note).toBe('keep me');
    expect(original.context).toMatchObject({ apiKey: 'sk-secret' });
    expect(redactedHash(redacted)).not.toBe(redactedHash(original));
  });

  function redactedHash(e: StoredAuditEvent): string {
    return JSON.stringify(e.context);
  }
});
