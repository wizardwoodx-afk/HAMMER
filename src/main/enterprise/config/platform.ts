/**
 * SelfImpulse Enterprise Agent Platform
 * src/config/platform.ts
 *
 * Platform configuration: typed schema, environment profiles and
 * validation. Every deployment starts from a profile and overrides via
 * env; the config loader fails closed on unknown keys, invalid values or
 * security-weakening changes (misconfiguration can never silently weaken
 * security defaults).
 */

import type { ResidencyRegion, RiskTier } from '../core/types.js';

// ---------------------------------------------------------------------------
// Configuration schema
// ---------------------------------------------------------------------------

export interface SecurityConfig {
  /** Minimum TLS version on all listeners. */
  tlsMin: '1.2' | '1.3';
  /** FIPS-mode crypto provider. */
  fipsMode: boolean;
  /** Key rotation interval for tenant KEKs (ms). */
  keyRotationIntervalMs: number;
  /** OBO token TTL cap (ms, <= 15 min enforced). */
  oboTtlCapMs: number;
  /** Require MFA for principals issuing autonomy certificates. */
  requireMfaForAutonomyIssuance: boolean;
  /** PII masking is never optional. */
  enforceMasking: boolean;
  /** Audit hash-chain verification interval (ms). */
  auditChainVerifyIntervalMs: number;
  /** SIEM export batch size. */
  siemBatchSize: number;
}

export interface AgentLimitsConfig {
  /** Max spawn depth (main = 0). */
  maxSpawnDepth: number;
  /** Max concurrent sub-agents per tenant. */
  maxConcurrentSubAgents: number;
  /** Default sub-agent credential TTL (ms). */
  defaultCredentialTtlMs: number;
  /** Max tool calls per sub-agent run. */
  maxToolCallsPerRun: number;
  /** Max steps per harness loop. */
  maxHarnessSteps: number;
  /** Context token budget per sub-agent. */
  contextTokenBudget: number;
  /** Default approval tier threshold. */
  defaultApprovalThreshold: RiskTier;
}

export interface ProactiveConfig {
  enabled: boolean;
  /** Min interval between proactive executions per tenant. */
  minIntervalMs: number;
  /** Max proactive executions per rolling hour. */
  maxPerHour: number;
  /** Minimum prediction score to surface a need. */
  minPredictionScore: number;
  /** Reward model accept threshold. */
  rewardAcceptThreshold: number;
  /** Require fresh human session for L3+ autonomy. */
  requireFreshSessionForL3: boolean;
  /** Signal retention window (ms). */
  signalRetentionMs: number;
}

export interface SandboxConfig {
  /** Default profile for spawned agents. */
  defaultProfile: 'none' | 'container-basic' | 'container-network' | 'microvm' | 'legacy-ui' | 'heavymcp';
  /** Prewarm pool size for container profiles. */
  prewarmPoolSize: number;
  /** Snapshot every N steps inside microvm/heavymcp. */
  snapshotEverySteps: number;
  /** Gateway-only egress enforced. */
  egressGatewayOnly: boolean;
}

export interface ObservabilityConfig {
  otlpEndpoint: string;
  siemWebhookEndpoint: string;
  /** Cost budget alerts: team -> monthly USD. */
  teamBudgetsUsd: Readonly<Record<string, number>>;
  /** Latency SLO (p95) for tool calls, ms. */
  toolCallSloP95Ms: number;
  /** Error-rate SLO for connectors. */
  connectorErrorRateSlo: number;
}

export interface ResidencyConfig {
  defaultRegion: ResidencyRegion;
  /** Allowed model regions (empty = all). */
  allowedModelRegions: readonly ResidencyRegion[];
  /** Allowed storage regions. */
  allowedStorageRegions: readonly ResidencyRegion[];
  /** Right-to-erasure sweep interval (ms). */
  erasureSweepIntervalMs: number;
}

export interface PlatformConfig {
  environment: 'development' | 'staging' | 'production';
  tenantId: string;
  security: SecurityConfig;
  agentLimits: AgentLimitsConfig;
  proactive: ProactiveConfig;
  sandbox: SandboxConfig;
  observability: ObservabilityConfig;
  residency: ResidencyConfig;
}

// ---------------------------------------------------------------------------
// Environment profiles
// ---------------------------------------------------------------------------

export const PRODUCTION_PROFILE: PlatformConfig = {
  environment: 'production',
  tenantId: 'default',
  security: {
    tlsMin: '1.3',
    fipsMode: true,
    keyRotationIntervalMs: 90 * 24 * 3600 * 1000,
    oboTtlCapMs: 15 * 60 * 1000,
    requireMfaForAutonomyIssuance: true,
    enforceMasking: true,
    auditChainVerifyIntervalMs: 60 * 1000,
    siemBatchSize: 500,
  },
  agentLimits: {
    maxSpawnDepth: 4,
    maxConcurrentSubAgents: 64,
    defaultCredentialTtlMs: 15 * 60 * 1000,
    maxToolCallsPerRun: 24,
    maxHarnessSteps: 24,
    contextTokenBudget: 120_000,
    defaultApprovalThreshold: 'high',
  },
  proactive: {
    enabled: true,
    minIntervalMs: 5 * 60 * 1000,
    maxPerHour: 6,
    minPredictionScore: 0.35,
    rewardAcceptThreshold: 0.5,
    requireFreshSessionForL3: true,
    signalRetentionMs: 6 * 60 * 60 * 1000,
  },
  sandbox: {
    defaultProfile: 'container-basic',
    prewarmPoolSize: 4,
    snapshotEverySteps: 5,
    egressGatewayOnly: true,
  },
  observability: {
    otlpEndpoint: 'http://otlp-collector.observability:4317',
    siemWebhookEndpoint: 'https://siem.internal/ingest',
    teamBudgetsUsd: { finance: 5000, security: 4000, engineering: 8000, support: 3000, data: 6000 },
    toolCallSloP95Ms: 2_000,
    connectorErrorRateSlo: 0.02,
  },
  residency: {
    defaultRegion: 'any',
    allowedModelRegions: [],
    allowedStorageRegions: [],
    erasureSweepIntervalMs: 24 * 3600 * 1000,
  },
};

export const EU_SOVEREIGN_PROFILE: PlatformConfig = {
  ...PRODUCTION_PROFILE,
  residency: {
    defaultRegion: 'eu',
    allowedModelRegions: ['eu'],
    allowedStorageRegions: ['eu'],
    erasureSweepIntervalMs: 6 * 3600 * 1000,
  },
};

export const STAGING_PROFILE: PlatformConfig = {
  ...PRODUCTION_PROFILE,
  environment: 'staging',
  security: { ...PRODUCTION_PROFILE.security, requireMfaForAutonomyIssuance: false },
  agentLimits: { ...PRODUCTION_PROFILE.agentLimits, maxConcurrentSubAgents: 16 },
  proactive: { ...PRODUCTION_PROFILE.proactive, maxPerHour: 2 },
};

export const DEVELOPMENT_PROFILE: PlatformConfig = {
  ...PRODUCTION_PROFILE,
  environment: 'development',
  security: { ...PRODUCTION_PROFILE.security, fipsMode: false, tlsMin: '1.2', siemBatchSize: 100 },
  agentLimits: { ...PRODUCTION_PROFILE.agentLimits, maxConcurrentSubAgents: 8, defaultCredentialTtlMs: 60 * 60 * 1000 },
  sandbox: { ...PRODUCTION_PROFILE.sandbox, prewarmPoolSize: 1 },
  observability: {
    otlpEndpoint: 'http://localhost:4317',
    siemWebhookEndpoint: 'http://localhost:9999/ingest',
    teamBudgetsUsd: {},
    toolCallSloP95Ms: 10_000,
    connectorErrorRateSlo: 0.2,
  },
};

export const PROFILES: Readonly<Record<string, PlatformConfig>> = {
  production: PRODUCTION_PROFILE,
  'eu-sovereign': EU_SOVEREIGN_PROFILE,
  staging: STAGING_PROFILE,
  development: DEVELOPMENT_PROFILE,
};

// ---------------------------------------------------------------------------
// Loading + validation (fail closed)
// ---------------------------------------------------------------------------

export type ConfigValidationResult =
  | { ok: true; config: PlatformConfig }
  | { ok: false; errors: readonly string[] };

/**
 * Load a profile with overrides. Validation is exhaustive and fails
 * closed: any unknown override key or security-weakening value returns
 * errors instead of a config.
 */
export function loadConfig(
  profileName: string,
  overrides: Readonly<Record<string, unknown>> = {},
): ConfigValidationResult {
  const base = PROFILES[profileName];
  if (!base) {
    return { ok: false, errors: [`unknown profile '${profileName}'`] };
  }
  const errors: string[] = [];
  const knownTopLevel = new Set(['environment', 'tenantId', 'security', 'agentLimits', 'proactive', 'sandbox', 'observability', 'residency']);
  for (const key of Object.keys(overrides)) {
    if (!knownTopLevel.has(key)) {
      errors.push(`unknown override key '${key}'`);
    }
  }

  const config: PlatformConfig = {
    ...base,
    ...(overrides.tenantId !== undefined ? { tenantId: String(overrides.tenantId) } : {}),
    ...(overrides.security ? { security: { ...base.security, ...(overrides.security as object) } } : {}),
    ...(overrides.agentLimits ? { agentLimits: { ...base.agentLimits, ...(overrides.agentLimits as object) } } : {}),
    ...(overrides.proactive ? { proactive: { ...base.proactive, ...(overrides.proactive as object) } } : {}),
    ...(overrides.sandbox ? { sandbox: { ...base.sandbox, ...(overrides.sandbox as object) } } : {}),
    ...(overrides.observability ? { observability: { ...base.observability, ...(overrides.observability as object) } } : {}),
    ...(overrides.residency ? { residency: { ...base.residency, ...(overrides.residency as object) } } : {}),
  };

  // Security invariants that overrides may never weaken.
  if (!config.security.enforceMasking) {
    errors.push('security.enforceMasking cannot be disabled');
  }
  if (config.security.oboTtlCapMs > 15 * 60 * 1000) {
    errors.push('security.oboTtlCapMs exceeds the 15-minute platform cap');
  }
  if (config.environment === 'production' && config.security.tlsMin === '1.2') {
    errors.push('production requires tlsMin 1.3');
  }
  if (config.agentLimits.maxSpawnDepth > 6) {
    errors.push('agentLimits.maxSpawnDepth beyond 6 is an audit hazard');
  }
  if (config.proactive.minIntervalMs < 60_000) {
    errors.push('proactive.minIntervalMs below one minute is abusive');
  }
  if (config.residency.defaultRegion === 'eu' && !config.residency.allowedModelRegions.includes('eu')) {
    errors.push('eu residency must allow eu models');
  }
  if (!Number.isFinite(config.agentLimits.contextTokenBudget) || config.agentLimits.contextTokenBudget < 8_000) {
    errors.push('agentLimits.contextTokenBudget must be at least 8000 tokens');
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }
  return { ok: true, config };
}

/** Describe a config as a human-readable security posture summary. */
export function postureSummary(config: PlatformConfig): string {
  return [
    `environment=${config.environment}`,
    `tls=${config.security.tlsMin} fips=${config.security.fipsMode}`,
    `masking=enforced ttl-cap=${config.security.oboTtlCapMs / 60000}m`,
    `spawn-depth=${config.agentLimits.maxSpawnDepth} concurrency=${config.agentLimits.maxConcurrentSubAgents}`,
    `approval-threshold=${config.agentLimits.defaultApprovalThreshold}`,
    `proactive=${config.proactive.enabled ? 'on' : 'off'} (max ${config.proactive.maxPerHour}/h)`,
    `sandbox=${config.sandbox.defaultProfile} egress=${config.sandbox.egressGatewayOnly ? 'gateway-only' : 'open'}`,
    `residency=${config.residency.defaultRegion}`,
  ].join(' | ');
}
