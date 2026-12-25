/**
 * @cowork/engine — skillforge: public surface.
 *
 * Pure authoring, versioning, linting, lineage, export, search and metrics
 * for skills. Every capability is injected (clock, ids, signing key, config);
 * nothing here reads a clock, a file or the network. The existing `skills`
 * module remains the loader/retrieval/capture owner; this module owns only
 * the authoring lifecycle and meets it at the `SkillFile` adapter boundary.
 */

// -- contracts ---------------------------------------------------------------
export type {
  BodySection,
  CompatRange,
  Deprecation,
  DraftStage,
  EmbeddedTest,
  ExpectationKind,
  ImportConflictPolicy,
  ImportPlan,
  JsonObject,
  JsonValue,
  LeaderboardEntry,
  LineageEdgeRecord,
  LineageRelation,
  LineageTreeNode,
  LintFinding,
  LintReport,
  LintSeverity,
  Millis,
  ParamDescriptor,
  ParamType,
  PermissionScope,
  PublishStage,
  PublishedVersion,
  ScoreComponent,
  SearchFacets,
  SearchHit,
  SearchResponse,
  SkillAuthor,
  SkillBundle,
  SkillDraftRecord,
  SkillKind,
  SkillManifest,
  SkillStats,
  TestExpectation,
  VerifyResult,
  VersionSelector,
} from "./types";
export {
  BASE_PERMISSION_SCOPES,
  BUNDLE_FORMAT,
  ELEVATED_PERMISSION_SCOPES,
  LINEAGE_RELATIONS,
  SKILL_KINDS,
  isElevatedScope,
  isPermissionScope,
} from "./types";

// -- config + errors ---------------------------------------------------------
export type { SkillForgeConfig } from "./config";
export {
  BODY_SOFT_WARN_CHARS,
  DEFAULT_SKILLFORGE_CONFIG,
  MS_PER_DAY,
  RESERVED_SKILL_NAMES,
  SEMVER_PATTERN,
  SKILL_NAME_PATTERN,
  resolveSkillForgeConfig,
} from "./config";
export { SKILLFORGE_ERROR_CODES, skillforgeError } from "./errors";
export type { SkillForgeErrorCode } from "./errors";

// -- hashing + text ----------------------------------------------------------
export {
  canonicalJson,
  deriveSigningKey,
  hmacSha256Hex,
  sha256Hex,
  signChecksum,
} from "./hash";
export {
  STOPWORDS,
  boundedLevenshtein,
  buildSnippet,
  cosineSimilarity,
  termFrequencies,
  tokenize,
  tokenizeIdentifier,
  trigramSimilarity,
  trigrams,
} from "./text";

// -- semver ------------------------------------------------------------------
export type { SemVer, SemverBump, VersionSelectorLike } from "./semver";
export {
  bumpBetween,
  bumpVersion,
  compareSemVer,
  compareVersionStrings,
  formatSemVer,
  parseRange,
  parseSemVer,
  parseSemVerLoose,
  resolveFromCandidates,
  satisfiesRange,
} from "./semver";

// -- authoring ---------------------------------------------------------------
export type { AuthoringDeps, Reference, SkillDraftInput } from "./authoring";
export {
  bodySize,
  contentHash,
  createDraft,
  createManifest,
  fromSkillFile,
  missingReferences,
  parseBodySections,
  renderSections,
  scanReferences,
  toSkillFile,
  validateDraftInput,
} from "./authoring";

// -- lint --------------------------------------------------------------------
export type { LintContext } from "./lint";
export { LINT_RULE_NAMES, lintDraft } from "./lint";

// -- lineage -----------------------------------------------------------------
export type { LineageDeps, LineageEdgeInput, LineageMetadata } from "./lineage";
export { LineageGraph, lineageTreeJson } from "./lineage";

// -- export ------------------------------------------------------------------
export type { BundleInput, ImportContext } from "./export";
export { bundleSignature, createBundle, planImport, verifyBundle } from "./export";

// -- search ------------------------------------------------------------------
export type { SearchIndex } from "./search";
export { buildSearchIndex, facetValues, searchSkills } from "./search";

// -- metrics -----------------------------------------------------------------
export type { LeaderboardQuery, LeaderboardSortBy } from "./metrics";
export {
  LAPLACE_ALPHA,
  LEADERBOARD_WEIGHTS,
  blendedScore,
  ewmaFold,
  leaderboard,
  mean,
  percentile,
  pushSample,
  quantizeRate,
  recencyWeight,
  smoothedSuccessRate,
} from "./metrics";

// -- facade ------------------------------------------------------------------
import type { SkillForgeConfig } from "./config";
import type { JsonObject } from "./types";
import { resolveSkillForgeConfig } from "./config";
import { deriveSigningKey } from "./hash";
import type { SkillDraftInput } from "./authoring";
import { createDraft } from "./authoring";

/** Dependencies for a configured Skill Forge facade. */
export interface SkillForgeDeps {
  readonly now: () => number;
  readonly newId: (prefix: string) => string;
  readonly dataDir: string;
  readonly config?: Partial<SkillForgeConfig>;
}

/** A configured Skill Forge facade. */
export interface SkillForge {
  readonly config: SkillForgeConfig;
  readonly signingKey: Uint8Array;
  /** Author and validate a draft with the bound clock and id generator. */
  draft(input: SkillDraftInput): import("./types").SkillDraftRecord;
  /** A JSON-safe summary of the facade configuration. */
  describe(): JsonObject;
}

/**
 * Bind config, clock, id generator and signing key into one facade.
 *
 * @param deps - injected capabilities.
 */
export function createSkillForge(deps: SkillForgeDeps): SkillForge {
  const config = resolveSkillForgeConfig(deps.config);
  return {
    config,
    signingKey: deriveSigningKey(deps.dataDir),
    draft: (input) => createDraft(input, { now: deps.now, newId: deps.newId, config }),
    describe: () => ({
      maxSections: config.maxSections,
      maxBodyChars: config.maxBodyChars,
      maxTests: config.maxTests,
      searchMaxHits: config.searchMaxHits,
      metricsWindowDays: config.metricsWindowDays,
    }),
  };
}
