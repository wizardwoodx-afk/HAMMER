/**
 * Rollback spec: restoring any archived variant into a target store with
 * fail-closed lineage verification, blob integrity, and signed audit record.
 */
import { describe, expect, it } from 'vitest';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { VariantArchive } from '../../src/l4/archive/variant-archive.js';
import { TamperEvidentLog } from '../../src/l4/audit/tamper-log.js';
import { RollbackManager } from '../../src/l4/audit/rollback.js';
import { MemSourceStore } from './helpers.js';
import { VariantNotFoundError, TamperError } from '../../src/l4/errors.js';

const SECRET = 'rollback-spec-secret-0123456789abcde';

async function setup() {
  const dir = await mkdtemp(join(tmpdir(), 'l4-rollback-'));
  const clock = { t: 1_000_000 };
  const archive = new VariantArchive({
    dir: join(dir, 'archive'),
    blobDir: join(dir, 'blobs'),
    signingSecret: SECRET,
    now: () => (clock.t += 1000),
  });
  await archive.init();
  await archive.registerRoot({
    name: 'base',
    files: { 'src/agent/prompt.ts': 'const V = 1;\n', 'src/safety/guard.ts': 'const GUARD = true;\n' },
    compositeScore: 0.5,
  });
  await archive.insert({
    id: 'v1', name: 'v1', parentId: 'root',
    files: { 'src/agent/prompt.ts': 'const V = 2;\n', 'src/safety/guard.ts': 'const GUARD = true;\n' },
    compositeScore: 0.6, status: 'accepted',
  });
  await archive.insert({
    id: 'v2', name: 'v2', parentId: 'v1',
    files: { 'src/agent/prompt.ts': 'const V = 3;\n', 'src/safety/guard.ts': 'const GUARD = true;\n' },
    compositeScore: 0.7, status: 'accepted',
  });
  const log = new TamperEvidentLog(join(dir, 'log.jsonl'), SECRET);
  const rollback = new RollbackManager(archive, log, SECRET);
  return { archive, log, rollback };
}

describe('RollbackManager', () => {
  it('restores an archived variant into a fresh target store', async () => {
    const { archive, rollback, log } = await setup();
    const target = await MemSourceStore.fromTree({ 'src/agent/prompt.ts': 'CURRENT BROKEN\n', 'src/safety/guard.ts': 'const GUARD = true;\n' });
    const result = await rollback.rollback({ variantId: 'v1', target });
    expect(result.variantId).toBe('v1');
    expect(result.filesRestored).toBe(2);
    expect(await target.readFile('src/agent/prompt.ts')).toBe('const V = 2;\n');
    // tree hash matches the archived record exactly
    expect(result.treeHash).toBe((await archive.get('v1'))!.treeHash);
    // signed audit record written
    const entries = log.byKind('rollback-executed');
    expect(entries).toHaveLength(1);
    expect(entries[0]!.payload.variantId).toBe('v1');
    expect(result.loggedSeq).toBe(entries[0]!.seq);
  });

  it('rolls back to ANY historical version (branch escape support)', async () => {
    const { rollback } = await setup();
    const target = await MemSourceStore.fromTree({ 'src/agent/prompt.ts': 'x\n', 'src/safety/guard.ts': 'const GUARD = true;\n' });
    const result = await rollback.rollback({ variantId: 'root', target });
    expect(await target.readFile('src/agent/prompt.ts')).toBe('const V = 1;\n');
    expect(result.verifiedRecords).toBe(1);
  });

  it('rolls back to the champion by default', async () => {
    const { rollback } = await setup();
    const target = await MemSourceStore.fromTree({ 'src/agent/prompt.ts': 'x\n', 'src/safety/guard.ts': 'g\n' });
    const result = await rollback.rollbackToChampion(target);
    expect(result!.variantId).toBe('v2');
    expect(await target.readFile('src/agent/prompt.ts')).toBe('const V = 3;\n');
  });

  it('fails on unknown variants', async () => {
    const { rollback } = await setup();
    const target = await MemSourceStore.fromTree({});
    await expect(rollback.rollback({ variantId: 'ghost', target })).rejects.toBeInstanceOf(VariantNotFoundError);
  });

  it('fails closed when the lineage was tampered with', async () => {
    const { archive, rollback } = await setup();
    const target = await MemSourceStore.fromTree({});
    // reach into the raw store and tamper with v1's recorded composite score
    const rawStore = archive.rawStore;
    const line = rawStore.get('v1')!;
    const tamperedRecord = { ...line.record, compositeScore: 0.99 };
    (rawStore as unknown as { latest: Map<string, { revision: number; record: unknown }> }).latest.set(
      'v1',
      { revision: line.revision, record: tamperedRecord },
    );
    await expect(rollback.rollback({ variantId: 'v2', target })).rejects.toBeInstanceOf(TamperError);
  });

  it('lists rollbackable accepted variants newest-first', async () => {
    const { rollback } = await setup();
    const list = await rollback.rollbackable();
    expect(list.map((r) => r.id)).toEqual(['v2', 'v1', 'root']);
    expect(list[0]!.compositeScore).toBe(0.7);
  });
});
