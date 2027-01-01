/** JsonlStore round-trips, tombstones, hooks, rotation/compaction. */
import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, readFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { JsonlStore } from '../../src/infra/persistence/jsonl-store.js';

function tmpDir(): string {
  return mkdtempSync(path.join(tmpdir(), 'rsirals-jsonl-'));
}

interface Rec {
  id: string;
  name: string;
  n: number;
}

describe('JsonlStore', () => {
  it('round-trips put/get/list/count across reopen', async () => {
    const dir = tmpDir();
    const file = path.join(dir, 'a.jsonl');
    const s1 = new JsonlStore<Rec>({ file, fsyncPerAppend: false });
    await s1.put({ id: '1', name: 'alpha', n: 1 });
    await s1.put({ id: '2', name: 'beta', n: 2 });
    await s1.put({ id: '1', name: 'alpha2', n: 3 }); // upsert wins
    await s1.close();
    const s2 = new JsonlStore<Rec>({ file, fsyncPerAppend: false });
    expect(await s2.get('1')).toEqual({ id: '1', name: 'alpha2', n: 3 });
    expect(await s2.get('nope')).toBeNull();
    expect(await s2.count()).toBe(2);
    expect((await s2.list((r) => r.n > 1)).length).toBe(2);
    await s2.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('tombstones deletes and compaction drops them', async () => {
    const dir = tmpDir();
    const file = path.join(dir, 'b.jsonl');
    const s = new JsonlStore<Rec>({ file, fsyncPerAppend: false });
    await s.put({ id: '1', name: 'x', n: 1 });
    await s.put({ id: '2', name: 'y', n: 2 });
    expect(await s.delete('1')).toBe(true);
    expect(await s.delete('1')).toBe(false);
    expect(s.tombstones()).toBe(1);
    expect(await s.count()).toBe(1);
    await s.compact();
    // after compaction, a fresh open sees no tombstone replay
    await s.close();
    const raw = readFileSync(file, 'utf8');
    expect(raw).not.toContain('__tombstone');
    const s2 = new JsonlStore<Rec>({ file, fsyncPerAppend: false });
    expect(await s2.get('2')).toEqual({ id: '2', name: 'y', n: 2 });
    expect(await s2.count()).toBe(1);
    await s2.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('erasure hooks fire and veto works', async () => {
    const dir = tmpDir();
    const events: string[] = [];
    const s = new JsonlStore<Rec>({
      file: path.join(dir, 'c.jsonl'),
      fsyncPerAppend: false,
      hooks: {
        beforeDelete: (id) => {
          if (id === 'veto') return false;
          events.push(`before:${id}`);
          return true;
        },
        afterDelete: (id, reason) => {
          events.push(`after:${id}:${reason}`);
        },
        afterCompact: (records) => {
          events.push(`compact:${records}`);
        },
      },
    });
    await s.put({ id: 'ok', name: 'a', n: 1 });
    await s.put({ id: 'veto', name: 'b', n: 2 });
    expect(await s.erase('veto')).toBe(false);
    expect(await s.erase('ok')).toBe(true);
    expect(await s.delete('ok')).toBe(false); // already gone
    expect(await s.count()).toBe(1);
    await s.compact();
    expect(events).toEqual(['before:ok', 'after:ok:erasure', 'compact:1']);
    await s.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('rotates on rotationBytes and reopens via snapshots', async () => {
    const dir = tmpDir();
    const file = path.join(dir, 'd.jsonl');
    // tiny rotation threshold forces snapshot creation
    const s = new JsonlStore<Rec>({ file, fsyncPerAppend: false, rotationBytes: 10 });
    for (let i = 0; i < 20; i++) {
      await s.put({ id: `r${i}`, name: `row-${i}`, n: i });
    }
    const snaps = readdirSync(dir).filter((f) => f.includes('.snap.'));
    expect(snaps.length).toBeGreaterThan(0);
    await s.close();
    const s2 = new JsonlStore<Rec>({ file, fsyncPerAppend: false });
    expect(await s2.count()).toBe(20);
    expect(await s2.get('r19')).toEqual({ id: 'r19', name: 'row-19', n: 19 });
    expect(existsSync(file)).toBe(true);
    await s2.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('a delete that triggers rotation is not resurrected by the snapshot', async () => {
    const dir = tmpDir();
    const file = path.join(dir, 'g.jsonl');
    // Every append crosses the threshold, so the tombstone append rotates.
    const s = new JsonlStore<Rec>({ file, fsyncPerAppend: false, rotationBytes: 1 });
    await s.put({ id: 'keep', name: 'k', n: 1 });
    await s.put({ id: 'gone', name: 'g', n: 2 });
    expect(await s.delete('gone')).toBe(true);
    await s.close();
    const s2 = new JsonlStore<Rec>({ file, fsyncPerAppend: false });
    expect(await s2.get('gone')).toBeNull();
    expect(await s2.get('keep')).toEqual({ id: 'keep', name: 'k', n: 1 });
    await s2.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('rejects entities without ids and skips torn tail lines', async () => {
    const dir = tmpDir();
    const file = path.join(dir, 'e.jsonl');
    const { writeFileSync } = await import('node:fs');
    writeFileSync(file, '{"id":"1","name":"good","n":1}\n{"id":"2","name":"torn"\n{"id":"3","name":"after-torn","n":3}\n');
    const s = new JsonlStore<Rec>({ file, fsyncPerAppend: false });
    expect(await s.get('1')).toEqual({ id: '1', name: 'good', n: 1 });
    expect(await s.get('3')).toEqual({ id: '3', name: 'after-torn', n: 3 });
    await expect(s.put({ id: '', name: 'bad', n: 0 } as unknown as Rec)).rejects.toThrow();
    await s.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('truncates a torn tail before appending so the next put is not merged into it', async () => {
    const dir = tmpDir();
    const file = path.join(dir, 'f.jsonl');
    const { writeFileSync } = await import('node:fs');
    // A crash left a half-written line with no trailing newline.
    writeFileSync(file, '{"id":"1","name":"kept","n":1}\n{"id":"2","name":"half');
    const s = new JsonlStore<Rec>({ file, fsyncPerAppend: false });
    expect(await s.get('1')).toEqual({ id: '1', name: 'kept', n: 1 });
    await s.put({ id: '3', name: 'after-tail', n: 3 });
    await s.close();
    const s2 = new JsonlStore<Rec>({ file, fsyncPerAppend: false });
    expect(await s2.get('3')).toEqual({ id: '3', name: 'after-tail', n: 3 });
    expect(await s2.get('2')).toBeNull();
    await s2.close();
    rmSync(dir, { recursive: true, force: true });
  });
});
