/**
 * Layered configuration schemas for RSIRALS.
 * Four layers of improvement (SAGE arXiv:2512.17102):
 *   L1 reflection + skill library
 *   L2 RL training loop (rollouts, rewards, GRPO)
 *   L3 multi-agent rollouts + trajectory curation + distillation
 *   L4 harness evolution (variant archive, benchmark gates)
 * Plus shared runtime config (model clients, stores, safety, telemetry).
 */
import { z } from 'zod';

/* ------------------------------ primitives ------------------------------ */

export const NonEmptyString = z.string().min(1);
export const PortNumber = z.number().int().min(1).max(65535);
export const Ratio = z.number().min(0).max(1);
export const PositiveInt = z.number().int().positive();

export const LogLevelSchema = z.enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal']);
export const StoreBackendSchema = z.enum(['jsonl', 'sqlite-file']);

/* ------------------------------ L1: reflection ------------------------------ */

export const L1ConfigSchema = z.object({
  /** Max reflections kept in the hot buffer. */
  reflectionBuffer: PositiveInt.default(256),
  /** Min episode return before a reflection is attempted. */
  minReturnForReflection: z.number().default(0),
  /** Skill library settings. */
  skillLibrary: z.object({
    /** Max entries before eviction of lowest-utility skills. */
    maxEntries: PositiveInt.default(500),
    /** Utility half-life in episodes (decay for skill scoring). */
    utilityHalfLifeEpisodes: PositiveInt.default(100),
    /** Min utility to keep a skill from eviction review. */
    minUtility: Ratio.default(0.15),
    /** Retrieval: number of skills injected into context. */
    retrievalTopK: PositiveInt.default(5),
    /** Retrieval similarity floor. */
    retrievalThreshold: Ratio.default(0.55),
    /** Min observations before a candidate skill can be promoted. */
    promotionMinObservations: PositiveInt.default(3),
  }).prefault({}),
});
export type L1Config = z.infer<typeof L1ConfigSchema>;

/* ------------------------------ L2: RL training ------------------------------ */

export const L2ConfigSchema = z.object({
  /** Group size for GRPO (rollouts per prompt). */
  rolloutGroupSize: PositiveInt.default(8),
  /** Max steps per episode. */
  maxEpisodeSteps: PositiveInt.default(40),
  /** Reward shaping. */
  reward: z.object({
    /** Task-success weight (SAGE Eq.1 skill-integrated reward). */
    successWeight: Ratio.default(0.6),
    /** Skill-use weight. */
    skillWeight: Ratio.default(0.15),
    /** Verifier weight. */
    verifierWeight: Ratio.default(0.25),
    /** Length penalty coefficient. */
    lengthPenalty: z.number().min(0).max(10).default(0.01),
    /** Discount for shaped per-step rewards. */
    gamma: Ratio.default(0.99),
  }).prefault({}),
  /** GRPO optimizer. */
  grpo: z.object({
    learningRate: z.number().positive().max(1).default(1e-5),
    /** KL penalty against the reference policy. */
    klCoefficient: z.number().min(0).max(10).default(0.05),
    /** PPO-style clip range. */
    clipRange: Ratio.default(0.2),
    /** Max policy versions kept. */
    maxPolicyVersions: PositiveInt.default(20),
    /** Promotion requires beating the incumbent by this margin. */
    promotionMargin: Ratio.default(0.02),
  }).prefault({}),
  /** Rollout concurrency. */
  concurrency: PositiveInt.default(4),
});
export type L2Config = z.infer<typeof L2ConfigSchema>;

/* ------------------------------ L3: distillation ------------------------------ */

export const L3ConfigSchema = z.object({
  /** Trajectory curation. */
  curation: z.object({
    /** Min score percentile to keep a trajectory. */
    minPercentile: Ratio.default(0.7),
    /** Deduplicate near-identical trajectories by this similarity ceiling. */
    dedupSimilarity: Ratio.default(0.92),
    /** Max curated trajectories per training round. */
    maxPerRound: PositiveInt.default(2000),
  }).prefault({}),
  /** Distillation jobs. */
  distillation: z.object({
    /** Max concurrent jobs. */
    maxConcurrentJobs: PositiveInt.default(2),
    /** Teacher model id (must match a configured model client). */
    teacherModel: NonEmptyString.default('primary'),
    /** Temperature for teacher sampling. */
    teacherTemperature: z.number().min(0).max(2).default(0.7),
    /** Job timeout in ms. */
    jobTimeoutMs: PositiveInt.default(3_600_000),
  }).prefault({}),
});
export type L3Config = z.infer<typeof L3ConfigSchema>;

/* ------------------------------ L4: harness evolution ------------------------------ */

export const L4ConfigSchema = z.object({
  /** Variant archive. */
  archive: z.object({
    maxVariants: PositiveInt.default(50),
    /** Parent selection: fraction of top variants eligible as parents. */
    parentPoolFraction: Ratio.default(0.3),
    /** Mutation budget per generation. */
    mutationsPerGeneration: PositiveInt.default(3),
  }).prefault({}),
  /** Benchmark gates. */
  benchmark: z.object({
    /** Required pass rate to promote a variant. */
    promotionPassRate: Ratio.default(0.9),
    /** Benchmarks evaluated per gate. */
    gateBenchmarks: z.array(NonEmptyString).min(1).default(['core-suite']),
    /** Confidence level for gate statistics. */
    confidenceLevel: Ratio.default(0.95),
    /** Rollouts per benchmark per variant. */
    rolloutsPerBenchmark: PositiveInt.default(20),
  }).prefault({}),
});
export type L4Config = z.infer<typeof L4ConfigSchema>;

/* ------------------------------ runtime ------------------------------ */

export const ModelClientConfigSchema = z.object({
  /** Client id used in config references ('primary', 'teacher', ...). */
  id: NonEmptyString,
  /** Provider adapter kind (implemented in infra, ported here). */
  provider: z.enum(['anthropic', 'openai', 'google', 'mistral', 'local']),
  /** Model name for the provider API. */
  model: NonEmptyString,
  /** Sampling temperature. */
  temperature: z.number().min(0).max(2).default(1.0),
  /** Max tokens per completion. */
  maxTokens: PositiveInt.default(8192),
  /** Request timeout ms. */
  timeoutMs: PositiveInt.default(120_000),
  /** Retry attempts for transient failures. */
  maxRetries: PositiveInt.default(5),
  /** Token bucket: requests per second sustained. */
  ratePerSecond: z.number().positive().default(2),
  /** Token bucket burst. */
  rateBurst: z.number().positive().default(10),
  /** Env var name holding the API key (never the key itself). */
  apiKeyEnvVar: NonEmptyString.default('RSIRALS_API_KEY'),
});
export type ModelClientConfig = z.infer<typeof ModelClientConfigSchema>;

export const StoreConfigSchema = z.object({
  backend: StoreBackendSchema.default('jsonl'),
  /** Root directory for JSONL/SQLite files. */
  dataDir: NonEmptyString.default('./data'),
  /** fsync on every append (safety) vs batched (throughput). */
  fsyncPerAppend: z.boolean().default(true),
  /** Max bytes per JSONL file before rotation. */
  rotationBytes: PositiveInt.default(64 * 1024 * 1024),
});
export type StoreConfig = z.infer<typeof StoreConfigSchema>;

export const SafetyConfigSchema = z.object({
  /** Verifiers run per step (registered in safety module). */
  verifiers: z.array(NonEmptyString).default(['tool-schema', 'output-schema']),
  /** Audit log settings. */
  audit: z.object({
    path: NonEmptyString.default('./data/audit.jsonl'),
    /** HMAC secret env var for chain signing. */
    signingSecretEnvVar: NonEmptyString.default('RSIRALS_AUDIT_SECRET'),
    /** Fail-closed: refuse to operate if audit append fails. */
    failClosed: z.boolean().default(true),
  }).prefault({}),
  /** HITL approvals. */
  approvals: z.object({
    /** Auto-expire pending approvals after this many ms. */
    timeoutMs: PositiveInt.default(300_000),
    /** Risk levels requiring approval. */
    requireApprovalFor: z.array(z.enum(['low', 'medium', 'high', 'critical'])).default(['high', 'critical']),
  }).prefault({}),
  /** Sandbox. */
  sandbox: z.object({
    /** Per-command timeout ms. */
    commandTimeoutMs: PositiveInt.default(30_000),
    /** Max output bytes captured from a command. */
    maxOutputBytes: PositiveInt.default(1_048_576),
    /** Working directory root for tool file access. */
    allowedRoots: z.array(NonEmptyString).default(['./workspace']),
  }).prefault({}),
});
export type SafetyConfig = z.infer<typeof SafetyConfigSchema>;

export const TelemetryConfigSchema = z.object({
  enabled: z.boolean().default(false),
  /** OTLP endpoint (gRPC or http). */
  endpoint: z.string().url().optional(),
  serviceName: NonEmptyString.default('rsirals'),
  sampleRate: Ratio.default(1.0),
});
export type TelemetryConfig = z.infer<typeof TelemetryConfigSchema>;

export const EventBusConfigSchema = z.object({
  async: z.boolean().default(false),
  maxQueue: PositiveInt.default(10_000),
  maxDeadLetters: PositiveInt.default(1000),
});
export type EventBusConfig = z.infer<typeof EventBusConfigSchema>;

export const LoggingConfigSchema = z.object({
  level: LogLevelSchema.default('info'),
  format: z.enum(['json', 'pretty']).default('json'),
  /** Redaction: extra key names to always mask. */
  redactKeys: z.array(NonEmptyString).default([]),
});
export type LoggingConfig = z.infer<typeof LoggingConfigSchema>;

/* ------------------------------ root config ------------------------------ */

export const RsiralsConfigSchema = z.object({
  /** Schema version for migration-safe merges. */
  schemaVersion: z.literal(1).default(1),
  /** Unique run identifier. */
  runId: NonEmptyString.optional(),
  /** Random seed for deterministic runs. */
  seed: PositiveInt.optional(),
  logging: LoggingConfigSchema.prefault({}),
  eventBus: EventBusConfigSchema.prefault({}),
  store: StoreConfigSchema.prefault({}),
  telemetry: TelemetryConfigSchema.prefault({}),
  safety: SafetyConfigSchema.prefault({}),
  /** Model clients by id; 'primary' is required for the agent loop. */
  models: z.array(ModelClientConfigSchema).min(1).default([
    ModelClientConfigSchema.parse({ id: 'primary', provider: 'anthropic', model: 'claude-sonnet-4-5' }),
  ]),
  l1: L1ConfigSchema.prefault({}),
  l2: L2ConfigSchema.prefault({}),
  l3: L3ConfigSchema.prefault({}),
  l4: L4ConfigSchema.prefault({}),
});
export type RsiralsConfig = z.infer<typeof RsiralsConfigSchema>;
