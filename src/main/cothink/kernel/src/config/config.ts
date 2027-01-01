/** Which provider protocol a configured gateway speaks. */
export type GatewayKindValue = 'openai-compatible' | 'anthropic-compatible' | 'local';

/** A user-supplied model gateway binding (BYOK — bring your own key).
 *
 * Keys are supplied by the host, never discovered by the engine. The
 * credential material itself travels in `apiKey`; hosts that prefer
 * environment lookup resolve it before constructing the config. */
export interface ModelGatewayConfig {
  /** Unique gateway id used by the router and dashboards. */
  readonly id: string;
  /** Wire protocol the remote (or local) server speaks. */
  readonly kind: GatewayKindValue;
  /** Base URL, e.g. "https://api.example.com/v1". Required for remote kinds. */
  readonly baseUrl?: string;
  /** Secret token presented as a bearer header. Host-supplied. */
  readonly apiKey?: string;
  /** Model identifier sent to the gateway, e.g. "cothink-large". */
  readonly model?: string;
  /** Capability tags advertised to the router. */
  readonly capabilities?: readonly string[];
  /** Relative cost per 1k tokens used for budget steering. */
  readonly costPerKiloToken?: number;
  /** Expected latency in ms used for ranking. */
  readonly expectedLatencyMs?: number;
  /** Default max tokens for completions through this gateway. */
  readonly maxTokens?: number;
  /** Request timeout in ms (default 30s). */
  readonly timeoutMs?: number;
  /** Custom headers appended to every request (e.g. org ids). */
  readonly headers?: Readonly<Record<string, string>>;
}

/** Full engine configuration. */
export interface EngineConfig {
  /** Engine profile name, e.g. "personal". */
  readonly profile: string;
  /** Debug mode: verbose logs and relaxed rate limits. */
  readonly debug: boolean;
  /** Local-first mode: no network egress outside the machine. */
  readonly localFirst: boolean;
  /** Recorder ring buffer capacity. */
  readonly recorderCapacity: number;
  /** Internal heartbeat enabled — the engine drives its own always-on ticks. */
  readonly heartbeatEnabled: boolean;
  /** Base heartbeat interval in milliseconds (adaptive cadence varies this). */
  readonly heartbeatBaseMs: number;
  /** BYOK model gateways registered at boot. Optional; the local planner
   *  provider is always available as the deterministic fallback. */
  readonly modelGateways?: readonly ModelGatewayConfig[];
  /** Default autonomy budget per day (number of auto-approved actions). */
  readonly dailyAutoApprovals: number;
  /** Max risky actions per hour before the engine pauses for approval. */
  readonly riskyActionsPerHour: number;
  /** Quiet hours window (local hour-of-day range). */
  readonly quietHours: { readonly start: number; readonly end: number };
  /** Capture retention in days for raw media. */
  readonly rawRetentionDays: number;
  /** Whether proactive suggestions require approval before execution. */
  readonly proactiveRequiresApproval: boolean;
  /** Max concurrent sub-agents during fan-out. */
  readonly maxConcurrentAgents: number;
  /** Sub-agent default deadline in milliseconds. */
  readonly agentDeadlineMs: number;
  /** Energy: minimum daily spoons floor (never plan below this). */
  readonly minDailySpoons: number;
  /** Energy: baseline daily spoons for a rested adult. */
  readonly baselineDailySpoons: number;
  /** Focus: intervention cooldown in milliseconds. */
  readonly focusCooldownMs: number;
  /** Memory: salience decay half-life in days. */
  readonly salienceHalfLifeDays: number;
  /** Evolve: minimum repeated failures before proposing a change. */
  readonly evolveTriggerThreshold: number;
  /** Evolve: weekly review day (0=Sunday). */
  readonly evolveReviewDay: number;
}

/** Default configuration values. */
export const DEFAULT_ENGINE_CONFIG: EngineConfig = {
  profile: 'personal',
  debug: false,
  localFirst: true,
  recorderCapacity: 512,
  heartbeatEnabled: true,
  heartbeatBaseMs: 90_000,
  modelGateways: undefined,
  dailyAutoApprovals: 40,
  riskyActionsPerHour: 6,
  quietHours: { start: 22, end: 8 },
  rawRetentionDays: 21,
  proactiveRequiresApproval: true,
  maxConcurrentAgents: 5,
  agentDeadlineMs: 120_000,
  minDailySpoons: 3,
  baselineDailySpoons: 12,
  focusCooldownMs: 900_000,
  salienceHalfLifeDays: 30,
  evolveTriggerThreshold: 3,
  evolveReviewDay: 0,
};

/** Merge a partial config over defaults. */
export function loadEngineConfig(partial?: Partial<EngineConfig>): EngineConfig {
  if (!partial) return DEFAULT_ENGINE_CONFIG;
  return {
    ...DEFAULT_ENGINE_CONFIG,
    ...partial,
    quietHours: { ...DEFAULT_ENGINE_CONFIG.quietHours, ...(partial.quietHours ?? {}) },
  };
}

/** Validation result. */
export interface ConfigValidation {
  readonly valid: boolean;
  readonly issues: readonly string[];
}

/** Validate a configuration, returning every issue found. */
export function validateEngineConfig(config: EngineConfig): ConfigValidation {
  const issues: string[] = [];
  if (config.profile.length === 0) {
    issues.push('profile must not be empty');
  }
  if (config.recorderCapacity < 16) {
    issues.push('recorderCapacity must be at least 16');
  }
  if (config.dailyAutoApprovals < 0) {
    issues.push('dailyAutoApprovals must be >= 0');
  }
  if (config.riskyActionsPerHour < 0) {
    issues.push('riskyActionsPerHour must be >= 0');
  }
  validateHour(issues, 'quietHours.start', config.quietHours.start);
  validateHour(issues, 'quietHours.end', config.quietHours.end);
  if (config.rawRetentionDays < 1) {
    issues.push('rawRetentionDays must be >= 1 (keep at least one day)');
  }
  if (config.maxConcurrentAgents < 1 || config.maxConcurrentAgents > 12) {
    issues.push('maxConcurrentAgents must be between 1 and 12');
  }
  if (config.agentDeadlineMs < 5_000) {
    issues.push('agentDeadlineMs must be at least 5000ms');
  }
  if (config.minDailySpoons < 1) {
    issues.push('minDailySpoons must be >= 1 (low energy shrinks steps, never to zero)');
  }
  if (config.baselineDailySpoons < config.minDailySpoons) {
    issues.push('baselineDailySpoons must be >= minDailySpoons');
  }
  if (config.focusCooldownMs < 60_000) {
    issues.push('focusCooldownMs must be at least 60000ms to avoid nagging');
  }
  if (config.salienceHalfLifeDays < 1) {
    issues.push('salienceHalfLifeDays must be >= 1');
  }
  if (config.evolveTriggerThreshold < 2) {
    issues.push('evolveTriggerThreshold must be >= 2 (never learn from one angry correction)');
  }
  if (config.evolveReviewDay < 0 || config.evolveReviewDay > 6) {
    issues.push('evolveReviewDay must be 0..6');
  }
  if (config.heartbeatBaseMs < 15_000) {
    issues.push('heartbeatBaseMs must be at least 15000ms (the engine is a planner, not a real-time system)');
  }
  for (const gateway of config.modelGateways ?? []) {
    validateGateway(issues, gateway);
  }
  return { valid: issues.length === 0, issues };
}

function validateHour(issues: string[], label: string, value: number): void {
  if (!Number.isInteger(value) || value < 0 || value > 23) {
    issues.push(`${label} must be an integer 0..23`);
  }
}

function validateGateway(issues: string[], gateway: ModelGatewayConfig): void {
  const label = `modelGateways[${gateway.id}]`;
  if (gateway.id.trim().length === 0) {
    issues.push(`${label}: id must not be empty`);
  }
  if (gateway.kind !== 'local') {
    if (!gateway.baseUrl || !/^https?:\/\//.test(gateway.baseUrl)) {
      issues.push(`${label}: remote gateways need an http(s) baseUrl`);
    }
    if (!gateway.model || gateway.model.trim().length === 0) {
      issues.push(`${label}: remote gateways need a model identifier`);
    }
  }
  if (gateway.costPerKiloToken !== undefined && gateway.costPerKiloToken < 0) {
    issues.push(`${label}: costPerKiloToken must be >= 0`);
  }
  if (gateway.timeoutMs !== undefined && gateway.timeoutMs < 1_000) {
    issues.push(`${label}: timeoutMs must be at least 1000ms`);
  }
}

/** Redact a config for logs: gateway secrets are never printed. */
export function describeEngineConfig(config: EngineConfig): string {
  const gateways = (config.modelGateways ?? [])
    .map((g) => `${g.kind}:${g.id}${g.apiKey ? '(key-set)' : '(no-key)'}`)
    .join(',');
  return [
    `profile=${config.profile}`,
    `localFirst=${config.localFirst}`,
    `autoApprovals/day=${config.dailyAutoApprovals}`,
    `agents<=${config.maxConcurrentAgents}`,
    `spoons[${config.minDailySpoons}..${config.baselineDailySpoons}]`,
    `quiet=${config.quietHours.start}:00-${config.quietHours.end}:00`,
    `heartbeat=${config.heartbeatEnabled}@${config.heartbeatBaseMs}ms`,
    `gateways=[${gateways}]`,
  ].join(' ');
}

/** True when a gateway config carries credential material. */
export function gatewayHasKey(gateway: ModelGatewayConfig): boolean {
  return typeof gateway.apiKey === 'string' && gateway.apiKey.length > 0;
}

/** Mask a secret for logs: keeps at most the last four characters. */
export function maskSecret(secret: string): string {
  if (secret.length <= 4) return '****';
  return `****${secret.slice(-4)}`;
}
