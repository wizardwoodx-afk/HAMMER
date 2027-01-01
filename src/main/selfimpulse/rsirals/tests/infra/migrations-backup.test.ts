/** DocumentStore indexes, Migrator journal semantics, BackupManager snapshot/restore. */
import { describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DocumentStore } from '../../src/infra/persistence/document-store.js';
import { JsonlStore } from '../../src/infra/persistence/jsonl-store.js';
import { Migrator, type Migration } from '../../src/infra/persistence/migrations.js';
import { BackupManager } from '../../src/infra/persistence/backup.js';

describe('DocumentStore', () => {
  interface Doc {
    id: string;
    name: string;
    category: string;
    meta: { owner: string };
  }
  const make = (dir: string) =>
    new DocumentStore<Doc>({
      primary: new JsonlStore<Doc>({ file: path.join(dir, 'docs.jsonl'), fsyncPerAppend: false }),
      indexes: [{ field: 'category' }, { field: 'meta.owner' }],
    });

  it('indexes put/delete and queries exact matches incl. nested fields', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'rsirals-doc-'));
    const s = make(dir);
    await s.put({ id: '1', name: 'a', category: 'tool', meta: { owner: 'ann' } });
    await s.put({ id: '2', name: 'b', category: 'skill', meta: { owner: 'ann' } });
    await s.put({ id: '3', name: 'c', category: 'tool', meta: { owner: 'bob' } });
    expect((await s.query('category', 'tool')).map((d) => d.id).sort()).toEqual(['1', '3']);
    expect((await s.query('meta.owner', 'ann')).map((d) => d.id).sort()).toEqual(['1', '2']);
    // update moves index entries
    await s.put({ id: '1', name: 'a', category: 'skill', meta: { owner: 'ann' } });
    expect((await s.query('category', 'tool')).map((d) => d.id)).toEqual(['3']);
    expect((await s.query('category', 'skill')).map((d) => d.id).sort()).toEqual(['1', '2']);
    // delete cleans up
    await s.delete('2');
    expect(await s.query('category', 'skill').then((r) => r.map((d) => d.id))).toEqual(['1']);
    await s.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('rejects undeclared index fields and enforces no-unique by default', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'rsirals-doc-'));
    const s = make(dir);
    await s.put({ id: '1', name: 'a', category: 'tool', meta: { owner: 'ann' } });
    await expect(s.query('name', 'a')).rejects.toThrow(/no index/);
    // same category on two docs is fine (not unique)
    await s.put({ id: '2', name: 'b', category: 'tool', meta: { owner: 'ann' } });
    expect((await s.query('category', 'tool')).length).toBe(2);
    await s.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('enforces declared unique indexes on put without corrupting state', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'rsirals-doc-'));
    const s = new DocumentStore<Doc>({
      primary: new JsonlStore<Doc>({ file: path.join(dir, 'docs.jsonl'), fsyncPerAppend: false }),
      indexes: [{ field: 'category', unique: true }],
    });
    await s.put({ id: '1', name: 'a', category: 'tool', meta: { owner: 'ann' } });
    await expect(s.put({ id: '2', name: 'b', category: 'tool', meta: { owner: 'bob' } })).rejects.toThrow(/unique index/);
    // the rejected put left the existing document and its index intact
    expect((await s.query('category', 'tool')).map((d) => d.id)).toEqual(['1']);
    expect(await s.get('2')).toBeNull();
    // updating the same document is not a duplicate
    await s.put({ id: '1', name: 'a2', category: 'tool', meta: { owner: 'ann' } });
    expect((await s.query('category', 'tool')).map((d) => d.id)).toEqual(['1']);
    await s.close();
    rmSync(dir, { recursive: true, force: true });
  });
});

describe('Migrator', () => {
  const mig = (v: number, name: string, log: string[]): Migration => ({
    version: v,
    name,
    description: `migration ${v}`,
    up: async (ctx) => {
      log.push(`${name}@${ctx.dataDir}`);
      await ctx.kv.put(`done-${v}`, 'yes');
    },
  });

  it('applies pending migrations once, in order, journaling them', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'rsirals-mig-'));
    const log: string[] = [];
    const m1 = new Migrator({ dataDir: dir, migrations: [mig(2, 'second', log), mig(1, 'first', log)] });
    const ran = await m1.migrate();
    expect(ran.map((r) => r.version)).toEqual([1, 2]);
    expect(log).toEqual(['first@' + dir, 'second@' + dir]);
    expect(m1.appliedVersions()).toEqual([1, 2]);
    expect(m1.pendingVersions()).toEqual([]);
    // rerun: nothing to do
    const ran2 = await m1.migrate();
    expect(ran2).toEqual([]);
    await m1.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('refuses modified applied migrations (checksum pinning)', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'rsirals-mig-'));
    const log: string[] = [];
    const m1 = new Migrator({ dataDir: dir, migrations: [mig(1, 'm', log)] });
    await m1.migrate();
    await m1.close();
    const modified: Migration = { ...mig(1, 'm', log), description: 'changed description' };
    const m2 = new Migrator({ dataDir: dir, migrations: [modified] });
    await expect(m2.migrate()).rejects.toThrow(/changed after being applied/);
    await m2.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('rejects duplicate versions', () => {
    expect(() => new Migrator({ dataDir: '/tmp/x', migrations: [mig(1, 'a', []), mig(1, 'b', [])] })).toThrow(/duplicate/);
  });
});

describe('BackupManager', () => {
  it('snapshots, lists, and restores with checksum verification', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'rsirals-bak-'));
    const nested = path.join(dir, 'l1');
    mkdirSync(nested, { recursive: true });
    writeFileSync(path.join(nested, 'episodes.jsonl'), '{"id":"1"}\n');
    const bak = new BackupManager({ dataDir: dir });
    const snap = await bak.snapshot('snap-1');
    expect(snap.files.map((f) => f.rel)).toEqual(['l1/episodes.jsonl']);
    // mutate live data, then restore
    writeFileSync(path.join(nested, 'episodes.jsonl'), 'corrupted\n');
    const restored = await bak.restore('snap-1');
    expect(restored.restored).toBe(1);
    const { readFileSync } = await import('node:fs');
    expect(readFileSync(path.join(nested, 'episodes.jsonl'), 'utf8')).toBe('{"id":"1"}\n');
    expect((await bak.list()).map((s) => s.id)).toEqual(['snap-1']);
    // corrupting the snapshot breaks restore (checksum verify fails)
    writeFileSync(path.join(snap.dir, 'l1', 'episodes.jsonl'), 'tampered\n');
    await expect(bak.restore('snap-1')).rejects.toThrow(/checksum mismatch|missing/);
    rmSync(dir, { recursive: true, force: true });
  });
});
