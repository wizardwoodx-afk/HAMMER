/**
 * Skill-library snapshot export/restore round-trip. Regression: restore used
 * to insert a placeholder under a fresh id and then overwrite its id with the
 * snapshot's id, so SkillStore.put threw "not found" and left a half-imported
 * library behind.
 */
import { describe, expect, it } from 'vitest';
import { SkillRegistry } from '../../src/l1/skill-library/registry.js';
import { MemorySkillStore } from '../../src/l1/skill-library/store.js';
import { snapshotLibrary, restoreSnapshot, serializeSnapshot } from '../../src/l1/skill-library/export.js';

describe('skill-library snapshot', () => {
  it('restores a snapshot into an empty registry with the original identity', async () => {
    const source = new SkillRegistry(new MemorySkillStore());
    const created = await source.createManual(
      { name: 'restored-skill', description: 'a restored skill', trigger: 'when restoring' },
      '# Restored body\n\nThis body is long enough to pass validation.',
    );
    const snap = await snapshotLibrary(source);
    expect(snap.skills).toHaveLength(1);
    // Snapshot survives the portable JSON form too.
    const roundTripped = JSON.parse(serializeSnapshot(snap)) as typeof snap;

    const target = new SkillRegistry(new MemorySkillStore());
    const report = await restoreSnapshot(target, roundTripped);
    expect(report.created).toEqual(['restored-skill']);
    expect(report.conflicts).toEqual([]);

    // Identity is preserved and no placeholder skill is left behind.
    const restored = await target.get(created.id);
    expect(restored.metadata.name).toBe('restored-skill');
    expect(await target.count()).toBe(1);
    expect((await target.resolve(created.id)).body).toBe('# Restored body\n\nThis body is long enough to pass validation.');
  });
});
