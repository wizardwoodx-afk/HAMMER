// Zod runtime validation schemas for L3 boundary data (conventions: Zod ^4).

import { z } from 'zod';
import { ValidationError } from './errors.js';

export const ChatMessageSchema = z.object({
  role: z.enum(['user', 'assistant', 'system']),
  content: z.string().min(1),
});

export const RoleSpecSchema = z.object({
  name: z.string().min(1),
  systemPrompt: z.string().min(1),
  maxOutputTokens: z.number().int().positive().max(100_000),
  temperature: z.number().min(0).max(2).optional(),
  canMessage: z.union([z.literal('*'), z.array(z.string().min(1))]),
});

export const PromptTemplateSchema = z.object({
  id: z.string().min(1),
  role: z.string().min(1),
  template: z.string().min(1),
  source: z.enum(['seed', 'mutation', 'crossover']).optional(),
});

export const TeamTopologySchema = z.object({
  kind: z.enum(['star', 'chain', 'debate', 'hierarchical', 'custom']),
  roles: z.array(RoleSpecSchema).min(1),
  edges: z.array(z.object({ from: z.string().min(1), to: z.string().min(1) })),
  answerRoles: z.array(z.string().min(1)).min(1),
  templates: z.array(PromptTemplateSchema).optional(),
});


export const WorkflowGenomeSchema = z.object({
  id: z.string().min(1),
  topology: z.enum(['star', 'chain', 'debate', 'hierarchical', 'custom']),
  roles: z.array(RoleSpecSchema).min(1),
  edges: z.array(z.object({ from: z.string(), to: z.string() })),
  answerRoles: z.array(z.string()).min(1),
  templates: z.array(PromptTemplateSchema).min(1),
  lineage: z.array(z.string()),
  generation: z.number().int().nonnegative(),
});

export const WorkflowEvaluationSchema = z.object({
  genomeId: z.string(),
  score: z.number().min(0).max(1),
  tokensPerTask: z.number().nonnegative(),
  scorePerKiloToken: z.number().nonnegative(),
  taskScores: z.array(z.number().min(0).max(1)),
  evaluatedAt: z.number().int().nonnegative(),
});

export const SearchConfigSchema = z.object({
  generations: z.number().int().min(1).max(1000),
  populationSize: z.number().int().min(2),
  eliteK: z.number().int().min(1),
  tournamentSize: z.number().int().min(2),
  mutationRate: z.number().min(0).max(1),
  crossoverRate: z.number().min(0).max(1),
  baselineEfficiency: z.number().positive(),
  targetEfficiencyRatio: z.tuple([z.number().positive(), z.number().positive()]),
});

export const TeamMessageBudgetSchema = z.object({
  maxMessages: z.number().int().min(1),
  maxRounds: z.number().int().min(1),
  maxTokens: z.number().int().min(1),
});

export const SftExampleSchema = z.object({
  prompt: z.string().min(1),
  completion: z.string().min(1),
  system: z.string().optional(),
  metadata: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])),
});

export const DpoPairSchema = z.object({
  prompt: z.string().min(1),
  chosen: z.string().min(1),
  rejected: z.string().min(1),
  margin: z.number(),
  taskId: z.string().min(1),
  metadata: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])),
});

export const GuidancePackSchema = z.object({
  id: z.string().min(1),
  taskId: z.string().min(1),
  domain: z.string().optional(),
  principles: z.array(z.string().min(1)),
  pitfalls: z.array(z.string()),
  exemplarSketch: z.string(),
  sourceTrajectoryIds: z.array(z.string()),
  tokens: z.number().nonnegative(),
});

export const SkillCandidateSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  instruction: z.string().min(1),
  domain: z.string().optional(),
  clusterSize: z.number().int().positive(),
  evidence: z.object({
    trajectoryIds: z.array(z.string()),
    positiveExample: z.string(),
    negativeCounterExample: z.string().optional(),
    contrastiveRationale: z.string(),
    meanQuality: z.number(),
  }),
});

export const DistillJobOptionsSchema = z.object({
  minImprovement: z.number().min(0),
  maxRetriesPerStage: z.number().int().min(0).max(10),
  sftMinCount: z.number().int().min(0),
  dpoMinCount: z.number().int().min(0),
});

export const SkillKdOptionsSchema = z.object({
  minClusterSize: z.number().int().min(1),
  maxSkills: z.number().int().min(1),
  similarityThreshold: z.number().min(0).max(1),
});

/** Parse or throw typed ValidationError with zod details in context. */
export function parseOrThrow<T>(schema: z.ZodType<T>, value: unknown, what: string): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new ValidationError(`${what} failed schema validation`, {
      issues: result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
    });
  }
  return result.data;
}

