/**
 * Zod schemas for all L2 runtime-validated inputs: rollout requests, verifier
 * configs (pluggable registry — Zod-validated per CONVENTIONS), trainer config,
 * replay/curriculum config, export artifacts.
 */
import { z } from 'zod';

// Rollouts -------------------------------------------------------------------

export const RolloutSamplingConfigSchema = z.object({
  temperature: z.number().min(0).max(2),
  topP: z.number().min(0).max(1),
  maxTokensPerTurn: z.number().int().positive().max(200_000),
  timeoutMs: z.number().int().positive(),
  seed: z.number().int().optional(),
});

export const RolloutBudgetSchema = z.object({
  maxTrajectories: z.number().int().positive(),
  maxTokens: z.number().int().positive(),
  maxWallClockMs: z.number().int().positive(),
});

export const SkillConditioningSchema = z.object({
  skills: z.array(z.object({ id: z.string(), name: z.string() }).passthrough()).min(0),
  mode: z.enum(['system-prompt', 'fewshot-prefix']),
  retrievalId: z.string().optional(),
  scores: z.record(z.string(), z.number()).optional(),
});

export const RolloutTaskSchema = z.object({
  id: z.string().min(1),
  prompt: z.string().min(1),
  domain: z.string().min(1),
  difficulty: z.number().min(0).max(1),
  verifierId: z.string().min(1),
  reference: z
    .object({
      code: z.string().optional(),
      tests: z.string().optional(),
      schema: z.unknown().optional(),
      answer: z.string().optional(),
    })
    .optional(),
  metadata: z.record(z.string(), z.unknown()).default({}),
});

export const ChainedTaskPairSchema = z.object({
  chainId: z.string().min(1),
  first: RolloutTaskSchema,
  second: RolloutTaskSchema,
  requiresSkillReuse: z.boolean(),
});

export const RolloutRequestSchema = z
  .object({
    requestId: z.string().min(1),
    groupSize: z.number().int().min(2),
    tasks: z.array(RolloutTaskSchema).min(1),
    chains: z.array(ChainedTaskPairSchema).optional(),
    sampling: RolloutSamplingConfigSchema,
    budget: RolloutBudgetSchema.optional(),
    conditioning: SkillConditioningSchema.optional(),
    maxConcurrency: z.number().int().min(1).max(64),
    policyVersionId: z.string().optional(),
  })
  .refine((r) => r.chains === undefined || r.chains.length > 0, {
    message: 'chains must be non-empty when present',
  });

// Verifier configs -----------------------------------------------------------

const unitTestOptions = z.object({
  /** Runner command; `{code}` and `{tests}` placeholders substituted. */
  runner: z.string().min(1),
  /** Wall-clock limit for the test runner in ms. */
  timeoutMs: z.number().int().positive().default(30_000),
  /** Expect all tests to pass (true) or at least `minPassRate` fraction. */
  requireAllPass: z.boolean().default(true),
  minPassRate: z.number().min(0).max(1).default(1),
  /** Parse "N passed, M failed" style summaries from runner stdout. */
  summaryRegex: z.string().optional(),
});

const schemaOptions = z.object({
  /** JSON Schema (draft 2020-12 subset) the final answer must satisfy. */
  jsonSchema: z.record(z.string(), z.unknown()),
  /** Additional regex constraints the answer must match. */
  regexConstraints: z.array(z.string()).default([]),
  /** Max answer length in chars (constraint verifier). */
  maxAnswerChars: z.number().int().positive().optional(),
  /** Forbidden substrings (e.g. leaked secrets) — iron rule #1 support. */
  forbiddenSubstrings: z.array(z.string()).default([]),
});

const trajectoryFormatOptions = z.object({
  /** Turn count bounds for the trajectory. */
  minTurns: z.number().int().min(1).default(1),
  maxTurns: z.number().int().positive().default(64),
  /** Every tool call must carry valid JSON arguments. */
  requireValidToolJson: z.boolean().default(true),
  /** Alternation policy: assistant turns must precede tool turns. */
  requireSaneAlternation: z.boolean().default(true),
  /** Require a final non-tool assistant answer. */
  requireFinalAnswer: z.boolean().default(true),
  /** Require at least one tool invocation (tool-use tasks). */
  requireToolUse: z.boolean().default(false),
});

const taskSuccessOptions = z.object({
  /** Exact answer match (case-insensitive, whitespace-normalized). */
  exactAnswer: z.string().optional(),
  /** Numeric answer match within tolerance. */
  numericAnswer: z.number().optional(),
  numericTolerance: z.number().min(0).default(1e-6),
  /** Substrings that must appear in the final answer. */
  mustInclude: z.array(z.string()).default([]),
  /** Substrings that must not appear. */
  mustNotInclude: z.array(z.string()).default([]),
});

const constraintOptions = z.object({
  /** Regex patterns the final answer must match (all of them). */
  requiredPatterns: z.array(z.string()).default([]),
  /** Regex patterns the final answer must NOT match. */
  forbiddenPatterns: z.array(z.string()).default([]),
  /** Min/max final-answer length in chars (0 = unbounded min). */
  minLengthChars: z.number().int().min(0).default(0),
  maxLengthChars: z.number().int().positive().optional(),
  /** Require a fenced code artifact in the trajectory. */
  requireCodeFence: z.boolean().default(false),
  /** Min line count of the extracted code artifact. */
  minCodeLines: z.number().int().min(0).optional(),
  /** Match patterns case-sensitively. */
  caseSensitive: z.boolean().default(false),
});

export const VerifierConfigSchema = z.discriminatedUnion('kind', [
  z.object({ id: z.string().min(1), kind: z.literal('unit-test'), options: unitTestOptions, weight: z.number().min(0).max(1).default(1), gating: z.boolean().default(true), enabled: z.boolean().default(true) }),
  z.object({ id: z.string().min(1), kind: z.literal('schema'), options: schemaOptions, weight: z.number().min(0).max(1).default(1), gating: z.boolean().default(false), enabled: z.boolean().default(true) }),
  z.object({ id: z.string().min(1), kind: z.literal('trajectory-format'), options: trajectoryFormatOptions, weight: z.number().min(0).max(1).default(1), gating: z.boolean().default(true), enabled: z.boolean().default(true) }),
  z.object({ id: z.string().min(1), kind: z.literal('task-success'), options: taskSuccessOptions, weight: z.number().min(0).max(1).default(1), gating: z.boolean().default(true), enabled: z.boolean().default(true) }),
  z.object({ id: z.string().min(1), kind: z.literal('constraint'), options: constraintOptions, weight: z.number().min(0).max(1).default(1), gating: z.boolean().default(false), enabled: z.boolean().default(true) }),
]);

// Rewards --------------------------------------------------------------------

export const RewardShaperConfigSchema = z.object({
  /** SAGE Eq.1 skill bonus magnitude b_skill(q²|q¹). Paper uses 1.0 bonus. */
  skillBonusMagnitude: z.number().min(0).max(10).default(1.0),
  /** Penalty for giving up without producing code (iron rule #3). */
  giveUpPenalty: z.number().min(-10).max(0).default(-1.0),
  /** Per-step length penalty λ; R -= λ·steps beyond freeSteps. */
  stepPenalty: z.number().min(0).max(1).default(0.01),
  freeSteps: z.number().int().min(0).default(8),
  /** Weight of the format reward component. */
  formatWeight: z.number().min(0).max(1).default(0.1),
  /** Clamp the final shaped reward into [minReward, maxReward]. */
  minReward: z.number().default(-2),
  maxReward: z.number().default(3),
  /** Require reuse of a chain-precedent skill for the Eq.1 bonus. */
  requireExplicitReuse: z.boolean().default(true),
});

export const RewardSanityConfigSchema = z.object({
  /** Flag when |mean| of a batch exceeds this. */
  maxAbsMeanReward: z.number().min(0).default(2.5),
  /** Flag when reward std collapses (reward-hacking homogeneity). */
  minStdReward: z.number().min(0).default(1e-3),
  /** Flag when >90% of a group gets identical top reward (gaming). */
  identicalTopFraction: z.number().min(0.5).max(1).default(0.9),
  /** Min group size for distribution checks. */
  minGroupSize: z.number().int().min(2).default(4),
});

// Advantage ------------------------------------------------------------------

export const AdvantageConfigSchema = z.object({
  variant: z.enum([
    'grpo',
    'leave-one-out',
    'grpo-std-norm',
    'length-normalized',
    'multi-turn-discounted',
    'multi-turn-trailing',
  ]),
  stdEpsilon: z.number().min(1e-9).default(1e-6),
  discountGamma: z.number().min(0).max(1).default(0.99),
  lengthNormExponent: z.number().min(0).max(2).default(0),
  klCoefficient: z.number().min(0).default(0),
  klEpsilon: z.number().min(1e-9).default(1e-6),
});

// Trainer --------------------------------------------------------------------

export const EarlyStoppingConfigSchema = z.object({
  enabled: z.boolean(),
  patience: z.number().int().min(1),
  minDelta: z.number().min(0),
});

export const ExportConfigSchema = z.object({
  directory: z.string().min(1),
  sftMinReward: z.number().default(0.8),
  dpoMinGap: z.number().min(0).default(0.3),
  rejectionSamplingRounds: z.number().int().min(1).max(8).default(2),
  maxPairsPerEpoch: z.number().int().min(1).default(256),
});

export const CheckpointConfigSchema = z.object({
  directory: z.string().min(1),
  everyNEpochs: z.number().int().min(1),
  keepLast: z.number().int().min(1).default(3),
});

export const TrainingLoopConfigSchema = z.object({
  maxEpochs: z.number().int().min(1),
  groupSize: z.number().int().min(2),
  rolloutsPerEpoch: z.number().int().min(1),
  evalEveryNEpochs: z.number().int().min(1),
  evalTaskIds: z.array(z.string()).default([]),
  advantage: AdvantageConfigSchema,
  ppoClipEpsilon: z.number().min(0.01).max(1).default(0.2),
  ppoClipEpsilonLow: z.number().min(0).optional(),
  valueLossCoefficient: z.number().min(0).default(0.5),
  entropyBonusCoefficient: z.number().min(0).default(0.01),
  targetKl: z.number().min(0).default(0.05),
  earlyStop: EarlyStoppingConfigSchema,
  export: ExportConfigSchema,
  checkpoint: CheckpointConfigSchema,
});

// Replay + curriculum ----------------------------------------------------------

export const ReplayConfigSchema = z.object({
  capacity: z.number().int().positive(),
  alpha: z.number().min(0).max(2).default(0.6),
  betaStart: z.number().min(0).max(1).default(0.4),
  betaAnnealSteps: z.number().int().min(1).default(1000),
  maxAgeEpochs: z.number().int().min(1).default(20),
});

export const CurationFilterSpecSchema = z.object({
  id: z.string().min(1),
  /** Declarative filters the RL layer compiles to predicates. */
  kind: z.enum(['min-reward', 'max-steps', 'exclude-status', 'require-skills', 'advantage-quantile']),
  minReward: z.number().optional(),
  maxSteps: z.number().int().optional(),
  statuses: z.array(z.string()).optional(),
  quantile: z.number().min(0).max(1).optional(),
});

export const CurriculumConfigSchema = z.object({
  bands: z
    .array(z.object({ lower: z.number().min(0).max(1), upper: z.number().min(0).max(1), weight: z.number().min(0) }))
    .min(1),
  frontierTarget: z.number().min(0).max(1).default(0.5),
  frontierWeight: z.number().min(0).default(1.0),
  explorationWeight: z.number().min(0).default(0.1),
  successEmaAlpha: z.number().min(0.01).max(1).default(0.2),
  maxRepeatsPerTask: z.number().int().min(1).default(3),
});

export const EpochMetricsSchema = z.object({
  epoch: z.number().int().min(0),
  meanReward: z.number(),
  stdReward: z.number(),
  successRate: z.number().min(0).max(1),
  skillReuseRate: z.number().min(0).max(1),
  meanSkillBonus: z.number(),
  meanAdvantage: z.number(),
  klDrift: z.number().min(0),
  meanTotalTokens: z.number().min(0),
  hackingFlagCount: z.number().int().min(0),
  dpoPairsExported: z.number().int().min(0),
  sftExamplesExported: z.number().int().min(0),
  trajectoriesConsumed: z.number().int().min(0),
  rewardCurve: z.array(z.object({ step: z.number(), mean: z.number() })),
});

export const DPOPairSchema = z.object({
  pairId: z.string().min(1),
  taskId: z.string().min(1),
  prompt: z.string().min(1),
  chosen: z.array(z.object({ role: z.string(), content: z.string() }).passthrough()),
  rejected: z.array(z.object({ role: z.string(), content: z.string() }).passthrough()),
  chosenReward: z.number(),
  rejectedReward: z.number(),
  referenceLogprobChosen: z.number().optional(),
  referenceLogprobRejected: z.number().optional(),
  source: z.enum(['rejection-sampling', 'group-contrast']),
});

export const SFTExampleSchema = z.object({
  exampleId: z.string().min(1),
  taskId: z.string().min(1),
  turns: z.array(z.object({ role: z.string(), content: z.string() }).passthrough()),
  reward: z.number(),
  skillsUsed: z.array(z.string()),
});

export type RolloutRequestInput = z.input<typeof RolloutRequestSchema>;
export type VerifierConfigInput = z.input<typeof VerifierConfigSchema>;
export type TrainingLoopConfigInput = z.input<typeof TrainingLoopConfigSchema>;
export type CurriculumConfigInput = z.input<typeof CurriculumConfigSchema>;
export type ReplayConfigInput = z.input<typeof ReplayConfigSchema>;

export type RewardShaperConfig = z.output<typeof RewardShaperConfigSchema>;
export type RewardSanityConfig = z.output<typeof RewardSanityConfigSchema>;

export type RewardShaperConfigInput = z.input<typeof RewardShaperConfigSchema>;
export type RewardSanityConfigInput = z.input<typeof RewardSanityConfigSchema>;
