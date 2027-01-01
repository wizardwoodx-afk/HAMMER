/** StoreRegistry wiring + erasure-aware purge (locate/purgeSubject/veto). */
import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { StoreRegistry } from '../../src/infra/persistence/registry.js';

describe('StoreRegistry', () => {
  it('wires all layer + safety stores with erasure hooks', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'rsirals-reg-'));
    const erasures: string[] = [];
    const reg = new StoreRegistry({
      dataDir: dir,
      onErasure: async (store, id, reason) => {
        erasures.push(`${store}:${id}:${reason}`);
      },
    });
    await reg.open();
    await reg.episodes.put({ id: 'e1' });
    await reg.skills.put({ id: 'sk1', name: 'my-skill', category: 'tools' });
    await reg.experience.put({ id: 'x1', subjectId: 'user-42' });
    await reg.rollouts.put({ id: 'r1', subjectId: 'user-42' });
    await reg.approvals.put({ id: 'ap1' });
    // document-store index query works
    expect((await reg.skills.query('category', 'tools')).map((s) => s.id)).toEqual(['sk1']);
    // locate finds the subject across stores
    const located = await reg.locate('user-42');
    expect(located.sort()).toEqual(['experience:x1', 'rollouts:r1']);
    // purge sweeps + records erasure hooks
    const purged = await reg.purgeSubject('user-42');
    expect(purged.map((p) => `${p.store}:${p.recordId}`).sort()).toEqual(['experience:x1', 'rollouts:r1']);
    expect(purged.every((p) => p.purged)).toBe(true);
    expect(await reg.experience.get('x1')).toBeNull();
    expect(erasures.sort()).toEqual(['experience:x1:erasure', 'rollouts:r1:erasure']);
    // logs append and read back
    const seq = await reg.logs.reflectionJournal.append({ kind: 'reflection' });
    expect(seq).toBe(0);
    expect((await reg.logs.reflectionJournal.readFrom(0)).map((e) => e.kind)).toEqual(['reflection']);
    expect((await reg.logs.reflectionJournal.verify()).ok).toBe(true);
    await reg.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('onDeleteVeto blocks deletion', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'rsirals-reg-'));
    const reg = new StoreRegistry({
      dataDir: dir,
      onDeleteVeto: (store, id) => store === 'episodes' && id === 'protected',
    });
    await reg.open();
    await reg.episodes.put({ id: 'protected' });
    await reg.episodes.put({ id: 'normal' });
    expect(await reg.episodes.delete('protected')).toBe(false);
    expect(await reg.episodes.delete('normal')).toBe(true);
    expect(await reg.episodes.count()).toBe(1);
    await reg.close();
    rmSync(dir, { recursive: true, force: true });
  });
});
