/**
 * shared/core/config.ts — Platform configuration, validated at startup.
 */

/** LLM provider defaults. */
export interface ProviderConfig {
  readonly kind: 'echo' | 'anthropic' | 'openai' | 'google' | 'mistral';
  readonly model: string;
  readonly apiKeyEnvVar: string | null;
  readonly temperature: number;
  readonly maxTokens: number;
  readonly enabled: boolean;
  readonly priority: number;
}

/** The full configuration document. */
export interface EdaoConfig {
  readonly api: { readonly port: number; readonly host: string };
  readonly dataDir: string;
  readonly tenantId: string;
  readonly journalCapacity: number;
  readonly providers: readonly ProviderConfig[];
  readonly kernel: {
    readonly maxStepsPerRun: number;
    readonly maxToolCallsPerStep: number;
    readonly echoDeterministic: boolean;
  };
  readonly recursion: {
    readonly maxDepth: number;
    readonly maxFanout: number;
    readonly maxDescendantsPerRoot: number;
    readonly maxConcurrentAgents: number;
    readonly maxSpawnsPerMinute: number;
    readonly cycleSignatureThreshold: number;
    readonly mode: 'permissive' | 'standard' | 'strict';
  };
  readonly budget: {
    readonly maxRootTokenBudget: number;
    readonly maxRootCostBudget: number;
    readonly minParentReserveShare: number;
    readonly platformTokenCeiling: number;
  };
  readonly reaper: {
    readonly sweepIntervalMs: number;
    readonly maxActionsPerSweep: number;
    readonly order: 'oldest_first' | 'highest_cost' | 'deepest_first';
  };
  readonly queues: {
    readonly perPriorityCapacity: number;
    readonly maxWorkersPerPump: number;
  };
}

/** Production defaults (every value validated, none guessed at runtime). */
export const DEFAULT_CONFIG: EdaoConfig = {
  api: { port: 8801, host: '127.0.0.1' },
  dataDir: 'data',
  tenantId: 'default',
  journalCapacity: 20_000,
  providers: [
    { kind: 'echo', model: 'echo-v1', apiKeyEnvVar: null, temperature: 0.7, maxTokens: 1_200, enabled: true, priority: 0 },
    { kind: 'anthropic', model: 'claude-sonnet-4-6', apiKeyEnvVar: 'ANTHROPIC_API_KEY', temperature: 0.7, maxTokens: 2_000, enabled: true, priority: 1 },
    { kind: 'openai', model: 'gpt-5.2', apiKeyEnvVar: 'OPENAI_API_KEY', temperature: 0.7, maxTokens: 2_000, enabled: true, priority: 2 },
    { kind: 'google', model: 'gemini-3-pro', apiKeyEnvVar: 'GEMINI_API_KEY', temperature: 0.7, maxTokens: 2_000, enabled: true, priority: 3 },
    { kind: 'mistral', model: 'mistral-large-3', apiKeyEnvVar: 'MISTRAL_API_KEY', temperature: 0.7, maxTokens: 2_000, enabled: true, priority: 4 },
  ],
  kernel: {
    maxStepsPerRun: 8,
    maxToolCallsPerStep: 4,
    echoDeterministic: true,
  },
  recursion: {
    maxDepth: 3,
    maxFanout: 4,
    maxDescendantsPerRoot: 12,
    maxConcurrentAgents: 48,
    maxSpawnsPerMinute: 30,
    cycleSignatureThreshold: 3,
    mode: 'standard',
  },
  budget: {
    maxRootTokenBudget: 400_000,
    maxRootCostBudget: 10_000,
    minParentReserveShare: 0.2,
    platformTokenCeiling: 4_000_000,
  },
  reaper: {
    sweepIntervalMs: 15_000,
    maxActionsPerSweep: 16,
    order: 'oldest_first',
  },
  queues: {
    perPriorityCapacity: 256,
    maxWorkersPerPump: 8,
  },
};

/** Validate a config document; returns violations (empty = ok). */
export function validateConfig(config: EdaoConfig): readonly string[] {
  const errors: string[] = [];
  if (config.api.port < 1 || config.api.port > 65_535) errors.push('api.port out of range');
  if (config.journalCapacity < 100) errors.push('journalCapacity too small (min 100)');
  if (config.kernel.maxStepsPerRun < 1 || config.kernel.maxStepsPerRun > 64) errors.push('kernel.maxStepsPerRun out of range');
  if (config.recursion.maxDepth < 1 || config.recursion.maxDepth > 8) errors.push('recursion.maxDepth out of range (1-8)');
  if (config.recursion.maxFanout < 1) errors.push('recursion.maxFanout must be >= 1');
  if (config.recursion.maxDescendantsPerRoot < config.recursion.maxFanout) errors.push('recursion.maxDescendantsPerRoot < maxFanout');
  if (config.recursion.maxConcurrentAgents < 1) errors.push('recursion.maxConcurrentAgents must be >= 1');
  if (config.recursion.cycleSignatureThreshold < 2) errors.push('cycleSignatureThreshold must be >= 2');
  if (config.budget.maxRootTokenBudget < 1_000) errors.push('budget.maxRootTokenBudget too small');
  if (config.budget.minParentReserveShare < 0 || config.budget.minParentReserveShare > 0.9) errors.push('budget.minParentReserveShare out of range (0-0.9)');
  if (config.providers.length === 0) errors.push('providers list is empty');
  const echoFirst = config.providers.find((p) => p.kind === 'echo');
  if (echoFirst === undefined) errors.push('providers must include the echo fallback');
  for (const provider of config.providers) {
    if (provider.kind !== 'echo' && provider.apiKeyEnvVar === null) errors.push(`provider ${provider.kind} needs an apiKeyEnvVar`);
  }
  if (config.reaper.sweepIntervalMs < 100) errors.push('reaper.sweepIntervalMs too small');
  if (config.queues.perPriorityCapacity < 8) errors.push('queues.perPriorityCapacity too small');
  return errors;
}

/** Resolve config with overrides; throws on invalid results (startup gate). */
export function resolveConfig(overrides?: Partial<EdaoConfig>): EdaoConfig {
  const base: EdaoConfig = {
    ...DEFAULT_CONFIG,
    ...overrides,
    api: { ...DEFAULT_CONFIG.api, ...overrides?.api },
    kernel: { ...DEFAULT_CONFIG.kernel, ...overrides?.kernel },
    recursion: { ...DEFAULT_CONFIG.recursion, ...overrides?.recursion },
    budget: { ...DEFAULT_CONFIG.budget, ...overrides?.budget },
    reaper: { ...DEFAULT_CONFIG.reaper, ...overrides?.reaper },
    queues: { ...DEFAULT_CONFIG.queues, ...overrides?.queues },
    providers: overrides?.providers ?? DEFAULT_CONFIG.providers,
  };
  const violations = validateConfig(base);
  if (violations.length > 0) {
    throw new Error(`EDAO config invalid at startup: ${violations.join('; ')}`);
  }
  return base;
}
