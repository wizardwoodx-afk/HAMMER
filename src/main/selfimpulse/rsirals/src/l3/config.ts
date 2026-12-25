// L3 configuration: Zod-validated engine config with layered defaults
// (core config conventions; safe defaults for every L3 subsystem).

import { z } from 'zod';
import { ValidationError } from './errors.js';

export const L3BudgetConfigSchema = z.object({
  totalTokens: z.number().int().positive(),
  warningRatio: z.number().min(0).max(1).default(0.8),
});

export const L3MessageBudgetSchema = z.object({
  maxMessages: z.number().int().min(1).default(64),
  maxRounds: z.number().int().min(1).default(4),
  maxTokens: z.number().int().min(1).default(50_000),
});

export const L3SearchConfigSchema = z.object({
  generations: z.number().int().min(1).max(1000).default(5),
  populationSize: z.number().int().min(2).default(8),
  eliteK: z.number().int().min(1).default(2),
  tournamentSize: z.number().int().min(2).default(3),
  mutationRate: z.number().min(0).max(1).default(0.6),
  crossoverRate: z.number().min(0).max(1).default(0.4),
  baselineEfficiency: z.number().positive().default(0.35),
  targetEfficiencyRatio: z.tuple([z.number().positive(), z.number().positive()]).default([1.2, 1.6]),
});

export const L3CurationConfigSchema = z.object({
  dedupeThreshold: z.number().min(0).max(1).default(0.9),
  pairMinMargin: z.number().min(0).max(1).default(0.2),
  tokenBudget: z.number().int().positive().default(200_000),
  pairTokenBudget: z.number().int().positive().default(100_000),
  requireVerifierPass: z.boolean().default(true),
});

export const L3DistillConfigSchema = z.object({
  minImprovement: z.number().min(0).default(0.02),
  maxRetriesPerStage: z.number().int().min(0).max(10).default(2),
  sftMinCount: z.number().int().min(0).default(1),
  dpoMinCount: z.number().int().min(0).default(0),
  dpoMinMargin: z.number().min(0).max(1).default(0.2),
  includeTraceInSft: z.boolean().default(true),
  guidanceMaxPackTokens: z.number().int().positive().default(800),
});

export const L3SkillKdConfigSchema = z.object({
  minClusterSize: z.number().int().min(1).default(1),
  maxSkills: z.number().int().min(1).default(20),
  similarityThreshold: z.number().min(0).max(1).default(0.55),
});

export const L3EngineConfigSchema = z.object({
  budget: L3BudgetConfigSchema,
  messageBudget: L3MessageBudgetSchema,
  baselineTokensPerTask: z.number().positive().default(1000),
  search: L3SearchConfigSchema,
  curation: L3CurationConfigSchema,
  distill: L3DistillConfigSchema,
  skillKd: L3SkillKdConfigSchema,
  episodeStorePath: z.string().optional(),
  outputDir: z.string().default('./artifacts/l3'),
});

export type L3EngineFullConfig = z.infer<typeof L3EngineConfigSchema>;

/** Build a complete L3 config from a partial one (every field defaulted). */
export function buildL3Config(partial: Partial<L3EngineFullConfig> = {}): L3EngineFullConfig {
  const result = L3EngineConfigSchema.safeParse({
    budget: { totalTokens: 1_000_000, ...(partial.budget ?? {}) },
    messageBudget: {},
    search: {},
    curation: {},
    distill: {},
    skillKd: {},
    ...partial,
  });
  if (!result.success) {
    throw new ValidationError('invalid L3 config', {
      issues: result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
    });
  }
  return result.data;
}

/** Translate the full config into the shapes each subsystem consumes. */
export function toSearchConfig(config: L3EngineFullConfig) {
  return {
    generations: config.search.generations,
    populationSize: config.search.populationSize,
    eliteK: config.search.eliteK,
    tournamentSize: config.search.tournamentSize,
    mutationRate: config.search.mutationRate,
    crossoverRate: config.search.crossoverRate,
    baselineEfficiency: config.search.baselineEfficiency,
    targetEfficiencyRatio: config.search.targetEfficiencyRatio,
  } as const;
}

export function toCurationConfig(config: L3EngineFullConfig) {
  return {
    dedupeThreshold: config.curation.dedupeThreshold,
    pairMinMargin: config.curation.pairMinMargin,
    tokenBudget: config.curation.tokenBudget,
    pairTokenBudget: config.curation.pairTokenBudget,
    criteria: { requireVerifierPass: config.curation.requireVerifierPass },
  } as const;
}

export function toDistillJobOptions(config: L3EngineFullConfig) {
  return {
    minImprovement: config.distill.minImprovement,
    maxRetriesPerStage: config.distill.maxRetriesPerStage,
    sftMinCount: config.distill.sftMinCount,
    dpoMinCount: config.distill.dpoMinCount,
  } as const;
}
