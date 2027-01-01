/** Audit query engine + signed integrity reports. */
import { describe, expect, it } from 'vitest';
import { HashChainedAuditLog, MemoryAppendSink } from '../../src/safety/audit/audit-log.js';
import { AuditQueryEngine, matchesFilter } from '../../src/safety/audit/query.js';
import { IntegrityReporter, deriveFindings } from '../../src/safety/audit/integrity-report.js';
import { toolCallEvent, policyViolationEvent, sandboxExecEvent } from '../../src/safety/audit/taxonomy.js';
import type { StoredAuditEvent } from '../../src/safety/audit/audit-log.js';

const base = { traceId: 'tr-1', actor: { type: 'agent' as const, id: 'agent-1' } };

async function populatedLog() {
  const sink = new MemoryAppendSink();
  const log = new HashChainedAuditLog({ secret: 'k', anchorEvery: 3 }, sink);
  const t0 = 1_700_000_000_000;
  await log.append(toolCallEvent({ ...base, now: t0 }, { tool: 'fs.read', params: {}, outcome: 'success' }));
  await log.append(toolCallEvent({ ...base, now: t0 + 1 }, { tool: 'fs.write', params: {}, outcome: 'denied' }));
  await log.append(policyViolationEvent({ ...base, now: t0 + 2, reason: 'rm blocked' }, { rule: 'deny-rm', kind: 'command', name: 'rm', params: {} }));
  await log.append(sandboxExecEvent({ ...base, now: t0 + 3, reason: 'exec' }, { command: 'curl evil', exitCode: 137, timedOut: false, killedByPolicy: true, durationMs: 10 }));
  await log.append(toolCallEvent({ ...base, actor: { type: 'human', id: 'alice' }, now: t0 + 4 }, { tool: 'ui.click', params: {}, outcome: 'success' }));
  await log.anchor();
  return { sink, log, engine: new AuditQueryEngine(sink), t0 };
}

describe('AuditQueryEngine', () => {
  it('filters by kind, severity floor, actor, and outcome', async () => {
    const { engine, t0 } = await populatedLog();
    const denied = await engine.query({ filter: { outcomes: ['denied'] } });
    // fs.write denial + policy violation + sandbox kill
    expect(denied.total).toBe(3);
    const critical = await engine.query({ filter: { minSeverity: 'critical' } });
    expect(critical.total).toBe(1);
    expect(critical.events[0]!.kind).toBe('sandbox-exec');
    const humans = await engine.query({ filter: { actorTypes: ['human'] } });
    expect(humans.total).toBe(1);
    expect(humans.events[0]!.actor.id).toBe('alice');
    const window = await engine.query({ filter: { from: t0 + 2, to: t0 + 3 } });
    expect(window.total).toBe(2);
  });

  it('contextEquals matches structured context fields', async () => {
    const { engine } = await populatedLog();
    const byRule = await engine.query({ filter: { contextEquals: { rule: 'deny-rm' } } });
    expect(byRule.total).toBe(1);
    expect(byRule.events[0]!.action.name).toBe('rm');
  });

  it('text search covers action name + reason', async () => {
    const { engine } = await populatedLog();
    expect((await engine.query({ filter: { text: 'BLOCKED' } })).total).toBe(1);
    expect((await engine.query({ filter: { text: 'fs.' } })).total).toBe(2);
  });

  it('sorts by severity desc and paginates', async () => {
    const { engine } = await populatedLog();
    const sorted = await engine.query({ sort: { field: 'severity', direction: 'desc' }, limit: 2 });
    expect(sorted.events[0]!.severity).toBe('critical');
    expect(sorted.hasMore).toBe(true);
    const page2 = await engine.query({ sort: { field: 'severity', direction: 'desc' }, offset: 2, limit: 2 });
    expect(page2.events).toHaveLength(2);
    expect(page2.hasMore).toBe(true);
  });

  it('facets and trace timelines aggregate correctly', async () => {
    const { engine } = await populatedLog();
    const kinds = await engine.facet('kind');
    expect(kinds['tool-call']).toBe(3);
    expect(kinds['policy-violation']).toBe(1);
    const timeline = await engine.traceTimeline('tr-1');
    expect(timeline).toHaveLength(5);
    expect(timeline[0]!.seq).toBe(0);
    expect(timeline[4]!.line).toContain('alice');
  });

  it('matchesFilter is a pure predicate', () => {
    const e = { severity: 'warning', kind: 'tool-call', outcome: 'denied', actor: { type: 'agent', id: 'a' }, timestamp: 100, action: { name: 'x' }, context: { rule: 'r1' } } as unknown as StoredAuditEvent;
    expect(matchesFilter(e, { severities: ['warning'], contextEquals: { rule: 'r1' } })).toBe(true);
    expect(matchesFilter(e, { contextEquals: { rule: 'r2' } })).toBe(false);
  });
});

describe('IntegrityReporter', () => {
  it('emits all-clear on a healthy log', async () => {
    const { log, engine } = await populatedLog();
    const reporter = new IntegrityReporter(log, engine, { signingKey: 'rk', reporter: 'ops-bot', now: 1_700_001_000_000 });
    const report = await reporter.generate();
    expect(report.chainOk).toBe(true);
    expect(report.findings[0]!.code).toBe('all-clear');
    expect(report.signature).toHaveLength(64);
    expect((await reporter.verifyReport(report)).ok).toBe(true);
  });

  it('detects anchor lag and purge due', async () => {
    const { log, engine, t0 } = await populatedLog();
    const reporter = new IntegrityReporter(log, engine, {
      signingKey: 'rk',
      reporter: 'ops-bot',
      now: t0 + 100_000,
      retentionRules: [{ retainMs: 10, onExpire: 'purge' }],
    });
    const report = await reporter.generate();
    expect(report.findings.some((f) => f.code === 'retention-purge')).toBe(true);
    expect(report.retention).toMatchObject({ purge: 5 });
  });

  it('flags a broken chain as critical and the report records it', async () => {
    const { sink, log, engine } = await populatedLog();
    // Tamper with the raw sink (simulated attacker rewrite).
    const lines = await sink.readFrom(0);
    const evicted = JSON.parse(lines[1]!);
    evicted.action.name = 'fs.delete-everything';
    (sink as unknown as { lines: string[] }).lines[1] = JSON.stringify(evicted);
    expect((await log.verifyChain()).ok).toBe(false);
    const reporter = new IntegrityReporter(log, engine, { signingKey: 'rk', reporter: 'ops-bot' });
    const report = await reporter.generate();
    expect(report.chainOk).toBe(false);
    expect(report.findings[0]!.severity).toBe('critical');
  });

  it('verifyReport rejects edited reports', async () => {
    const { log, engine } = await populatedLog();
    const reporter = new IntegrityReporter(log, engine, { signingKey: 'rk', reporter: 'ops' });
    const report = await reporter.generate();
    const forged = { ...report, chainOk: false };
    expect((await reporter.verifyReport(forged)).ok).toBe(false);
    const wrongKey = new IntegrityReporter(log, engine, { signingKey: 'other', reporter: 'ops' });
    expect((await wrongKey.verifyReport(report)).ok).toBe(false);
  });
});

describe('deriveFindings', () => {
  it('maps failure conditions to severities', () => {
    expect(deriveFindings({ chainOk: false, anchorCount: 1, eventCount: 5, latestUpToSeq: 4, purgeCount: 0 })[0]!.severity).toBe('critical');
    const f = deriveFindings({ chainOk: true, anchorCount: 0, eventCount: 5, latestUpToSeq: null, purgeCount: 0 });
    expect(f.some((x) => x.code === 'no-anchors')).toBe(true);
    expect(deriveFindings({ chainOk: true, anchorCount: 3, eventCount: 5, latestUpToSeq: 4, purgeCount: 2 }).some((x) => x.code === 'retention-purge')).toBe(true);
  });
});
