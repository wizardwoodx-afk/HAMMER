/**
 * LLM module barrel: the public surface for routing, registry, transport and
 * completion caching. Consumers import from this file only.
 */

export {
  createLlm,
  activeCooldowns,
  clearCooldowns,
  extractJsonBlock,
  inCooldown,
  isModelRole,
} from './router';
export type {
  CompleteInput,
  CompleteResult,
  CompleteJsonInput,
  CompleteJsonResult,
  LlmDeps,
  LlmEngine,
  LlmMeter,
} from './router';

export {
  MODEL_SEEDS,
  MODEL_SEED_SLUGS,
  ROLE_FALLBACK_CHAINS,
  computeCallCostMicros,
  modelSeedBySlug,
  modelViewFromRecord,
  parseCapabilities,
  rowToModelView,
  seedToModelRecord,
  seedToModelView,
} from './models';
export type { ModelSeed, ModelCapabilities, LlmModelRow } from './models';

export {
  adaptLlmTransport,
  configureProviderRetry,
  estimateTokens,
  rawComplete,
  setCompletionTransport,
  useLlmTransport,
} from './provider';
export type {
  ProviderMessage,
  RawCompleteOptions,
  RawCompleteResult,
  CompletionTransport,
  CompletionRequest,
  CompletionResponse,
  ProviderRetryOptions,
} from './provider';

export { completionCache, stableHashOf } from './cache';
export type { CacheTier, CachedCompletion, CacheStats } from './cache';

export { recordTelemetry, setTelemetrySink } from './telemetry';
export type { LlmTelemetryEvent, TelemetrySink } from './telemetry';

export { err, ok } from './types';
export type { Err, Ok, Result } from './types';
