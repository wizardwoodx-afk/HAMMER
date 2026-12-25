// Public barrel for the cognition module.
//
// All exported algorithms are pure. Document frequencies, clocks and storage
// are supplied by the caller through small interfaces.

export {
  COGNITION_NODE_KINDS,
  COGNITION_NODE_STATUSES,
  COMPRESSION_STRATEGIES,
  DEFAULT_COGNITION_CONFIG,
  DEFAULT_SALIENCE_WEIGHTS,
  LIVE_NODE_STATUSES,
  SALIENCE_SIGNAL_NAMES,
  SKILL_STATUSES,
  baseStabilityMs,
  clamp01,
  clampRange,
  createIdfTable,
  domainError,
  err,
  isCognitionNodeKind,
  isCognitionNodeStatus,
  mergeCognitionConfig,
  ok,
  roundTo,
} from './types';
export type {
  CognitionConfig,
  CognitionConfigPatch,
  CognitionNode,
  CognitionNodeKind,
  CognitionNodeStatus,
  CompressionStrategy,
  DecayConfig,
  DomainError,
  Err,
  ErrorCode,
  IdfLookup,
  IdfTable,
  JsonObject,
  MemoryNode,
  Millis,
  Ok,
  Result,
  RetrievalSignalWeights,
  SalienceSignalName,
  SalienceWeights,
  SkillStatus,
  SparseEntry,
  SparseVector,
} from './types';

export {
  EMBED_DIM,
  EMBED_SEEDS,
  LexicalEmbedder,
  accumulateWeights,
  bucketFor,
  containsCjk,
  cosineSimilarity,
  embedText,
  hashToken,
  idfWeight,
  parseVector,
  serializeVector,
  sparseNorm,
  sublinearTf,
  tokenizeForEmbedding,
} from './embed';

export {
  SALIENCE_WEIGHT_TABLE,
  emotionalIntensity,
  entityRichness,
  explainSalience,
  extractEntities,
  extractEntityKeySet,
  goalRelevance,
  normalizeSalienceWeights,
  recencyFactor,
  scoreSalience,
} from './salience';
export type { EntitySpan, SalienceInput, SalienceResult, SalienceSignalBreakdown } from './salience';

export {
  associationOptionsFrom,
  cooccurrenceWeight,
  edgesForPair,
  entityWeight,
  jaccardSimilarity,
  temporalHalfLife,
  temporalWeight,
} from './association';
export type { AssociationEdgeDraft, AssociationOptions } from './association';

export {
  classifyNode,
  elapsedForRetention,
  retention,
  reviewDelayMs,
  stabilityAfterReinforcement,
  statusForVerdict,
} from './forgetting';
export type { DecayVerdict } from './forgetting';

export {
  classifySkill,
  confidenceOf,
  successRateOf,
  triggerSignature,
  wilsonLowerBound,
} from './procedural';
export type { SkillEvidence } from './procedural';

export {
  COMPRESSION_STRATEGIES as COMPRESSION_STRATEGY_LIST,
  ContextCompressor,
  compressContext,
  estimateTokens,
  isCompressionStrategy,
  scoreSentences,
  splitParagraphs,
  splitSentences,
} from './compression';
export type { CompressionOptions, CompressionResult, ScoredSentence } from './compression';
