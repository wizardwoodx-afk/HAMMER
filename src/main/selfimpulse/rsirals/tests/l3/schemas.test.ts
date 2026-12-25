// Spec: Zod boundary schemas validate L3 data (conventions) and reject garbage.

import { describe, expect, it } from 'vitest';
import {
  TeamTopologySchema, WorkflowGenomeSchema, SearchConfigSchema, TeamMessageBudgetSchema,
  SftExampleSchema, DpoPairSchema, GuidancePackSchema, SkillCandidateSchema,
  DistillJobOptionsSchema, SkillKdOptionsSchema, parseOrThrow,
} from '../../src/l3/schemas.js';
import { ValidationError } from '../../src/l3/errors.js';
import { genomeFromTopology } from '../../src/l3/search/genome.js';
import { buildChainTopology } from '../../src/l3/teams/topology.js';
import { seedPopulation } from '../../src/l3/search/genome.js';

describe('schema validation', () => {
  it('accepts valid topologies, genomes, budgets, and configs', () => {
    expect(TeamTopologySchema.safeParse(buildChainTopology()).success).toBe(true);
    for (const g of seedPopulation()) {
      expect(WorkflowGenomeSchema.safeParse(g).success).toBe(true);
    }
    expect(TeamMessageBudgetSchema.safeParse({ maxMessages: 10, maxRounds: 3, maxTokens: 1000 }).success).toBe(true);
    expect(SearchConfigSchema.safeParse({
      generations: 2, populationSize: 4, eliteK: 1, tournamentSize: 2, mutationRate: 0.5,
      crossoverRate: 0.5, baselineEfficiency: 0.35, targetEfficiencyRatio: [1.2, 1.6],
    }).success).toBe(true);
  });

  it('rejects invalid data with typed ValidationError from parseOrThrow', () => {
    expect(() => parseOrThrow(TeamMessageBudgetSchema, { maxMessages: 0, maxRounds: 1, maxTokens: 1 }, 'budget'))
      .toThrow(ValidationError);
    expect(() => parseOrThrow(SearchConfigSchema, { generations: 0 }, 'config')).toThrow(ValidationError);
    expect(() => parseOrThrow(TeamTopologySchema, { kind: 'bogus' }, 'topology')).toThrow(ValidationError);
    try {
      parseOrThrow(SearchConfigSchema, { generations: 0 }, 'search config');
      expect.unreachable();
    } catch (err) {
      expect((err as ValidationError).details.issues).toBeTruthy();
    }
  });

  it('validates distillation artifact records', () => {
    expect(SftExampleSchema.safeParse({ prompt: 'p', completion: 'c', metadata: { q: 1 } }).success).toBe(true);
    expect(SftExampleSchema.safeParse({ prompt: '', completion: 'c', metadata: {} }).success).toBe(false);
    expect(DpoPairSchema.safeParse({ prompt: 'p', chosen: 'a', rejected: 'b', margin: 0.5, taskId: 't', metadata: {} }).success).toBe(true);
    expect(GuidancePackSchema.safeParse({
      id: 'g', taskId: 't', principles: ['be precise'], pitfalls: [], exemplarSketch: 's',
      sourceTrajectoryIds: ['x'], tokens: 10,
    }).success).toBe(true);
    expect(SkillCandidateSchema.safeParse({
      id: 's', name: 'n', instruction: 'i', clusterSize: 1,
      evidence: { trajectoryIds: [], positiveExample: 'p', contrastiveRationale: 'r', meanQuality: 0.9 },
    }).success).toBe(true);
    expect(DistillJobOptionsSchema.safeParse({ minImprovement: 0.02, maxRetriesPerStage: 2, sftMinCount: 1, dpoMinCount: 0 }).success).toBe(true);
    expect(SkillKdOptionsSchema.safeParse({ minClusterSize: 1, maxSkills: 10, similarityThreshold: 0.55 }).success).toBe(true);
  });

  it('genome schema requires templates and lineage', () => {
    const g = genomeFromTopology(buildChainTopology());
    expect(WorkflowGenomeSchema.safeParse({ ...g, templates: [] }).success).toBe(false);
    expect(WorkflowGenomeSchema.safeParse(g).success).toBe(true);
  });
});
