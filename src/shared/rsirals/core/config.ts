/**
 * shared/core/config.ts — Versioned Trust Plane configuration (spec §17).
 *
 * Every threshold lives here, validated at startup; invalid or missing
 * values STOP STARTUP (resolveConfig throws). Defaults come from the
 * spec's stated starting points and change only by a human through a
 * reviewed change.
 */

/** The configuration document. */
export interface RsiralsConfig {
  readonly api: { readonly port: number; readonly host: string };
  readonly tenantId: string;
  readonly budgets: {
    readonly defaultTaskCost: number;
    readonly defaultTaskLatencyMs: number;
    readonly defaultTaskSteps: number;
  };
  readonly limits: {
    readonly maxDepth: number;
    readonly maxFanout: number;
    readonly maxTotalSteps: number;
    readonly maxWallTimeMs: number;
    readonly loopRepeatThreshold: number;
    readonly loopKillThreshold: number;
  };
  readonly router: {
    readonly epsilon: number;
    readonly decayHalfLifeMs: number;
    /** Margin for cheaper/faster gate goals (spec §10). */
    readonly margin: number;
  };
  readonly gate: {
    readonly alphaBase: number;
    readonly repeatCount: number;
    readonly epochQueryLimit: number;
    readonly minHoldoutTotal: number;
    readonly minHoldoutPerTaskType: number;
  };
  readonly autonomy: {
    readonly shadowRuns: number;
    readonly suggestRuns: number;
    readonly suggestMaxCorrections: number;
    readonly canaryRuns: number;
    readonly canaryShare: number;
  };
  readonly curriculum: {
    readonly syntheticShareCap: number;
  };
  readonly sandbox: {
    readonly allowNetwork: false;
    readonly maxCpuMsPerCall: number;
    readonly maxMemoryMb: number;
  };
  readonly retention: {
    readonly ledgerEntries: number;
    readonly episodes: number;
    readonly cases: number;
  };
}

/** The spec's stated defaults (spec §8, §10, §11, §17). */
export const DEFAULT_CONFIG: RsiralsConfig = {
  api: { port: 8811, host: '127.0.0.1' },
  tenantId: 'default',
  budgets: { defaultTaskCost: 1_000, defaultTaskLatencyMs: 600_000, defaultTaskSteps: 32 },
  limits: { maxDepth: 3, maxFanout: 4, maxTotalSteps: 128, maxWallTimeMs: 3_600_000, loopRepeatThreshold: 3, loopKillThreshold: 4 },
  router: { epsilon: 0.05, decayHalfLifeMs: 2_592_000_000, margin: 0.02 },
  gate: { alphaBase: 0.05, repeatCount: 3, epochQueryLimit: 20, minHoldoutTotal: 300, minHoldoutPerTaskType: 30 },
  autonomy: { shadowRuns: 100, suggestRuns: 50, suggestMaxCorrections: 2, canaryRuns: 200, canaryShare: 0.05 },
  curriculum: { syntheticShareCap: 0.3 },
  sandbox: { allowNetwork: false, maxCpuMsPerCall: 2_000, maxMemoryMb: 256 },
  retention: { ledgerEntries: 50_000, episodes: 20_000, cases: 10_000 },
};

/** Validate a config document; violations as strings (empty = valid). */
export function validateConfig(config: RsiralsConfig): readonly string[] {
  const errors: string[] = [];
  if (config.router.epsilon < 0 || config.router.epsilon > 1) errors.push('router.epsilon out of range (0-1)');
  if (config.router.margin <= 0 || config.router.margin > 0.2) errors.push('router.margin out of range (0-0.2]');
  if (config.gate.alphaBase <= 0 || config.gate.alphaBase > 0.1) errors.push('gate.alphaBase out of range (0-0.1]');
  if (config.gate.repeatCount < 1 || config.gate.repeatCount > 9) errors.push('gate.repeatCount out of range (1-9)');
  if (config.gate.minHoldoutTotal < 300) errors.push('gate.minHoldoutTotal must be >= 300 (spec §10 preconditions)');
  if (config.gate.epochQueryLimit < 1) errors.push('gate.epochQueryLimit must be >= 1');
  if (config.autonomy.canaryShare <= 0 || config.autonomy.canaryShare > 0.25) errors.push('autonomy.canaryShare out of range (0-0.25]');
  if (config.curriculum.syntheticShareCap < 0 || config.curriculum.syntheticShareCap > 1) errors.push('curriculum.syntheticShareCap out of range (0-1)');
  if (config.limits.loopRepeatThreshold < 2) errors.push('limits.loopRepeatThreshold must be >= 2');
  if (config.limits.loopKillThreshold <= config.limits.loopRepeatThreshold) errors.push('limits.loopKillThreshold must exceed loopRepeatThreshold');
  if (config.limits.maxDepth < 1 || config.limits.maxDepth > 8) errors.push('limits.maxDepth out of range (1-8)');
  if (config.sandbox.allowNetwork !== false) errors.push('sandbox.allowNetwork must be false (spec §3: no network by default)');
  if (config.retention.ledgerEntries < 1_000) errors.push('retention.ledgerEntries too small');
  return errors;
}

/** Resolve + validate; throws on invalid (the startup gate, spec §17). */
export function resolveConfig(overrides?: Partial<RsiralsConfig>): RsiralsConfig {
  const base: RsiralsConfig = {
    ...DEFAULT_CONFIG,
    ...overrides,
    api: { ...DEFAULT_CONFIG.api, ...overrides?.api },
    budgets: { ...DEFAULT_CONFIG.budgets, ...overrides?.budgets },
    limits: { ...DEFAULT_CONFIG.limits, ...overrides?.limits },
    router: { ...DEFAULT_CONFIG.router, ...overrides?.router },
    gate: { ...DEFAULT_CONFIG.gate, ...overrides?.gate },
    autonomy: { ...DEFAULT_CONFIG.autonomy, ...overrides?.autonomy },
    curriculum: { ...DEFAULT_CONFIG.curriculum, ...overrides?.curriculum },
    sandbox: { ...DEFAULT_CONFIG.sandbox, ...overrides?.sandbox },
    retention: { ...DEFAULT_CONFIG.retention, ...overrides?.retention },
  };
  const violations = validateConfig(base);
  if (violations.length > 0) {
    throw new Error(`RSIRALS config invalid at startup: ${violations.join('; ')}`);
  }
  return base;
}
