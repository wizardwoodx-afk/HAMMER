/**
 * Default configuration file content + canonical defaults object.
 * The loader reads a defaults file, then env, then CLI overrides on top.
 */
import { RsiralsConfigSchema, type RsiralsConfig } from './schema.js';

/** Fully-parsed canonical defaults (all `.default({})` layers resolved). */
export const DEFAULT_CONFIG: RsiralsConfig = RsiralsConfigSchema.parse({});

/**
 * Template of the defaults file (configs/defaults.json) as a JSON string.
 * Ships with the repo; the loader treats a missing file as "use these".
 */
export const DEFAULT_CONFIG_FILE_TEMPLATE = JSON.stringify(
  {
    schemaVersion: 1,
    logging: { level: 'info', format: 'json', redactKeys: [] },
    eventBus: { async: false, maxQueue: 10000, maxDeadLetters: 1000 },
    store: { backend: 'jsonl', dataDir: './data', fsyncPerAppend: true, rotationBytes: 67108864 },
    telemetry: { enabled: false, serviceName: 'rsirals', sampleRate: 1 },
    safety: {
      verifiers: ['tool-schema', 'output-schema'],
      audit: { path: './data/audit.jsonl', signingSecretEnvVar: 'RSIRALS_AUDIT_SECRET', failClosed: true },
      approvals: { timeoutMs: 300000, requireApprovalFor: ['high', 'critical'] },
      sandbox: { commandTimeoutMs: 30000, maxOutputBytes: 1048576, allowedRoots: ['./workspace'] },
    },
    models: [
      {
        id: 'primary',
        provider: 'anthropic',
        model: 'claude-sonnet-4-5',
        temperature: 1.0,
        maxTokens: 8192,
        timeoutMs: 120000,
        maxRetries: 5,
        ratePerSecond: 2,
        rateBurst: 10,
        apiKeyEnvVar: 'RSIRALS_API_KEY',
      },
    ],
    l1: {
      reflectionBuffer: 256,
      minReturnForReflection: 0,
      skillLibrary: {
        maxEntries: 500,
        utilityHalfLifeEpisodes: 100,
        minUtility: 0.15,
        retrievalTopK: 5,
        retrievalThreshold: 0.55,
        promotionMinObservations: 3,
      },
    },
    l2: {
      rolloutGroupSize: 8,
      maxEpisodeSteps: 40,
      reward: { successWeight: 0.6, skillWeight: 0.15, verifierWeight: 0.25, lengthPenalty: 0.01, gamma: 0.99 },
      grpo: { learningRate: 1e-5, klCoefficient: 0.05, clipRange: 0.2, maxPolicyVersions: 20, promotionMargin: 0.02 },
      concurrency: 4,
    },
    l3: {
      curation: { minPercentile: 0.7, dedupSimilarity: 0.92, maxPerRound: 2000 },
      distillation: { maxConcurrentJobs: 2, teacherModel: 'primary', teacherTemperature: 0.7, jobTimeoutMs: 3600000 },
    },
    l4: {
      archive: { maxVariants: 50, parentPoolFraction: 0.3, mutationsPerGeneration: 3 },
      benchmark: { promotionPassRate: 0.9, gateBenchmarks: ['core-suite'], confidenceLevel: 0.95, rolloutsPerBenchmark: 20 },
    },
  },
  null,
  2,
) + '\n';
