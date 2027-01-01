/** EmbeddedDb: B-tree ops, WAL recovery, corrupt-tail handling, checkpoints. */
import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { BTree, EmbeddedDb, EmbeddedStore } from '../../src/infra/persistence/embedded-db.js';

describe('BTree', () => {
  it('handles insert/search/delete over sorted and random keys', () => {
    const t = new BTree();
    for (let i = 0; i < 1000; i++) {
      const k = (i * 7919) % 1000; // pseudo-random permutation of all 1000 keys
      t.put(`k${k.toString().padStart(4, '0')}`, JSON.stringify({ i }));
    }
    expect(t.count()).toBe(1000);
    for (let i = 0; i < 1000; i++) {
      const key = `k${i.toString().padStart(4, '0')}`;
      expect(t.get(key)).not.toBeUndefined();
    }
    expect(t.get('k9999')).toBeUndefined();
    // overwrite
    t.put('k0001', JSON.stringify({ updated: true }));
    expect(JSON.parse(t.get('k0001')!)).toEqual({ updated: true });
    // delete half
    for (let i = 0; i < 1000; i += 2) t.delete(`k${i.toString().padStart(4, '0')}`);
    expect(t.count()).toBe(500);
    expect(t.get('k0000')).toBeUndefined();
    expect(t.get('k0001')).not.toBeUndefined();
    // entries are ordered
    const keys = [...t.entries()].map(([k]) => k);
    expect(keys).toEqual([...keys].sort());
  });

  it('serializes and deserializes losslessly', () => {
    const t = new BTree();
    for (let i = 0; i < 300; i++) t.put(`key-${i}`, JSON.stringify(i * 2));
    const image = t.serialize();
    const t2 = BTree.deserialize(image);
    expect(t2.count()).toBe(300);
    expect(t2.get('key-299')).toBe('598');
  });
});

describe('EmbeddedDb', () => {
  it('put/get/delete/scan with WAL replay on reopen (no checkpoint)', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'rsirals-db-'));
    const file = path.join(dir, 'data.rdb');
    const db1 = new EmbeddedDb({ file, fsyncPerAppend: false });
    for (let i = 0; i < 200; i++) await db1.put(`row:${i.toString().padStart(3, '0')}`, { i, v: `v${i}` });
    await db1.delete('row:005');
    await db1.close(); // no checkpoint: everything lives in the WAL

    const db2 = new EmbeddedDb({ file });
    expect(db2.get('row:007')).toEqual({ i: 7, v: 'v7' });
    expect(db2.get('row:005')).toBeUndefined();
    expect(db2.scan().length).toBe(199);
    expect(db2.stats.recoveredFrames).toBe(201); // 200 puts + 1 delete replayed
    const scan = db2.scan('row:010', 'row:013');
    expect(scan.map((r) => r.key)).toEqual(['row:010', 'row:011', 'row:012']);
    await db2.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('checkpoints rewrite the data file and truncate the WAL', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'rsirals-db-'));
    const file = path.join(dir, 'data.rdb');
    const db = new EmbeddedDb({ file, fsyncPerAppend: false });
    await db.put('a', { x: 1 });
    await db.put('b', { x: 2 });
    await db.checkpoint();
    expect(db.stats.checkpoints).toBe(1);
    const wal = readFileSync(`${file}.wal`, 'utf8').trim();
    expect(wal).toBe('');
    await db.put('c', { x: 3 });
    await db.close();
    const db2 = new EmbeddedDb({ file });
    expect(db2.get('a')).toEqual({ x: 1 });
    expect(db2.get('c')).toEqual({ x: 3 });
    expect(db2.stats.checkpoints).toBe(0); // data file already contains a-c? no: c in WAL
    await db2.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('drops corrupt WAL tails and refuses bad magic', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'rsirals-db-'));
    const file = path.join(dir, 'data.rdb');
    const db = new EmbeddedDb({ file, fsyncPerAppend: false });
    await db.put('k', { ok: true });
    await db.close();
    appendFileSync(`${file}.wal`, '{"kind":"put","key":"bad","value":"[1]"}\n'); // valid frame, no checksum → dropped
    const db2 = new EmbeddedDb({ file });
    expect(db2.get('k')).toEqual({ ok: true });
    expect(db2.get('bad')).toBeUndefined();
    await db2.close();
    // corrupt magic
    writeFileSync(file, 'XXXXX\ngarbage');
    expect(() => new EmbeddedDb({ file }).stats).not.toThrow();
    const db3 = new EmbeddedDb({ file });
    await expect(db3.open()).rejects.toThrow();
    rmSync(dir, { recursive: true, force: true });
  });

  it('truncates a corrupt WAL tail before appending so later writes survive restart', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'rsirals-db-'));
    const file = path.join(dir, 'data.rdb');
    const db = new EmbeddedDb({ file, fsyncPerAppend: false });
    await db.put('before', { ok: 1 });
    await db.close();
    // Torn frame with no terminating newline (crash mid-append).
    appendFileSync(`${file}.wal`, '{"kind":"put","key":"bad","value":"[1]"');
    const db2 = new EmbeddedDb({ file });
    expect(db2.get('before')).toEqual({ ok: 1 });
    await db2.put('after', { ok: 2 }); // must land at the last good offset
    await db2.close();
    const db3 = new EmbeddedDb({ file });
    expect(db3.get('after')).toEqual({ ok: 2 });
    expect(db3.get('before')).toEqual({ ok: 1 });
    // The dropped tail is quarantined, not deleted.
    expect(readFileSync(`${file}.wal.corrupt`, 'utf8')).toContain('"bad"');
    await db3.close();
    rmSync(dir, { recursive: true, force: true });
  });
});

describe('EmbeddedStore', () => {
  it('namespaces collections and lists within them', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'rsirals-es-'));
    const db = new EmbeddedDb({ file: path.join(dir, 'd.rdb'), fsyncPerAppend: false });
    const users = new EmbeddedStore<{ id: string; name: string }>(db, 'users');
    const posts = new EmbeddedStore<{ id: string; title: string }>(db, 'posts');
    await users.put({ id: 'u1', name: 'ann' });
    await users.put({ id: 'u2', name: 'bob' });
    await posts.put({ id: 'u1', title: 'collision-but-namespaced' });
    expect((await users.list()).length).toBe(2);
    expect(await users.get('u1')).toEqual({ id: 'u1', name: 'ann' });
    expect((await posts.list())[0]).toEqual({ id: 'u1', title: 'collision-but-namespaced' });
    expect(await users.delete('u2')).toBe(true);
    expect(await users.count()).toBe(1);
    await db.close();
    rmSync(dir, { recursive: true, force: true });
  });
});
