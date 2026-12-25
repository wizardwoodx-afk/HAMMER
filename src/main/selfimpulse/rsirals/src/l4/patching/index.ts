/** Barrel for the L4 patching module (self-modification, DGM arXiv:2505.22954). */
export {
  PatchScopeGuard,
  inferPatchKind,
  scorePatchRisk,
  normalizeDiffPath,
  FORBIDDEN_PATH_PREFIXES,
  SECRET_FILE_PATTERNS,
  type ScopeLimits,
  type ScopeViolation,
  type ScopeCheckResult,
} from './scope-guard.js';
export {
  PatchApplier,
  type PatchLimits,
  type AppliedPatch,
  type ValidateOnlyResult,
} from './patch-applier.js';
export {
  PatchProposer,
  extractDiff,
  type ProposeOptions,
  type ProposalResult,
  type ExtractedDiff,
} from './patch-proposer.js';
export {
  parseDiff,
  applyDiff,
  groupHunksByFile,
  normalizeDiffPathSafe,
  parseMultiFileDiff,
  groupChunksByFile,
  isPureAddition,
  type DiffChunk,
} from './diff-util.js';
export {
  PatchCritic,
  parseCritique,
  type CritiqueInput,
  type CritiqueResult,
  type CritiqueIssue,
  type CritiqueVerdict,
  type ParsedCritique,
} from './critique.js';
export { PatchReverter, invertChunk, type RevertResult } from './revert.js';
