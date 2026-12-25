/**
 * Tests for the ReflectionJournal: append/query/stats/compact over JSONL,
 * persistence across instances and corruption detection.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ReflectionJournal } from '../../src/l1/reflection/reflection-journal.js';
import { MemoryStoreFailureError } from '../../src/l1/errors.js';
import { PostEpisodeReflector } from '../../src/l1/reflection/reflector.js';
import { MemoryReflectionStore } from '../../src/l1/reflection/store.js';
import { makeEpisode, FakeModelClient, critiqueJson, candidateJson } from './fakes.js';

function makeReflectionRecord() {
  const store = new MemoryReflectionStore();
  const model = new FakeModelClient([
    {
      contains: 'EPISODE TRANSCRIPT',
      text: critiqueJson({
        verdict: 'failure_diagnosed',
        lessons: ['journal lesson one', 'journal lesson two'],
        candidates: [candidateJson({ origin: 'failure', confidence: 0.7 })],
      }),
    },
  ]);
  const reflector = new PostEpisodeReflector(model as never, store, { offline: false });
  return reflector.reflect(makeEpisode({ outcome: 'failure', reward: 0 }));
}

describe('ReflectionJournal', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'l1-journal-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('appends records and queries them by verdict/episode', async () => {
    const journal = new ReflectionJournal(join(dir, 'journal.jsonl'));
    const { record } = await makeReflectionRecord();
    await journal.append(record);
    const all = await journal.query();
    expect(all).toHaveLength(1);
    expect(all[0].id).toBe(record.id);
    expect((await journal.query({ verdict: 'failure_diagnosed' }))).toHaveLength(1);
    expect(await journal.query({ verdict: 'success_confirmed' })).toEqual([]);
    expect(await journal.query({ episodeId: record.episodeId })).toHaveLength(1);
    expect(await journal.query({ episodeId: 'ep_unknown' })).toEqual([]);
  });

  it('sorts by recency descending and honors limit', async () => {
    const journal = new ReflectionJournal(join(dir, 'journal.jsonl'));
    for (let i = 0; i < 4; i++) {
      const { record } = await makeReflectionRecord();
      await journal.append({ ...record, createdAt: `2026-01-0${i + 1}T00:00:00.000Z` });
    }
    const top2 = await journal.query({ limit: 2 });
    expect(top2).toHaveLength(2);
    expect(top2[0].createdAt >= top2[1].createdAt).toBe(true);
  });

  it('persists across instances', async () => {
    const path = join(dir, 'journal.jsonl');
    const j1 = new ReflectionJournal(path);
    const { record } = await makeReflectionRecord();
    await j1.append(record);
    const raw = await readFile(path, 'utf8');
    expect(raw.trim().split('\n')).toHaveLength(1);
    const j2 = new ReflectionJournal(path);
    expect(await j2.query({ episodeId: record.episodeId })).toHaveLength(1);
  });

  it('reports stats with verdict breakdown and token totals', async () => {
    const journal = new ReflectionJournal(join(dir, 'journal.jsonl'));
    const { record } = await makeReflectionRecord();
    await journal.append(record);
    const stats = await journal.stats();
    expect(stats.totalRecords).toBe(1);
    expect(stats.byVerdict.failure_diagnosed).toBe(1);
    expect(stats.totalTokensUsed).toBeGreaterThan(0);
    expect(stats.fileBytes).toBeGreaterThan(0);
    expect(stats.lastRecordAt).not.toBeNull();
  });

  it('compacts to a time window', async () => {
    const journal = new ReflectionJournal(join(dir, 'journal.jsonl'));
    for (let i = 0; i < 3; i++) {
      const { record } = await makeReflectionRecord();
      await journal.append({ ...record, createdAt: `2026-02-0${i + 1}T00:00:00.000Z` });
    }
    const removed = await journal.compact('2026-02-01T00:00:00.000Z', '2026-02-03T00:00:00.000Z');
    expect(removed).toBe(1);
    expect(await journal.query()).toHaveLength(2);
  });

  it('throws typed corruption errors on invalid JSONL', async () => {
    const path = join(dir, 'bad.jsonl');
    const { record } = await makeReflectionRecord();
    await writeFile(path, JSON.stringify(record) + '\n{not json\n');
    const journal = new ReflectionJournal(path);
    await expect(journal.query()).rejects.toBeInstanceOf(MemoryStoreFailureError);
  });

  it('appendAll writes in one pass and report() summarizes', async () => {
    const journal = new ReflectionJournal(join(dir, 'journal.jsonl'));
    const r1 = (await makeReflectionRecord()).record;
    const r2 = (await makeReflectionRecord()).record;
    await journal.appendAll([r1, r2]);
    expect(await journal.query()).toHaveLength(2);
    const report = await journal.report();
    expect(report).toContain('2 records');
    expect(report).toContain('failure_diagnosed=2');
  });

  it('rotation markers are plain JSON audit rows', () => {
    const marker = ReflectionJournal.rotationMarker('run_1');
    const parsed = JSON.parse(marker) as { rotation: boolean; runId: string };
    expect(parsed.rotation).toBe(true);
    expect(parsed.runId).toBe('run_1');
  });
});
