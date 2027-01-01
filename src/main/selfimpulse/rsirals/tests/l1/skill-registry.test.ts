/**
 * Tests for the SkillRegistry: creation, validation, versioning with
 * optimistic concurrency, status transitions, BM25 index maintenance.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { SkillRegistry, candidateBody, clampUnit } from '../../src/l1/skill-library/registry.js';
import {
  MemorySkillStore,
  JsonlSkillStore,
} from '../../src/l1/skill-library/store.js';
import { SkillNotFoundError, SkillValidationFailedError, SkillVersionConflictError } from '../../src/l1/errors.js';
import { SkillCandidateSchema } from '../../src/l1/schemas/reflection.js';
import { candidateJson, FakeEmbeddingProvider } from './fakes.js';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

function candidate(overrides: Record<string, unknown> = {}) {
  const parsed = SkillCandidateSchema.safeParse(candidateJson(overrides));
  if (!parsed.success) throw new Error(parsed.error.message);
  return parsed.data;
}

describe('SkillRegistry', () => {
  let registry: SkillRegistry;
  beforeEach(() => {
    registry = new SkillRegistry(new MemorySkillStore());
  });

  it('creates a draft skill from a candidate with a markdown body', async () => {
    const entry = await registry.createFromCandidate(candidate(), ['ep_1', 'ep_2']);
    expect(entry.status).toBe('draft');
    expect(entry.version).toBe(1);
    expect(entry.metadata.origin).toBe('extraction');
    expect(entry.versions[0].evidenceEpisodes).toEqual(['ep_1', 'ep_2']);
    const body = entry.versions[0].body;
    expect(body).toContain('# Skill: retry-http-with-backoff');
    expect(body).toContain('## Trigger');
    expect(body).toContain('## Procedure');
    expect(candidateBody(candidate())).toContain('## Tags');
  });

  it('enforces name uniqueness', async () => {
    await registry.createFromCandidate(candidate(), []);
    await expect(registry.createFromCandidate(candidate(), [])).rejects.toBeInstanceOf(
      SkillValidationFailedError,
    );
  });

  it('resolves the active body', async () => {
    const entry = await registry.createFromCandidate(candidate(), []);
    const resolved = await registry.resolve(entry.id);
    expect(resolved.body).toContain('## Procedure');
    expect(resolved.activeVersion).toBe(1);
  });

  it('throws SkillNotFoundError for unknown ids', async () => {
    await expect(registry.resolve('skill_missing')).rejects.toBeInstanceOf(SkillNotFoundError);
  });

  it('adds versions with optimistic concurrency and digest no-ops', async () => {
    const entry = await registry.createFromCandidate(candidate(), []);
    const updated = await registry.addVersion(
      entry.id,
      entry.versions[0].body + '\n\nExtra step 5.',
      'added step',
      ['ep_3'],
      entry.version,
    );
    expect(updated.version).toBe(2);
    expect(updated.versions).toHaveLength(2);
    expect(updated.versions[1].changelog).toBe('added step');
    await expect(
      registry.addVersion(entry.id, 'another body entirely for v3', 'c', [], 1),
    ).rejects.toBeInstanceOf(SkillVersionConflictError);
    // identical body → no-op
    const same = await registry.addVersion(
      entry.id,
      updated.versions[updated.versions.length - 1].body,
      'no change',
      [],
      updated.version,
    );
    expect(same.version).toBe(2);
  });

  it('prunes versions beyond maxVersionsPerSkill', async () => {
    const reg = new SkillRegistry(new MemorySkillStore(), undefined, { maxVersionsPerSkill: 3 });
    const entry = await reg.createFromCandidate(candidate(), []);
    let current = entry;
    for (let i = 0; i < 5; i++) {
      current = await reg.addVersion(entry.id, `body version ${i} ${'x'.repeat(30)}`, 'iter', [], current.version);
    }
    expect(current.versions.length).toBe(3);
    expect(current.versions[current.versions.length - 1].body).toContain('body version 4');
  });

  it('transitions status with guard rules', async () => {
    const entry = await registry.createFromCandidate(candidate(), []);
    const active = await registry.setStatus(entry.id, 'active');
    expect(active.status).toBe('active');
    await expect(registry.setStatus(entry.id, 'deprecated')).rejects.toBeInstanceOf(
      SkillValidationFailedError,
    );
    const dep = await registry.setStatus(entry.id, 'deprecated', 'skill_replacement');
    expect(dep.status).toBe('deprecated');
    expect(dep.supersededBy).toBe('skill_replacement');
    const back = await registry.setStatus(entry.id, 'active');
    expect(back.supersededBy).toBeUndefined();
  });

  it('auto-embeds when an embedding provider is wired', async () => {
    const reg = new SkillRegistry(new MemorySkillStore(), new FakeEmbeddingProvider() as never);
    const entry = await reg.createFromCandidate(candidate(), []);
    expect(entry.embedding.length).toBe(64);
    const v2 = await reg.addVersion(entry.id, entry.versions[0].body + ' revised', 'c', [], entry.version);
    expect(v2.embedding.length).toBe(64);
  });

  it('notifies change listeners', async () => {
    const changes: string[] = [];
    registry.onChange((c) => changes.push(c.type));
    const entry = await registry.createFromCandidate(candidate(), []);
    await registry.setStatus(entry.id, 'active');
    expect(changes).toEqual(['created', 'status']);
  });

  it('deletes skills and removes them from the index', async () => {
    const entry = await registry.createFromCandidate(candidate(), []);
    expect(registry.lexicalIndex().has(entry.id)).toBe(true);
    await registry.delete(entry.id);
    expect(registry.lexicalIndex().has(entry.id)).toBe(false);
    expect(await registry.count()).toBe(0);
  });

  it('listActive filters deprecated and merged skills', async () => {
    const a = await registry.createFromCandidate(candidate(), []);
    const b = await registry.createFromCandidate(candidate({ name: 'second-skill' }), []);
    await registry.setStatus(b.id, 'deprecated', a.id);
    const active = await registry.listActive();
    expect(active.map((e) => e.id)).toEqual([a.id]);
  });

  it('enforces library capacity', async () => {
    const reg = new SkillRegistry(new MemorySkillStore(), undefined, { maxSkills: 1 });
    await reg.createFromCandidate(candidate(), []);
    await expect(reg.createFromCandidate(candidate({ name: 'overflow-skill' }), [])).rejects.toThrow(
      /library full/,
    );
  });

  it('creates manual skills as active', async () => {
    const entry = await registry.createManual(
      {
        name: 'manual-skill',
        description: 'A manually authored skill.',
        trigger: 'When a human says so',
        tags: ['manual'],
        subskillIds: [],
        mergedFrom: [],
        isMeta: false,
      },
      '# Manual skill\n\nDo the thing carefully.',
    );
    expect(entry.status).toBe('active');
    expect(entry.metadata.origin).toBe('manual');
    expect(clampUnit(2)).toBe(1);
  });

  it('persists through the JSONL store across instances', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'l1-skills-'));
    try {
      const path = join(dir, 'skills.jsonl');
      const r1 = new SkillRegistry(new JsonlSkillStore(path));
      const entry = await r1.createFromCandidate(candidate(), ['ep_9']);
      const r2 = new SkillRegistry(new JsonlSkillStore(path));
      const loaded = await r2.get(entry.id);
      expect(loaded.metadata.name).toBe('retry-http-with-backoff');
      expect(loaded.versions[0].evidenceEpisodes).toEqual(['ep_9']);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
