/**
 * Barrel for the L2 replay subsystem (PER buffer + off-policy curation).
 */
export { PrioritizedReplayBuffer, type ReplayInsertInput } from './prioritized-buffer.js';
export {
  minRewardFilter,
  maxStepsFilter,
  excludeStatusFilter,
  requireSkillsFilter,
  advantageQuantileFilter,
  dedupeFilter,
  composeFilters,
} from './curation-filters.js';
export {
  NearDuplicateFilter,
  jaccardSimilarity,
  shingleSet,
  tokenize,
  entryTranscript,
  DEFAULT_NEAR_DUP_CONFIG,
  type NearDupConfig,
} from './near-dup.js';
export { balanceByDomain, compositionReport, satisfiesMinDomains, DEFAULT_COMPOSITION_CONFIG, type CompositionConfig, type DomainResolver } from './composition-sampler.js';
export {
  applyStaleness,
  evictStale,
  stalenessFactor,
  ageEpochs,
  replayRatioAt,
  splitBatchBudget,
  validateReplayRatioConfig,
  DEFAULT_STALENESS_CONFIG,
  DEFAULT_REPLAY_RATIO_CONFIG,
  type StalenessConfig,
  type ReplayRatioConfig,
  type RatioSchedule,
} from './staleness-policy.js';
