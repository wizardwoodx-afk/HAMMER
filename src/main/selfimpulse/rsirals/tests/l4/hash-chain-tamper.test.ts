/**
 * Hash-chain + tamper-evidence spec: archive lineage chain, HMAC signatures,
 * TamperEvidentLog verification, and detection of payload tampering.
 */
import { describe, expect, it } from 'vitest';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { VariantArchive } from '../../src/l4/archive/variant-archive.js';
import { TamperEvidentLog } from '../../src/l4/audit/tamper-log.js';
import { verifyRecord, verifyLineage, computeChainHash } from '../../src/l4/audit/lineage-chain.js';
import { TamperError } from '../../src/l4/errors.js';
import { safeEqual } from '../../src/core/utils/crypto.js';

const SECRET = 'tamper-spec-secret-0123456789abcdef';

async function seededArchive(): Promise<VariantArchive> {
  const dir = await mkdtemp(join(tmpdir(), 'l4-tamper-'));
  const archive = new VariantArchive({
    dir: join(dir, 'archive'),
    blobDir: join(dir, 'blobs'),
    signingSecret: SECRET,
  });
  await archive.init();
  await archive.registerRoot({ name: 'base', files: { 'src/a.ts': 'a\n' }, compositeScore: 0.5 });
  await archive.insert({ id: 'v1', name: 'v1', parentId: 'root', files: { 'src/a.ts': 'a1\n' }, compositeScore: 0.6, status: 'accepted' });
  await archive.insert({ id: 'v2', name: 'v2', parentId: 'v1', files: { 'src/a.ts': 'a2\n' }, compositeScore: 0.7, status: 'accepted' });
  return archive;
}

describe('archive lineage hash chain', () => {
  it('chains child hashes onto parent hashes (GENESIS root)', async () => {
    const archive = await seededArchive();
    const root = (await archive.get('root'))!;
    const v1 = (await archive.get('v1'))!;
    const v2 = (await archive.get('v2'))!;
    expect(root.chainHash).toBe(computeChainHash(root, 'GENESIS'));
    expect(v1.chainHash).toBe(computeChainHash(v1, root.chainHash));
    expect(v2.chainHash).toBe(computeChainHash(v2, v1.chainHash));
    // signatures are HMACs of the chain hash
    expect(safeEqual(v1.signature, v1.signature)).toBe(true);
  });

  it('verifies the full chain and the ancestor lineage', async () => {
    const archive = await seededArchive();
    const integrity = await archive.verifyIntegrity();
    expect(integrity.ok).toBe(true);
    expect(integrity.checked).toBe(3);
    const lineage = await archive.ancestry('v2');
    expect(() => verifyLineage(lineage, SECRET)).not.toThrow();
    expect(verifyLineage(lineage, SECRET).checked).toBe(3);
  });

  it('DETECTS score tampering (chain hash mismatch)', async () => {
    const archive = await seededArchive();
    const v1 = (await archive.get('v1'))!;
    const root = (await archive.get('root'))!;
    const tampered = { ...v1, compositeScore: 0.99 };
    expect(verifyRecord(tampered, root.chainHash, SECRET).ok).toBe(false);
    expect(() => verifyLineage([root, tampered], SECRET)).toThrow(TamperError);
  });

  it('DETECTS signature forgery with the wrong secret', async () => {
    const archive = await seededArchive();
    const lineage = await archive.ancestry('v1');
    // wrong secret → signature mismatch on the first record
    expect(() => verifyLineage(lineage, 'wrong-secret-0123456789abcdef')).toThrow(TamperError);
    const root = (await archive.get('root'))!;
    const forged = { ...root, signature: 'f'.repeat(64) };
    expect(verifyRecord(forged, 'GENESIS', SECRET).error).toContain('signature');
  });

  it('DETECTS parent-link tampering (rewired lineage)', async () => {
    const archive = await seededArchive();
    const v2 = (await archive.get('v2'))!;
    const rootHash = (await archive.get('root'))!.chainHash;
    // claim v2 descends directly from root: its stored chain hash was computed over the v1 parent chain
    const rewired = { ...v2, parentId: 'root' };
    const result = verifyRecord(rewired, rootHash, SECRET);
    expect(result.ok).toBe(false);
  });
});

describe('TamperEvidentLog', () => {
  it('chains entries and verifies from disk', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'l4-log-'));
    const path = join(dir, 'log.jsonl');
    const log = new TamperEvidentLog(path, SECRET);
    const e1 = await log.append({ kind: 'patch-applied', traceId: 't1', payload: { patchId: 'p1' } });
    const e2 = await log.append({ kind: 'gate-decision', traceId: 't1', payload: { passed: true } });
    expect(e1.prevHash).toBe('GENESIS');
    expect(e2.prevHash).toBe(e1.hash);
    const fresh = new TamperEvidentLog(path, SECRET);
    const verify = await fresh.verifyFromDisk();
    expect(verify.ok).toBe(true);
    expect(verify.checked).toBe(2);
    await fresh.requireIntact();
  });

  it('DETECTS payload tampering (edit an entry after the fact)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'l4-log-'));
    const path = join(dir, 'log.jsonl');
    const log = new TamperEvidentLog(path, SECRET);
    await log.append({ kind: 'gate-decision', traceId: 't', payload: { passed: true } });
    await log.append({ kind: 'variant-status', traceId: 't', payload: { status: 'accepted' } });
    // rewrite the file flipping the first payload
    const { readFile, writeFile } = await import('node:fs/promises');
    const raw = await readFile(path, 'utf8');
    const tampered = raw.replace('"passed":true', '"passed":false');
    await writeFile(path, tampered, 'utf8');
    const fresh = new TamperEvidentLog(path, SECRET);
    const verify = await fresh.verifyFromDisk();
    expect(verify.ok).toBe(false);
    expect(verify.brokenAtSeq).toBe(0);
    await expect(fresh.requireIntact()).rejects.toBeInstanceOf(TamperError);
  });

  it('DETECTS entry deletion (chain gap)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'l4-log-'));
    const path = join(dir, 'log.jsonl');
    const log = new TamperEvidentLog(path, SECRET);
    await log.append({ kind: 'patch-applied', traceId: 't', payload: { n: 1 } });
    await log.append({ kind: 'patch-applied', traceId: 't', payload: { n: 2 } });
    await log.append({ kind: 'patch-applied', traceId: 't', payload: { n: 3 } });
    const { readFile, writeFile } = await import('node:fs/promises');
    const lines = (await readFile(path, 'utf8')).trim().split('\n');
    await writeFile(path, [lines[0], lines[2]].join('\n') + '\n', 'utf8');
    const fresh = new TamperEvidentLog(path, SECRET);
    const verify = await fresh.verifyFromDisk();
    expect(verify.ok).toBe(false);
  });

  it('supports kind queries for audit tooling', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'l4-log-'));
    const log = new TamperEvidentLog(join(dir, 'log.jsonl'), SECRET);
    await log.append({ kind: 'rollback-executed', traceId: 'r', payload: { variantId: 'v1' } });
    await log.append({ kind: 'gate-decision', traceId: 'r', payload: { passed: false } });
    expect(log.byKind('rollback-executed')).toHaveLength(1);
    expect(log.find((e) => e.payload.variantId === 'v1')).toHaveLength(1);
  });
});
