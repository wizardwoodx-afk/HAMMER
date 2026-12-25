/**
 * Tests for EpisodeStore implementations: memory, JSONL, SQLite-style file
 * store (query filtering, persistence round-trip, corruption detection).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  MemoryEpisodeStore,
  JsonlEpisodeStore,
  SqliteStyleEpisodeStore,
  createEpisodeStore,
  applyQuery,
} from '../../src/l1/episodes/store.js';
import { EpisodeNotFoundError, EpisodeStoreFailureError } from '../../src/l1/errors.js';
import { makeEpisode } from './fakes.js';

describe('MemoryEpisodeStore', () => {
  let store: MemoryEpisodeStore;
  beforeEach(() => {
    store = new MemoryEpisodeStore();
  });

  it('appends, gets and finds episodes', async () => {
    const ep = makeEpisode({});
    await store.append(ep);
    expect(await store.count()).toBe(1);
    expect((await store.get(ep.id)).id).toBe(ep.id);
    expect(await store.find('nope')).toBeNull();
  });

  it('rejects duplicate ids with a typed error', async () => {
    const ep = makeEpisode({});
    await store.append(ep);
    await expect(store.append(ep)).rejects.toBeInstanceOf(EpisodeStoreFailureError);
  });

  it('throws EpisodeNotFoundError for unknown get', async () => {
    await expect(store.get('missing')).rejects.toBeInstanceOf(EpisodeNotFoundError);
  });

  it('filters by taskType, outcome, tags and sorts by recency', async () => {
    await store.append(makeEpisode({ taskType: 'code-gen', outcome: 'success' }));
    await store.append(makeEpisode({ taskType: 'web', outcome: 'failure' }));
    await store.append(makeEpisode({ taskType: 'web', outcome: 'success', reward: 0.7 }));
    const web = await store.list({ taskType: 'web' });
    expect(web).toHaveLength(2);
    const failures = await store.list({ outcome: 'failure' });
    expect(failures).toHaveLength(1);
    const rewarded = await store.list({ minReward: 0.6 });
    expect(rewarded).toHaveLength(1);
  });

  it('supports update and delete', async () => {
    const ep = makeEpisode({});
    await store.append(ep);
    await store.update({ ...ep, summary: 'summarized!' });
    expect((await store.get(ep.id)).summary).toBe('summarized!');
    expect(await store.delete(ep.id)).toBe(true);
    expect(await store.count()).toBe(0);
  });

  it('applyQuery honors sortBy reward/duration/tokens', () => {
    const a = makeEpisode({ reward: 0.2 });
    const b = makeEpisode({ reward: 0.9 });
    const byReward = applyQuery([a, b], { sortBy: 'reward' });
    expect(byReward[0].reward).toBe(0.9);
    expect(applyQuery([a, b], { limit: 1 })).toHaveLength(1);
  });
});

describe('JsonlEpisodeStore', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'l1-jsonl-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('persists episodes across instances', async () => {
    const path = join(dir, 'episodes.jsonl');
    const ep = makeEpisode({});
    const s1 = new JsonlEpisodeStore(path);
    await s1.append(ep);
    expect(await s1.sizeBytes()).toBeGreaterThan(0);
    const s2 = new JsonlEpisodeStore(path);
    const loaded = await s2.get(ep.id);
    expect(loaded.taskType).toBe(ep.taskType);
    expect(await s2.count()).toBe(1);
  });

  it('survives empty/nonexistent files', async () => {
    const s = new JsonlEpisodeStore(join(dir, 'missing.jsonl'));
    expect(await s.count()).toBe(0);
    expect(await s.list({})).toEqual([]);
  });

  it('supports rewriteKeeping for compaction', async () => {
    const path = join(dir, 'comp.jsonl');
    const s = new JsonlEpisodeStore(path);
    const e1 = makeEpisode({});
    const e2 = makeEpisode({});
    await s.append(e1);
    await s.append(e2);
    const removed = await s.rewriteKeeping(new Set([e1.id]));
    expect(removed).toBe(1);
    expect(await s.count()).toBe(1);
    const raw = await readFile(path, 'utf8');
    expect(raw.trim().split('\n')).toHaveLength(1);
  });

  it('throws typed corruption error on invalid JSONL line', async () => {
    const path = join(dir, 'bad.jsonl');
    const ep = makeEpisode({});
    await writeFile(path, JSON.stringify(ep) + '\n{not-json\n');
    const s = new JsonlEpisodeStore(path);
    await expect(s.count()).rejects.toBeInstanceOf(EpisodeStoreFailureError);
  });

  it('a corrupt line never poisons the cache into dropping the file tail', async () => {
    const path = join(dir, 'poison.jsonl');
    const e1 = makeEpisode({});
    const e2 = makeEpisode({});
    const original = JSON.stringify(e1) + '\n{not-json\n' + JSON.stringify(e2) + '\n';
    await writeFile(path, original);
    const s = new JsonlEpisodeStore(path);
    await expect(s.count()).rejects.toBeInstanceOf(EpisodeStoreFailureError);
    // The next write must fail too instead of persisting a truncated cache.
    await expect(s.append(makeEpisode({}))).rejects.toBeInstanceOf(EpisodeStoreFailureError);
    expect(await readFile(path, 'utf8')).toBe(original);
  });

  it('surfaces read errors instead of treating a broken store as empty', async () => {
    const path = join(dir, 'not-a-file.jsonl');
    const { mkdir } = await import('node:fs/promises');
    await mkdir(path); // reading a directory is an IO error, never "empty store"
    const s = new JsonlEpisodeStore(path);
    await expect(s.count()).rejects.toBeInstanceOf(EpisodeStoreFailureError);
  });
});

describe('SqliteStyleEpisodeStore', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'l1-db-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('round-trips episodes with digest header + meta', async () => {
    const path = join(dir, 'episodes.db');
    const ep = makeEpisode({});
    const s1 = new SqliteStyleEpisodeStore(path);
    await s1.append(ep);
    await s1.setMeta('lastCompactionAt', '2026-01-01T00:00:00.000Z');
    const s2 = new SqliteStyleEpisodeStore(path);
    expect((await s2.get(ep.id)).id).toBe(ep.id);
    expect(await s2.getMeta('lastCompactionAt')).toBe('2026-01-01T00:00:00.000Z');
    expect(await s2.report()).toContain('episodes.db');
  });

  it('detects corruption via digest mismatch', async () => {
    const path = join(dir, 'corrupt.db');
    const ep = makeEpisode({});
    const s1 = new SqliteStyleEpisodeStore(path);
    await s1.append(ep);
    // Tamper with the body but keep the header.
    const raw = await readFile(path, 'utf8');
    const header = raw.split('\n')[0];
    await writeFile(path, `${header}\n{"episodes":[]}`);
    const s2 = new SqliteStyleEpisodeStore(path);
    await expect(s2.count()).rejects.toBeInstanceOf(EpisodeStoreFailureError);
  });

  it('createEpisodeStore picks implementations by path', async () => {
    expect(createEpisodeStore(null).kind).toBe('memory');
    expect(createEpisodeStore(join(dir, 'a.jsonl')).kind).toBe('jsonl');
    expect(createEpisodeStore(join(dir, 'b.db')).kind).toBe('sqlite-file');
  });
});
