/**
 * Research public surface.
 *
 * Multi-hop planning, coverage gaps, credibility scoring, claim extraction,
 * corroboration and stance, dossier synthesis, pure report rendering and
 * budget enforcement. All algorithms are pure over injected clock, id
 * factory, store ports and fetched texts; no network calls happen here.
 */

// -- types -------------------------------------------------------------------
export type {
  ChangelogEntry,
  ClaimKind,
  ClaimRecord,
  ConflictKind,
  ConflictRecord,
  ConsistencyScore,
  CoverageCell,
  CoverageInput,
  CoverageMatrix,
  CoverageRow,
  CoverageSource,
  CredibilityComponent,
  CredibilityScore,
  Dossier,
  DossierSection,
  DropKind,
  DropRecord,
  EdgeBasis,
  EntityMention,
  FalsifiabilitySignals,
  GapReport,
  JsonObject,
  Millis,
  NodeStatus,
  PlanNode,
  QuestionKind,
  QuantityCapture,
  ReferenceEntry,
  ReferenceList,
  ReferenceStyle,
  ReplanSuggestion,
  ResearchBudget,
  ResearchPlan,
  SectionKind,
  SentenceSpan,
  SourceInput,
  SourceKind,
  SourceRecord,
  SpendEntry,
  SpendKind,
  Stance,
  StopCondition,
  SupportEdge,
} from "./types";
export {
  CLAIM_KINDS,
  DOMAIN_TIERS,
  QUESTION_KINDS,
  REFERENCE_STYLES,
  SECTION_KINDS,
  SOURCE_KINDS,
  SPEND_KINDS,
  STANCES,
} from "./types";

// -- text helpers --------------------------------------------------------------
export {
  buildIdf,
  clamp01,
  contentTokens,
  cosine,
  isPureNumber,
  isStopword,
  jaccard,
  keyphrases,
  lightStem,
  matchTokens,
  mean,
  shingles,
  sharedTerms,
  termVector,
  textCosine,
  textJaccard,
  tokenize,
  topKMean,
  truncate,
  weightedOverlap,
} from "./textstats";
export {
  compareQuantities,
  formatQuantity,
  parseNumericLiteral,
  parseQuantity,
  scanQuantities,
} from "./numbers";
export type { QuantityComparison } from "./numbers";
export {
  countSentences,
  isClaimGrade,
  splitParagraph,
  splitSentences,
} from "./segment";

// -- config --------------------------------------------------------------------
export {
  CONSISTENCY_DAMPING,
  DEFAULT_RESEARCH_CONFIG,
  EDGE_LENGTH_NORM,
  resolveResearchConfig,
  SECTION_RANK_EXPONENT,
} from "./config";
export type { ResearchConfig } from "./config";

// -- planner -------------------------------------------------------------------
export {
  canonicalQuestion,
  classifyQuestion,
  deriveQueries,
  deriveStopCondition,
  facetsFor,
  inferDependencies,
  nodeMetStop,
  questionEntities,
  questionSubject,
  ResearchPlanner,
  rollupNodeStatus,
} from "./planner";
export type { FacetTemplate } from "./planner";

// -- coverage ------------------------------------------------------------------
export {
  analyzeGaps,
  buildCoverageMatrix,
  coverageForCorpus,
  coverageOf,
  suggestReplans,
} from "./coverage";

// -- credibility ---------------------------------------------------------------
export {
  corroborationComponent,
  domainTierComponent,
  hostOf,
  recencyComponent,
  registrableDomain,
  resolveDomainTier,
  retractionComponent,
  scoreSource,
  TIER_PRIORS,
} from "./credibility";
export type { SourceScoreInput, SourceScoreOutput } from "./credibility";

// -- extraction ----------------------------------------------------------------
export {
  captureEntities,
  captureSignals,
  claimKeywords,
  claimSharedTerms,
  claimSimilarity,
  classifyClaimKind,
  extractClaims,
  quantityKeys,
  scoreClaim,
} from "./extraction";
export type { ExtractionResult } from "./extraction";

// -- stance and verification ----------------------------------------------------
export {
  classifyStance,
  conflictSubject,
  directionWords,
  mixedDirections,
} from "./stance";
export type { StanceInput, StanceVerdict } from "./stance";
export {
  claimVectorOf,
  consistencyFromEdges,
  verifyClaims,
} from "./verification";
export type {
  EdgeLike,
  VerificationInput,
  VerificationResult,
  VerificationSource,
} from "./verification";

// -- synthesis, report and budget ----------------------------------------------
export { rankClaims, synthesizeDossier } from "./synthesis";
export type { SynthesisInput, SynthesisResult, SynthesisStats } from "./synthesis";
export {
  applyInlineMarkers,
  changelogBetween,
  compileReferences,
  renderDossierMarkdown,
} from "./report";
export type { PreviousRevisionMeta } from "./report";
export {
  BudgetController,
  createSpendStore,
  resolveBudget,
} from "./budget";
export type { DropCandidate, SpendStore } from "./budget";
