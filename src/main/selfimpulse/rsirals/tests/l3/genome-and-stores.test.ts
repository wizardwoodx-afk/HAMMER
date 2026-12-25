// Spec: episode stores + genome seeds/mutation/crossover operators.

import { describe, expect, it } from 'vitest';
import { MemoryEpisodeStore, JsonlEpisodeStore } from '../../src/l3/teams/rollout-recorder.js';
import { seedPopulation, genomeFromTopology, genomeSignature, genomeDepth, matchTemplates } from '../../src/l3/search/genome.js';
import { mutateGenome, crossoverGenomes } from '../../src/l3/search/operators.js';
import { buildChainTopology, buildStarTopology } from '../../src/l3/teams/topology.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newId } from '../../src/l3/base.js';

function episode() {
  return {
    id: newId('ep'), teamId: 't1', taskId: 'task_1', workflowId: 'chain',
    messages: [], outcome: { success: true, score: 0.8 }, tokensSpent: 100, createdAt: Date.now(),
  };
}

describe('episode stores', () => {
  it('MemoryEpisodeStore filters by taskId and workflowId', async () => {
    const store = new MemoryEpisodeStore();
    await store.append({ ...episode(), taskId: 'a' });
    await store.append({ ...episode(), taskId: 'b' });
    expect((await store.query({ taskId: 'a' }))).toHaveLength(1);
    expect((await store.query({ workflowId: 'chain' }))).toHaveLength(2);
    expect((await store.query({ limit: 1 }))).toHaveLength(1);
  });

  it('JsonlEpisodeStore persists and reloads', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'l3ep-'));
    const path = join(dir, 'episodes.jsonl');
    const store = new JsonlEpisodeStore({ path });
    await store.append(episode());
    await store.append(episode());
    const reloaded = new JsonlEpisodeStore({ path });
    expect(reloaded.size()).toBe(2);
    rmSync(dir, { recursive: true, force: true });
  });
});

describe('genome operations', () => {
  it('seedPopulation yields structurally unique genomes', () => {
    const seeds = seedPopulation();
    expect(seeds.length).toBeGreaterThanOrEqual(4);
    const sigs = new Set(seeds.map(genomeSignature));
    expect(sigs.size).toBe(seeds.length);
  });

  it('genomeFromTopology matches templates to roles', () => {
    const g = genomeFromTopology(buildStarTopology());
    for (const r of g.roles) {
      expect(g.templates.some((t) => t.role === r.name)).toBe(true);
    }
  });

  it('matchTemplates backfills missing roles', () => {
    const roles = buildChainTopology().roles;
    const t = matchTemplates(roles, []);
    expect(t).toHaveLength(roles.length);
    expect(t.every((x) => x.template.includes('{task}'))).toBe(true);
  });

  it('mutateGenome changes the genome and tracks lineage', () => {
    const base = genomeFromTopology(buildChainTopology());
    let mutated = base;
    // Deterministic seed sweep: some seeds must produce an actual change.
    let changed = false;
    for (let seed = 0; seed < 50 && !changed; seed++) {
      mutated = mutateGenome(base, { mutationRate: 1.0, seed });
      changed = genomeSignature(mutated) !== genomeSignature(base)
        || mutated.templates.some((t, i) => base.templates[i] && t.template !== base.templates[i].template);
    }
    expect(changed).toBe(true);
    expect(mutated.lineage).toContain(base.id);
    expect(mutated.generation).toBe(base.generation + 1);
  });

  it('mutateGenome with rate 0 keeps templates intact', () => {
    const base = genomeFromTopology(buildChainTopology());
    const m = mutateGenome(base, { mutationRate: 0, seed: 7 });
    expect(m.templates.map((t) => t.template)).toEqual(base.templates.map((t) => t.template));
  });

  it('crossover mixes templates from both parents and bumps generation', () => {
    const a = genomeFromTopology(buildChainTopology(), 2);
    const b = { ...genomeFromTopology(buildChainTopology(), 3), templates: a.templates.map((t) => ({ ...t, template: t.template + ' X' })) };
    const child = crossoverGenomes(a, b, 42);
    expect(child.generation).toBe(4);
    expect(child.lineage).toContain(a.id);
    expect(child.lineage).toContain(b.id);
    expect(child.templates.length).toBe(a.templates.length);
  });

  it('crossover rejects different topologies', () => {
    expect(() => crossoverGenomes(genomeFromTopology(buildChainTopology()), genomeFromTopology(buildStarTopology())))
      .toThrow();
  });

  it('genomeDepth measures the longest path to an answer role', () => {
    expect(genomeDepth(genomeFromTopology(buildChainTopology()))).toBeGreaterThan(0);
    expect(genomeDepth(genomeFromTopology(buildStarTopology()))).toBeGreaterThan(0);
  });
});
