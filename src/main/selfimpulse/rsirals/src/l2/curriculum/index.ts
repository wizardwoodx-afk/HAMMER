/**
 * Barrel for the L2 curriculum subsystem (band + frontier task sampling).
 */
export { CurriculumScheduler, DEFAULT_CURRICULUM_CONFIG, type BandDefinition } from './scheduler.js';
export { BandSampler, FrontierSampler, MixedSampler, type WeightedSampler } from './band-sampler.js';
export {
  FrontierTracker,
  DEFAULT_FRONTIER_CONFIG,
  type FrontierTrackerConfig,
  type TaskFrontierRecord,
} from './frontier-tracker.js';
export {
  relabelFailures,
  extractAchievedContent,
  hindsightPrompt,
  mergeIntoPool,
  DEFAULT_HINDSIGHT_CONFIG,
  type HindsightConfig,
  type HindsightCandidate,
} from './hindsight-relabel.js';
export {
  EloDifficultyTracker,
  applyEloUpdate,
  expectedSuccess,
  DEFAULT_ELO_CONFIG,
  type EloConfig,
  type TaskEloRecord,
  type DifficultyEstimate,
} from './elo-difficulty.js';
export {
  PrerequisiteGraph,
  DEFAULT_PREREQUISITE_CONFIG,
  type PrerequisiteGraphConfig,
} from './prerequisite-graph.js';
export {
  buildTrajectories,
  frontierSnapshot,
  detectPlateaus,
  improvementRanking,
  bandMigration,
  DEFAULT_PROGRESS_CONFIG,
  type ProgressPoint,
  type TaskTrajectory,
  type FrontierSnapshot,
  type PlateauRecord,
  type ProgressAnalyticsConfig,
  type ImprovementRow,
} from './progress-analytics.js';
export {
  coverageReport,
  applyCoverageCorrections,
  validateCoverageConfig,
  DEFAULT_DOMAIN_COVERAGE_CONFIG,
  type DomainCoverageConfig,
  type DomainUsage,
  type DomainCoverageRow,
  type DomainCoverageReport,
} from './domain-coverage.js';
