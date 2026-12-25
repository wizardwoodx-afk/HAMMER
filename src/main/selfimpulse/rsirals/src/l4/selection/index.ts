/** Barrel for the L4 selection module (DGM parent selection + insertion). */
export {
  GreedyBestSelector,
  UCBSelector,
  NoveltySelector,
  makeSelector,
  descriptorOf,
  descriptorSimilarity,
  type ParentSelection,
  type SelectionCandidate,
} from './parent-selection.js';
export {
  ArchiveInsertionPolicy,
  asCandidate,
  recordDescriptor,
  type InsertionPolicyOptions,
  type InsertionDecision,
} from './insertion-policy.js';
export {
  StagnationDetector,
  planEscape,
  type StagnationWindowEntry,
  type StagnationState,
  type EscapeStrategyName,
  type EscapePlan,
  type EscapeOptions,
} from './stagnation.js';
export {
  EnsembleSelector,
  makeSelectorOrEnsemble,
  type EnsembleMode,
  type EnsembleOptions,
  type EnsembleStats,
} from './ensemble.js';
