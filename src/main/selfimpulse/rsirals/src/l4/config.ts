/**
 * L4 configuration schema + defaults. Benchmarks and gate thresholds are
 * config-controlled (iron rule: the agent can never loosen its own gates),
 * so every threshold here is loaded from config, not chosen at runtime.
 */
import { z } from 'zod';

export const L4ConfigSchema = z.object({
  /** Parent-selection strategy used at the start of each iteration. */
  parentSelection: z.enum(['greedy', 'ucb', 'novelty']).default('greedy'),
  /** UCB exploration coefficient (UCB1: c = sqrt(2)). */
  ucbExploration: z.number().min(0).max(10).default(1.414),
  /** Novelty-selection neighborhood size (kNN over metadata descriptors). */
  noveltyK: z.number().int().min(1).max(50).default(5),

  /** Archive insertion policy knobs (DGM-style). */
  insertion: z.object({
    /** Minimum composite improvement over the parent to accept. */
    improvementEpsilon: z.number().min(0).max(1).default(0.005),
    /** Minimum descriptor distance to existing variants to count as novel. */
    noveltyThreshold: z.number().min(0).max(1).default(0.25),
    /** Accept when EITHER improvement OR novelty holds. */
    mode: z.enum(['improvement', 'novelty', 'either', 'both']).default('either'),
    maxVariants: z.number().int().positive().default(10_000),
  }).default({ improvementEpsilon: 0.005, noveltyThreshold: 0.25, mode: 'either', maxVariants: 10_000 }),

  /** Regression gate (iron rule #3): thresholds are config-frozen. */
  regressionGate: z.object({
    /** Reject if any gate-enabled suite drops more than this vs parent. */
    maxPerSuiteRegression: z.number().min(0).max(1).default(0.02),
    /** Reject if composite drops more than this vs parent. */
    maxCompositeRegression: z.number().min(0).max(1).default(0.01),
    /** Absolute composite floor — no variant below this is ever accepted. */
    compositeFloor: z.number().min(0).max(1).default(0.3),
    /** Wilson confidence level for pass-rate lower bounds. */
    confidenceLevel: z.number().min(0.9).max(0.999).default(0.95),
    /** Fail the gate when the Wilson lower bound drops by this. */
    maxPassRateLowerBoundDrop: z.number().min(0).max(1).default(0.03),
  }).default({
    maxPerSuiteRegression: 0.02,
    maxCompositeRegression: 0.01,
    compositeFloor: 0.3,
    confidenceLevel: 0.95,
    maxPassRateLowerBoundDrop: 0.03,
  }),

  /** Human-approval gate: risk threshold above which HITL is required. */
  approvalGate: z.object({
    /** Patches at/above this risk require HITL. */
    riskThreshold: z.enum(['low', 'medium', 'high', 'critical']).default('high'),
    /** Auto-expiry for pending approvals (ms). */
    approvalTimeoutMs: z.number().int().positive().default(86_400_000),
    /** Risk weights used by the risk scorer. */
    riskWeights: z.object({
      code: z.number().min(0).max(1).default(0.6),
      prompt: z.number().min(0).max(1).default(0.2),
      'tool-config': z.number().min(0).max(1).default(0.4),
      workflow: z.number().min(0).max(1).default(0.35),
      nearSafetyDirBonus: z.number().min(0).max(1).default(0.3),
      largeDiffBonus: z.number().min(0).max(1).default(0.2),
    }).default({
      code: 0.6, prompt: 0.2, 'tool-config': 0.4, workflow: 0.35,
      nearSafetyDirBonus: 0.3, largeDiffBonus: 0.2,
    }),
  }).default({
    riskThreshold: 'high',
    approvalTimeoutMs: 86_400_000,
    riskWeights: {
      code: 0.6, prompt: 0.2, 'tool-config': 0.4, workflow: 0.35,
      nearSafetyDirBonus: 0.3, largeDiffBonus: 0.2,
    },
  }),

  /** Patching limits: scope + size (validation-time hard limits). */
  patching: z.object({
    maxFilesTouched: z.number().int().min(1).max(1000).default(25),
    maxDiffBytes: z.number().int().positive().default(1_000_000),
    maxAddedLines: z.number().int().positive().default(5000),
    maxRemovedLines: z.number().int().positive().default(5000),
    /** Paths the agent may never touch (in addition to src/safety/ + secrets). */
    extraForbiddenPrefixes: z.array(z.string().min(1)).default([]),
  }).default({
    maxFilesTouched: 25, maxDiffBytes: 1_000_000, maxAddedLines: 5000,
    maxRemovedLines: 5000, extraForbiddenPrefixes: [],
  }),

  /** Evaluation: determinism + budgets per suite run. */
  evaluation: z.object({
    /** Master seed; per-task seeds derive deterministically from it. */
    seed: z.number().int().nonnegative().default(1337),
    confidenceLevel: z.number().min(0.9).max(0.999).default(0.95),
    perTaskTimeoutMs: z.number().int().positive().default(120_000),
    maxTokensPerTask: z.number().int().positive().default(200_000),
    /** Composite weights per benchmark id (missing → equal weight). */
    suiteWeights: z.record(z.string().min(1), z.number().min(0).max(1)).default({}),
  }).default({
    seed: 1337, confidenceLevel: 0.95, perTaskTimeoutMs: 120_000,
    maxTokensPerTask: 200_000, suiteWeights: {},
  }),

  /** Evolution loop budgets + parallelism. */
  evolution: z.object({
    maxIterations: z.number().int().positive().default(200),
    maxTotalTokens: z.number().int().positive().default(50_000_000),
    maxCostCents: z.number().positive().default(100_000),
    parallelEvaluations: z.number().int().min(1).max(64).default(4),
    checkpointEveryIterations: z.number().int().min(1).default(1),
    /** Stagnation: no accepted variant for N iterations triggers escape. */
    stagnationWindow: z.number().int().min(2).default(10),
    /** Escape: branch from an ancestor this many generations back. */
    escapeAncestorDepth: z.number().int().min(1).default(3),
  }).default({
    maxIterations: 200, maxTotalTokens: 50_000_000, maxCostCents: 100_000,
    parallelEvaluations: 4, checkpointEveryIterations: 1, stagnationWindow: 10,
    escapeAncestorDepth: 3,
  }),

  /** Audit signing secret (loaded from env/config; never agent-visible via prompts). */
  signingSecret: z.string().min(16).default('rsirals-dev-signing-secret-change-me'),
});

export type L4Config = z.infer<typeof L4ConfigSchema>;

/** Parse + validate an L4 config, applying defaults. */
export function parseL4Config(input: unknown): L4Config {
  return L4ConfigSchema.parse(input ?? {});
}
