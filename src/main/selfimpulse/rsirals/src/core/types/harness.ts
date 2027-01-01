/**
 * HarnessVariant types (L4 evolution).
 * A HarnessVariant is a candidate modification of the agent's harness
 * (prompt template, toolset, sampling params, retrieval settings). L4
 * mutates, evaluates and promotes variants through benchmark gates.
 */
import { z } from 'zod';

/** Individual harness mutation kinds. */
export const MutationKindSchema = z.enum([
  'prompt-edit',
  'toolset-add',
  'toolset-remove',
  'sampling-change',
  'retrieval-tune',
  'step-budget',
  'guardrail-tighten',
]);
export type MutationKind = z.infer<typeof MutationKindSchema>;

/** One applied mutation. */
export const MutationSchema = z.object({
  kind: MutationKindSchema,
  /** Human-readable description of the change. */
  description: z.string().min(1).max(2000),
  /** Target section of the harness. */
  target: z.string().min(1).max(200),
  /** Structured diff payload (L4 renders/validates via core utils diff). */
  diffRef: z.string().optional(),
  appliedAt: z.number().int().nonnegative(),
});
export type Mutation = z.infer<typeof MutationSchema>;

/** Lifecycle of a variant. */
export const VariantStatusSchema = z.enum(['proposed', 'evaluating', 'promoted', 'rejected', 'archived']);
export type VariantStatus = z.infer<typeof VariantStatusSchema>;

export const HarnessVariantSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1).max(200),
  status: VariantStatusSchema,
  /** Parent variant this mutated from (root = 'root'). */
  parentId: z.string().min(1),
  /** Generation depth from root. */
  generation: z.number().int().nonnegative(),
  /** Snapshot of the harness config under this variant. */
  harness: z.object({
    /** System prompt template (with {{skill}} / {{observation}} slots). */
    systemTemplate: z.string().max(64_000),
    /** Allowed tool names, ordered. */
    toolset: z.array(z.string()).max(64),
    sampling: z.object({
      temperature: z.number().min(0).max(2),
      topP: z.number().min(0).max(1).default(1),
      maxTokens: z.number().int().positive(),
    }),
    retrieval: z.object({
      topK: z.number().int().min(0).max(50),
      threshold: z.number().min(0).max(1),
    }),
    maxSteps: z.number().int().positive(),
  }),
  mutations: z.array(MutationSchema).max(100).default([]),
  /** Evaluation summary; filled when status leaves 'evaluating'. */
  evaluation: z.object({
    benchmarkIds: z.array(z.string()).default([]),
    meanScore: z.number().optional(),
    passRate: z.number().min(0).max(1).optional(),
    gatePassed: z.boolean().optional(),
    evaluatedAt: z.number().int().nonnegative().optional(),
  }).prefault({}),
  createdAt: z.number().int().nonnegative(),
});
export type HarnessVariant = z.infer<typeof HarnessVariantSchema>;
