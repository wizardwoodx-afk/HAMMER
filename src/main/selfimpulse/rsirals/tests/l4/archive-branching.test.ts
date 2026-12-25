/**
 * Archive spec: immutable variants, parent links, branching from ANY
 * historical version, lineage queries, persistence roundtrip (DGM archive).
 */
import { describe, expect, it } from 'vitest';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { VariantArchive } from '../../src/l4/archive/variant-archive.js';
import { BlobStore, treeDigest } from '../../src/l4/archive/blob-store.js';
import { BlobIntegrityError } from '../../src/l4/errors.js';
import { ArchiveError, VariantNotFoundError } from '../../src/l4/errors.js';
import { ROOT_VARIANT_ID } from '../../src/l4/schemas.js';

async function freshArchive(): Promise<{ archive: VariantArchive; dir: string }> {
  const dir = await mkdtemp(join(tmpdir(), 'l4-arch-'));
  const archive = new VariantArchive({
    dir: join(dir, 'archive'),
    blobDir: join(dir, 'blobs'),
    signingSecret: 'archive-spec-secret-0123456789ab',
  });
  await archive.init();
  return { archive, dir };
}

describe('BlobStore', () => {
  it('stores content-addressed blobs and detects corruption', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'l4-blob-'));
    const store = new BlobStore({ root: join(dir, 'blobs') });
    const h = await store.put('hello world\n');
    expect(await store.get(h)).toBe('hello world\n');
    expect(await store.put('hello world\n')).toBe(h); // idempotent
    // corrupt the blob on disk → integrity failure on next uncached read
    const { writeFile } = await import('node:fs/promises');
    await writeFile(join(dir, 'blobs', h.slice(0, 2), h.slice(2, 4), h), 'tampered\n', 'utf8');
    const cold = new BlobStore({ root: join(dir, 'blobs') });
    await expect(cold.get(h)).rejects.toBeInstanceOf(BlobIntegrityError);
    await expect(cold.get('f'.repeat(64))).rejects.toBeInstanceOf(BlobIntegrityError);
  });

  it('computes stable tree digests over sorted path->hash maps', () => {
    const a = treeDigest({ 'src/b.ts': 'h1', 'src/a.ts': 'h2' });
    const b = treeDigest({ 'src/a.ts': 'h2', 'src/b.ts': 'h1' });
    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(treeDigest({ 'src/a.ts': 'h1' })).not.toBe(a);
  });
});

describe('VariantArchive', () => {
  it('registers an immutable root variant with a tree hash', async () => {
    const { archive } = await freshArchive();
    const root = await archive.registerRoot({
      name: 'base',
      files: { 'src/a.ts': 'export const a = 1;\n' },
    });
    expect(root.id).toBe(ROOT_VARIANT_ID);
    expect(root.parentId).toBe(ROOT_VARIANT_ID);
    expect(root.generation).toBe(0);
    expect(root.treeHash).toBe(treeDigest({ 'src/a.ts': root.fileHashes['src/a.ts']! }));
    await expect(archive.registerRoot({ name: 'again', files: {} })).rejects.toBeInstanceOf(ArchiveError);
  });

  it('branches children with parent links and correct generation depth', async () => {
    const { archive } = await freshArchive();
    await archive.registerRoot({ name: 'base', files: { 'src/a.ts': 'a\n' } });
    const v1 = await archive.insert({
      id: 'v1', name: 'v1', parentId: ROOT_VARIANT_ID, files: { 'src/a.ts': 'a\nexport const b = 2;\n' },
      compositeScore: 0.6, status: 'accepted',
    });
    const v2 = await archive.insert({
      id: 'v2', name: 'v2', parentId: v1.id, files: { 'src/a.ts': 'a\nexport const b = 2;\nexport const c = 3;\n' },
      compositeScore: 0.7, status: 'accepted',
    });
    expect(v1.generation).toBe(1);
    expect(v2.generation).toBe(2);
    const children = await archive.children(ROOT_VARIANT_ID);
    expect(children.map((c) => c.id)).toEqual(['v1']);
  });

  it('branches from ANY historical version, not only the champion', async () => {
    const { archive } = await freshArchive();
    await archive.registerRoot({ name: 'base', files: { 'src/a.ts': 'gen0\n' } });
    await archive.insert({ id: 'v1', name: 'v1', parentId: ROOT_VARIANT_ID, files: { 'src/a.ts': 'gen1\n' }, compositeScore: 0.5, status: 'accepted' });
    await archive.insert({ id: 'v2', name: 'v2', parentId: 'v1', files: { 'src/a.ts': 'gen2-dead-end\n' }, compositeScore: 0.4, status: 'accepted' });
    // escape the dead end: branch from the 1-generation-old v1, not v2
    const escape = await archive.insert({
      id: 'v3', name: 'escape', parentId: 'v1', files: { 'src/a.ts': 'gen1-branch-b\n' }, compositeScore: 0.65, status: 'accepted',
    });
    expect(escape.parentId).toBe('v1');
    expect(escape.generation).toBe(2);
    const materialized = await archive.materialize('v3');
    expect(materialized['src/a.ts']).toBe('gen1-branch-b\n');
  });

  it('dedups unchanged files across branches via the blob store', async () => {
    const { archive } = await freshArchive();
    const shared = 'shared content\n';
    await archive.registerRoot({ name: 'base', files: { 'src/a.ts': shared } });
    const v1 = await archive.insert({ id: 'v1', name: 'v1', parentId: ROOT_VARIANT_ID, files: { 'src/a.ts': shared }, compositeScore: 0.5 });
    expect(v1.fileHashes['src/a.ts']).toBe((await archive.get(ROOT_VARIANT_ID))!.fileHashes['src/a.ts']);
    expect(await archive.blobs.has(v1.fileHashes['src/a.ts']!)).toBe(true);
  });

  it('walks ancestry and rejects missing parents', async () => {
    const { archive } = await freshArchive();
    await archive.registerRoot({ name: 'base', files: { 'src/a.ts': 'a\n' } });
    await archive.insert({ id: 'v1', name: 'v1', parentId: ROOT_VARIANT_ID, files: { 'src/a.ts': 'a1\n' }, compositeScore: 0.5 });
    const ancestry = await archive.ancestry('v1');
    expect(ancestry.map((r) => r.id)).toEqual([ROOT_VARIANT_ID, 'v1']);
    await expect(archive.insert({
      id: 'v2', name: 'v2', parentId: 'ghost', files: { 'src/a.ts': 'x\n' }, compositeScore: 0.5,
    })).rejects.toBeInstanceOf(VariantNotFoundError);
  });

  it('supports query + browse with filters, ordering and pagination', async () => {
    const { archive } = await freshArchive();
    await archive.registerRoot({ name: 'base', files: { 'src/a.ts': 'a\n' } });
    for (let i = 1; i <= 5; i++) {
      await archive.insert({
        id: `v${i}`, name: `variant-${i}`, parentId: ROOT_VARIANT_ID,
        files: { 'src/a.ts': `a${i}\n` }, compositeScore: i / 10, status: i % 2 === 0 ? 'accepted' : 'rejected',
      });
    }
    const accepted = await archive.query({ status: 'accepted', orderBy: 'compositeScore', orderDir: 'desc' });
    expect(accepted.map((r) => r.id)).toEqual(['v4', 'v2', ROOT_VARIANT_ID]);
    const page = await archive.query({ limit: 2, offset: 0, orderBy: 'createdAt', orderDir: 'asc' });
    expect(page.map((r) => r.id)).toEqual([ROOT_VARIANT_ID, 'v1']);
    const searched = await archive.query({ search: 'variant-3' });
    expect(searched.map((r) => r.id)).toEqual(['v3']);
  });

  it('persists and reloads the archive from JSONL + blobs (roundtrip)', async () => {
    const { archive, dir } = await freshArchive();
    await archive.registerRoot({ name: 'base', files: { 'src/a.ts': 'a\n' } });
    await archive.insert({ id: 'v1', name: 'v1', parentId: ROOT_VARIANT_ID, files: { 'src/a.ts': 'a1\n' }, compositeScore: 0.6, status: 'accepted' });

    const reloaded = new VariantArchive({
      dir: join(dir, 'archive'),
      blobDir: join(dir, 'blobs'),
      signingSecret: 'archive-spec-secret-0123456789ab',
    });
    await reloaded.init();
    const v1 = await reloaded.get('v1');
    expect(v1).not.toBeNull();
    expect(v1!.compositeScore).toBe(0.6);
    expect((await reloaded.materialize('v1'))['src/a.ts']).toBe('a1\n');
    const integrity = await reloaded.verifyIntegrity();
    expect(integrity.ok).toBe(true);
    expect(integrity.checked).toBe(2);
  });

  it('records status transitions as append-only revisions', async () => {
    const { archive } = await freshArchive();
    await archive.registerRoot({ name: 'base', files: { 'src/a.ts': 'a\n' } });
    await archive.insert({ id: 'v1', name: 'v1', parentId: ROOT_VARIANT_ID, files: { 'src/a.ts': 'a1\n' }, compositeScore: 0.6 });
    await archive.setStatus('v1', 'rejected', { rejectionReason: 'no improvement' });
    const revisions = await archive.revisions('v1');
    expect(revisions).toHaveLength(2);
    expect(revisions[0]!.status).toBe('proposed');
    expect(revisions[1]!.status).toBe('rejected');
    expect(revisions[1]!.rejectionReason).toBe('no improvement');
    // the earlier revision is untouched (immutable history)
    expect(revisions[0]!.rejectionReason).toBeUndefined();
  });

  it('computes archive stats', async () => {
    const { archive } = await freshArchive();
    await archive.registerRoot({ name: 'base', files: { 'src/a.ts': 'a\n' }, compositeScore: 0.5 });
    await archive.insert({ id: 'v1', name: 'v1', parentId: ROOT_VARIANT_ID, files: { 'src/a.ts': 'a1\n' }, compositeScore: 0.7, status: 'accepted' });
    const stats = await archive.stats();
    expect(stats.total).toBe(2);
    expect(stats.byStatus.accepted).toBe(2);
    expect(stats.maxGeneration).toBe(1);
    expect(stats.bestComposite).toBe(0.7);
  });
});
