/** UsageLogStore: durable usage mirror, rollups, retention purge, chain verify. */
import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { UsageLogStore } from '../../src/infra/model-clients/usage-log.js';
import { CostLedger } from '../../src/infra/model-clients/pricing.js';

describe('UsageLogStore', () => {
  it('records entries durably, reloads them, and verifies the chain', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'rsirals-usage-'));
    const file = path.join(dir, 'usage.jsonl');
    const log = new UsageLogStore({ file, fsyncPerAppend: false, now: () => Date.UTC(2024, 0, 15, 10, 0, 0) });
    await log.record({ clientId: 'a', provider: 'anthropic', model: 'claude-haiku-4', usage: { inputTokens: 1000, outputTokens: 100, cacheReadTokens: 0 }, purpose: 'l1.reflection' });
    await log.record({ clientId: 'b', provider: 'openai', model: 'gpt-5', usage: { inputTokens: 2000, outputTokens: 50, cacheReadTokens: 0 }, purpose: 'l3.distill' });
    await log.close();

    const reopened = new UsageLogStore({ file, fsyncPerAppend: false });
    const all = await reopened.entries();
    expect(all.map((e) => e.seq)).toEqual([0, 1]);
    expect(all[0]!.model).toBe('claude-haiku-4');
    expect(all[0]!.costUsd).toBeCloseTo((1000 * 0.8 + 100 * 4) / 1e6, 10);
    const v = await reopened.verify();
    expect(v.ok).toBe(true);
    expect(v.checked).toBe(2);
    await reopened.close();
    expect(existsSync(file)).toBe(true);
    rmSync(dir, { recursive: true, force: true });
  });

  it('mirrors CostLedger entries and groups rollups', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'rsirals-usage2-'));
    const ledger = new CostLedger();
    const log = new UsageLogStore({ file: path.join(dir, 'u.jsonl'), fsyncPerAppend: false, now: () => Date.UTC(2024, 0, 15, 10, 0, 0) });
    const s1 = ledger.record({ clientId: 'a', provider: 'anthropic', model: 'claude-haiku-4', usage: { inputTokens: 1000, outputTokens: 100, cacheReadTokens: 0 }, purpose: 'l1.reflection' });
    const s2 = ledger.record({ clientId: 'b', provider: 'openai', model: 'gpt-5', usage: { inputTokens: 5000, outputTokens: 500, cacheReadTokens: 0 }, purpose: 'l3.distill' });
    await log.recordEntry(ledger.all()[s1]!);
    await log.recordEntry(ledger.all()[s2]!);
    const byProvider = await log.rollup('provider');
    expect(byProvider[0]!.key).toBe('openai'); // bigger spend first
    expect(byProvider.reduce((s, r) => s + r.calls, 0)).toBe(2);
    const byPurpose = await log.rollup('purpose');
    expect(byPurpose.map((r) => r.key).sort()).toEqual(['l1.reflection', 'l3.distill']);
    const byDay = await log.rollup('day');
    expect(byDay.length).toBe(1); // ledger timestamps share one UTC day
    // windowed entries
    const windowed = await log.entries(1000);
    expect(windowed.length).toBe(2); // now() is within window
    rmSync(dir, { recursive: true, force: true });
  });

  it('purges old entries by rewriting the file', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'rsirals-usage3-'));
    const file = path.join(dir, 'u.jsonl');
    let now = Date.UTC(2024, 0, 15, 9, 0, 0);
    const log = new UsageLogStore({ file, fsyncPerAppend: false, now: () => now });
    await log.record({ clientId: 'old', provider: 'p', model: 'm', usage: { inputTokens: 10, outputTokens: 0, cacheReadTokens: 0 } });
    now = Date.UTC(2024, 0, 16, 10, 0, 0);
    await log.record({ clientId: 'new', provider: 'p', model: 'm', usage: { inputTokens: 20, outputTokens: 0, cacheReadTokens: 0 } });
    const removed = await log.purgeOlderThan(24 * 60 * 60 * 1000);
    expect(removed).toBe(1);
    const kept = await log.entries();
    expect(kept.map((e) => e.clientId)).toEqual(['new']);
    expect(kept[0]!.seq).toBe(0); // chain restarted
    expect((await log.verify()).ok).toBe(true);
    // on-disk file no longer contains the old client
    expect(readFileSync(file, 'utf8')).not.toContain('"old"');
    await log.close();
    rmSync(dir, { recursive: true, force: true });
  });
});
