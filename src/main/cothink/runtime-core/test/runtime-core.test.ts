import { describe, expect, it } from 'vitest';
import {
  ContextWindowBuilder,
  estimateTokens,
  segment,
  DEFAULT_WINDOW_BUDGET,
  AgentLoop,
  makeStep,
  LoopStepStatus,
  DEFAULT_LOOP_BUDGET,
  PermissionGate,
  CounterGatePolicy,
  MemoryKeyValueStore,
  FileKeyValueStore,
  type FileSystemPort,
  RuntimePoliciesRegistry,
  runtimePoliciesCount,
  runtimePoliciesKeys,
} from '@co-think/runtime-core';
import { RiskLevel } from '../../kernel/src/foundation.js';

describe('context window', () => {
  it('includes mandatory segments first and drops over-budget optional ones', () => {
    const builder = new ContextWindowBuilder({ maxTokens: 14, reserveForMandatory: 8 });
    const window = builder.build([
      segment('must', 'memory', 'abcd', 0.5, { mandatory: true, tokenCost: 5, order: 0 }),
      segment('low', 'capture', 'x', 0.1, { tokenCost: 6, order: 2 }),
      segment('high', 'goal', 'y', 0.9, { tokenCost: 4, order: 1 }),
    ]);
    expect(window.segments.map((s) => s.id)).toEqual(['must', 'high']);
    expect(window.totalTokens).toBe(9);
    expect(window.dropped.map((d) => d.id)).toContain('low');
    expect(window.budget).toBe(14);
    const rendered = builder.render(window);
    expect(rendered).toContain('<memory relevance="0.50">');
    expect(rendered).toContain('<goal relevance="0.90">');
    expect(estimateTokens('abcdefgh')).toBe(2);
    expect(DEFAULT_WINDOW_BUDGET.maxTokens).toBe(8000);
  });
});

describe('agent loop', () => {
  it('enforces step, spoon, and permission budgets in one cycle', async () => {
    const planner = async () => [
      makeStep('read', { kind: 'read' }, 1, true),
      makeStep('write', { kind: 'write' }, 1, true),
      makeStep('extra', { kind: 'read' }, 1),
      makeStep('heavy', { kind: 'read' }, 2),
    ];
    const executed: string[] = [];
    const gate = async (step: ReturnType<typeof makeStep>) => ({
      allowed: step.description !== 'read',
      reason: 'denied by test',
    });
    const loop = new AgentLoop(
      planner,
      async (step) => { executed.push(step.description); return { ok: true as const, value: {} }; },
      gate,
      { ...DEFAULT_LOOP_BUDGET, maxSteps: 4, maxSpoons: 2 },
    );
    loop.wake({ kind: 'user_message', text: 'go' });
    const [report] = await loop.drain();
    expect(report?.stepsPlanned).toBe(4);
    expect(report?.stepsDenied).toBe(1);
    expect(report?.stepsExecuted).toBe(2);
    expect(report?.spoonsSpent).toBe(2);
    expect(report?.outcome).toBe('partial');
    expect(report?.notes.join(' ')).toContain('spoon budget reached');
    expect(executed).toEqual(['write', 'extra']);
    expect(makeStep('s', {}, 1).status).toBe(LoopStepStatus.Pending);
  });

  it('serializes re-entrant wakes and runs reflection hooks', async () => {
    const seen: string[] = [];
    const loop = new AgentLoop(
      async () => [makeStep('no-op', {}, 0)],
      async () => ({ ok: true as const, value: {} }),
      async () => ({ allowed: true, reason: '' }),
    );
    loop.reflect((r) => { seen.push(r.cycleId); });
    loop.wake({ kind: 'timer', label: 'a' });
    loop.wake({ kind: 'timer', label: 'b' });
    const reports = await loop.drain();
    expect(reports).toHaveLength(2);
    expect(seen).toHaveLength(2);
    expect(loop.state().cycles).toBe(2);
    expect(loop.state().idle).toBe(true);
  });
});

describe('permission gate', () => {
  it('allows read-only actions, denies blocked ones, and escalates risky ones', () => {
    const policy = new CounterGatePolicy({ dailyBudget: 1, escalateAbove: RiskLevel.High });
    const gate = new PermissionGate(policy);
    expect(gate.evaluate({ actionKind: 'read', summary: 's', riskLevel: RiskLevel.None }).allowed).toBe(true);
    expect(gate.evaluate({ actionKind: 'delete_account', summary: 's', riskLevel: RiskLevel.None }).allowed).toBe(false);
    const escalated = gate.evaluate({ actionKind: 'write', summary: 's', riskLevel: RiskLevel.Critical });
    expect(escalated.escalated).toBe(true);
    expect(escalated.approvalId).not.toBeNull();
    expect(gate.pendingApprovals()).toHaveLength(1);
    const verdict = gate.decide({ approvalId: escalated.approvalId!, approved: true, decidedAt: 1 });
    expect(verdict.ok && verdict.value.allowed).toBe(true);
    expect(gate.pendingApprovals()).toHaveLength(0);
    expect(gate.statistics().pending).toBe(0);
  });
});

describe('storage and expansion registries', () => {
  it('stores records with versions and deletes them', async () => {
    const store = new MemoryKeyValueStore({ now: () => 42 });
    const first = await store.put('notes', 'a', { text: 'one' });
    expect(first.ok && first.value.version).toBe(1);
    expect(first.ok && first.value.writtenAt).toBe(42);
    const conflict = await store.put('notes', 'a', { text: 'two' }, 0);
    expect(conflict.ok).toBe(false);
    const second = await store.put('notes', 'a', { text: 'two' }, 1);
    expect(second.ok && second.value.version).toBe(2);
    expect((await store.get('notes', 'a'))?.value).toEqual({ text: 'two' });
    expect(await store.delete('notes', 'a')).toBe(true);
    expect(await store.get('notes', 'a')).toBeNull();
    expect(await store.list('notes')).toEqual([]);
  });

  it('exposes the runtime policy registry', () => {
    expect(runtimePoliciesCount()).toBeGreaterThan(0);
    expect([...Object.keys(RuntimePoliciesRegistry)].sort()).toEqual(runtimePoliciesKeys());
  });
});

class MemoryFs implements FileSystemPort {
  private readonly files = new Map<string, string>();

  async readFile(path: string): Promise<string | null> {
    return this.files.get(path) ?? null;
  }

  async writeFile(path: string, text: string): Promise<void> {
    this.files.set(path, text);
  }

  async appendLine(path: string, line: string): Promise<void> {
    const current = this.files.get(path) ?? '';
    this.files.set(path, current.length === 0 ? line : `${current}\n${line}`);
  }

  async removeFile(path: string): Promise<void> {
    this.files.delete(path);
  }

  async listFiles(directory: string): Promise<readonly string[]> {
    const prefix = `${directory.replace(/\/+$/, '')}/`;
    return [...this.files.keys()]
      .filter((path) => path.startsWith(prefix))
      .map((path) => path.slice(prefix.length))
      .filter((name) => !name.includes('/'));
  }
}

describe('file-backed key/value store', () => {
  it('returns the namespace on records and persists buffered tombstones', async () => {
    const fs = new MemoryFs();
    const store = new FileKeyValueStore({ fs, root: '/state', buffered: true });
    const saved = await store.put('notes', 'a', 1);
    expect(saved.ok && saved.value.namespace).toBe('notes');
    expect((await store.get('notes', 'a'))?.namespace).toBe('notes');
    expect(await store.delete('notes', 'a')).toBe(true);
    await store.flush();

    const reloaded = new FileKeyValueStore({ fs, root: '/state' });
    expect(await reloaded.get('notes', 'a')).toBeNull();
  });

  it('keeps sequence ordering across a snapshot reload', async () => {
    const fs = new MemoryFs();
    const store = new FileKeyValueStore({ fs, root: '/state', compactAfterLines: 2 });
    await store.put('ns', 'a', 1);
    await store.put('ns', 'b', 2); // reaches the threshold; journal is compacted away

    const reloaded = new FileKeyValueStore({ fs, root: '/state' });
    await reloaded.put('ns', 'c', 3);
    const listed = await reloaded.list('ns');
    expect(listed.map((record) => record.key)).toEqual(['a', 'b', 'c']);
    expect(listed.map((record) => record.seq)).toEqual([1, 2, 3]);
  });

  it('continues versions across delete and reload', async () => {
    const fs = new MemoryFs();
    const store = new FileKeyValueStore({ fs, root: '/state' });
    await store.put('ns', 'k', 'v1');
    await store.delete('ns', 'k');

    const reloaded = new FileKeyValueStore({ fs, root: '/state' });
    const again = await reloaded.put('ns', 'k', 'v2');
    expect(again.ok && again.value.version).toBe(3);
  });
});
