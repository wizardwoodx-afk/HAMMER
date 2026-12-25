/**
 * Zod runtime schemas for L4 boundary data: harness variants, archive
 * entries, patch proposals, evaluation reports, gate decisions, checkpoints.
 * Conventions: Zod ^4, strict validation at every module boundary.
 * Implements the DGM variant-record model (arXiv:2505.22954 Fig. 2) adapted
 * to TypeScript source-tree harnesses.
 */
import { z } from 'zod';

/* --------------------------------- variants --------------------------------- */

/** Lifecycle of a harness variant inside the archive. */
export const VariantStatusSchema = z.enum([
  'proposed',
  'evaluating',
  'accepted',
  'rejected',
  'rolled-back',
]);
export type VariantStatus = z.infer<typeof VariantStatusSchema>;

/** Which part of the harness a patch targets. */
export const PatchKindSchema = z.enum(['prompt', 'tool-config', 'workflow', 'code']);
export type PatchKind = z.infer<typeof PatchKindSchema>;

/** One patch applied while producing this variant from its parent. */
export const VariantPatchSchema = z.object({
  id: z.string().min(1),
  kind: PatchKindSchema,
  /** Model/descriptor that produced the patch. */
  proposer: z.string().min(1),
  /** Unified diff text (validated + scope-checked before recording). */
  diff: z.string().max(1_048_576),
  /** Files touched by the diff (parsed from hunk headers). */
  files: z.array(z.string().min(1)).min(1).max(64),
  /** Risk classification at proposal time (drives HITL routing). */
  risk: z.enum(['low', 'medium', 'high', 'critical']),
  /** Rationale the proposer gave (stored for audit + novelty metrics). */
  rationale: z.string().max(8000).default(''),
  createdAt: z.number().int().nonnegative(),
});
export type VariantPatch = z.infer<typeof VariantPatchSchema>;

/** Per-benchmark evaluation summary embedded in the variant metadata. */
export const BenchmarkScoreSchema = z.object({
  benchmarkId: z.string().min(1),
  /** Composite suite score in [0,1]. */
  score: z.number().min(0).max(1),
  passRate: z.number().min(0).max(1),
  /** Suite content hash the variant was evaluated against (frozen pin). */
  suiteHash: z.string().length(64),
  taskCount: z.number().int().positive(),
  evaluatedAt: z.number().int().nonnegative(),
});
export type BenchmarkScore = z.infer<typeof BenchmarkScoreSchema>;

/** Immutable archive record for one harness variant. */
export const VariantRecordSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1).max(200),
  status: VariantStatusSchema,
  /** Parent variant id; the root variant uses 'root'. */
  parentId: z.string().min(1),
  /** Depth from the root variant. */
  generation: z.number().int().nonnegative(),
  /** Patches applied to the parent to produce this variant, in order. */
  patches: z.array(VariantPatchSchema).max(200).default([]),
  /** Content-addressed snapshot: path -> blob hash. */
  fileHashes: z.record(z.string().min(1), z.string().length(64)),
  /** Tree digest (hash over canonical path->hash map). */
  treeHash: z.string().length(64),
  /** Scores per benchmark from the latest accepted evaluation. */
  scores: z.array(BenchmarkScoreSchema).default([]),
  /** Weighted composite score in [0,1] (aggregate over suites). */
  compositeScore: z.number().min(0).max(1),
  /** Free-form metadata: descriptors for novelty, proposer stats, notes. */
  metadata: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).default({}),
  /** Chained lineage hash: sha256(parentChainHash + canonical(record minus chainHash)). */
  chainHash: z.string().length(64),
  /** HMAC signature over chainHash (tamper evidence at rest). */
  signature: z.string().length(64),
  createdAt: z.number().int().nonnegative(),
  /** Set when the variant passed all gates (immutable once accepted). */
  acceptedAt: z.number().int().nonnegative().optional(),
  /** Rejection reason when status is 'rejected' (iron rule #3 audit trail). */
  rejectionReason: z.string().max(4000).optional(),
});
export type VariantRecord = z.infer<typeof VariantRecordSchema>;

/** Root variant sentinel id. */
export const ROOT_VARIANT_ID = 'root' as const;

/* ------------------------------ archive queries ------------------------------ */

export const ArchiveQuerySchema = z.object({
  status: VariantStatusSchema.optional(),
  parentId: z.string().optional(),
  minGeneration: z.number().int().nonnegative().optional(),
  maxGeneration: z.number().int().nonnegative().optional(),
  minCompositeScore: z.number().min(0).max(1).optional(),
  /** Substring match against name or metadata values. */
  search: z.string().max(200).optional(),
  limit: z.number().int().positive().max(10_000).default(100),
  offset: z.number().int().nonnegative().default(0),
  /** Order results by this field. */
  orderBy: z.enum(['createdAt', 'compositeScore', 'generation']).default('createdAt'),
  orderDir: z.enum(['asc', 'desc']).default('desc'),
});
export type ArchiveQuery = z.infer<typeof ArchiveQuerySchema>;

/* --------------------------------- patches --------------------------------- */

/** A validated, scope-checked patch proposal produced by the PatchProposer. */
export const PatchProposalSchema = z.object({
  id: z.string().min(1),
  kind: PatchKindSchema,
  /** Variant the patch was proposed against (the parent). */
  baseVariantId: z.string().min(1),
  proposer: z.string().min(1),
  diff: z.string().max(1_048_576),
  files: z.array(z.string().min(1)).min(1),
  risk: z.enum(['low', 'medium', 'high', 'critical']),
  rationale: z.string().max(8000).default(''),
  /** Validation checks executed before acceptance (dry-run, scope, parse). */
  checks: z.array(z.object({
    name: z.string().min(1),
    passed: z.boolean(),
    message: z.string().max(2000).optional(),
  })).min(1),
  /** sha256Short of the base file content each hunk expects (conflict detection). */
  baseTreeHash: z.string().length(64),
  tokensUsed: z.number().int().nonnegative().default(0),
  createdAt: z.number().int().nonnegative(),
});
export type PatchProposal = z.infer<typeof PatchProposalSchema>;

/* ------------------------------- evaluation -------------------------------- */

/** Result of evaluating one variant against one benchmark suite. */
export const SuiteEvalReportSchema = z.object({
  benchmarkId: z.string().min(1),
  suiteHash: z.string().length(64),
  variantId: z.string().min(1),
  seed: z.number().int().nonnegative(),
  outcomes: z.array(z.object({
    taskId: z.string().min(1),
    success: z.boolean(),
    score: z.number().min(0).max(1),
    durationMs: z.number().int().nonnegative(),
    tokensUsed: z.number().int().nonnegative(),
    detail: z.string().max(4000).optional(),
    warnings: z.array(z.string()).default([]),
  })).min(1),
  stats: z.object({
    passRate: z.number().min(0).max(1),
    meanScore: z.number().min(0).max(1),
    /** Wilson lower bound at confidenceLevel — the conservative gate metric. */
    passRateLowerBound: z.number().min(0).max(1),
    meanTokens: z.number().nonnegative(),
    totalDurationMs: z.number().int().nonnegative(),
    confidenceLevel: z.number().min(0).max(1),
    n: z.number().int().positive(),
  }),
  evaluatedAt: z.number().int().nonnegative(),
});
export type SuiteEvalReport = z.infer<typeof SuiteEvalReportSchema>;

/** Per-benchmark regression delta against the parent's report. */
export const RegressionDeltaSchema = z.object({
  benchmarkId: z.string().min(1),
  parentScore: z.number().min(0).max(1),
  childScore: z.number().min(0).max(1),
  /** child - parent; negative means regression. */
  delta: z.number(),
  regressed: z.boolean(),
});
export type RegressionDelta = z.infer<typeof RegressionDeltaSchema>;

/** Aggregate comparison of a child variant against its parent. */
export const ComparisonReportSchema = z.object({
  variantId: z.string().min(1),
  parentId: z.string().min(1),
  compositeDelta: z.number(),
  childComposite: z.number().min(0).max(1),
  parentComposite: z.number().min(0).max(1),
  perBenchmark: z.array(RegressionDeltaSchema).min(1),
  improved: z.boolean(),
  anyRegression: z.boolean(),
});
export type ComparisonReport = z.infer<typeof ComparisonReportSchema>;

/* ---------------------------------- gates ---------------------------------- */

export const GateDecisionSchema = z.object({
  gate: z.enum(['regression', 'approval']),
  variantId: z.string().min(1),
  passed: z.boolean(),
  /** Machine-auditable reason; recorded immutably on rejection. */
  reason: z.string().max(4000),
  details: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).default({}),
  decidedAt: z.number().int().nonnegative(),
  approvalId: z.string().optional(),
});
export type GateDecision = z.infer<typeof GateDecisionSchema>;

/* ------------------------------- checkpoints -------------------------------- */

export const EvolutionCheckpointSchema = z.object({
  runId: z.string().min(1),
  iteration: z.number().int().nonnegative(),
  /** Iterations completed before the last interruption. */
  completedIterations: z.number().int().nonnegative(),
  /** Budget snapshot for exact resumption. */
  budget: z.object({
    tokensSpent: z.number().int().nonnegative(),
    costCents: z.number().nonnegative(),
    iterationsUsed: z.number().int().nonnegative(),
  }),
  /** Best variant so far (champion). */
  championId: z.string().min(1),
  /** Variants in flight when the run was interrupted (ids only). */
  inFlight: z.array(z.string()).default([]),
  /** RNG state string so resumed runs stay deterministic. */
  rngState: z.string().default(''),
  savedAt: z.number().int().nonnegative(),
});
export type EvolutionCheckpoint = z.infer<typeof EvolutionCheckpointSchema>;

/* ---------------------------------- events ---------------------------------- */

/** Payload shapes for l4.* events on the EventBus (validated pre-publish). */
export const VariantEvaluatedEventSchema = z.object({
  variantId: z.string().min(1),
  benchmarkId: z.string().min(1),
  score: z.number(),
  gatePassed: z.boolean(),
});
export const VariantLifecycleEventSchema = z.object({
  variantId: z.string().min(1),
  parentId: z.string(),
  status: VariantStatusSchema,
  compositeScore: z.number(),
  reason: z.string().optional(),
});
export const EvolutionIterationEventSchema = z.object({
  runId: z.string().min(1),
  iteration: z.number().int().nonnegative(),
  parentVariantId: z.string().min(1),
  childVariantId: z.string().optional(),
  outcome: z.enum(['accepted', 'rejected', 'error', 'budget-exhausted', 'stagnation-escape']),
  detail: z.string().max(2000).default(''),
});
export type VariantEvaluatedEvent = z.infer<typeof VariantEvaluatedEventSchema>;
export type VariantLifecycleEvent = z.infer<typeof VariantLifecycleEventSchema>;
export type EvolutionIterationEvent = z.infer<typeof EvolutionIterationEventSchema>;
