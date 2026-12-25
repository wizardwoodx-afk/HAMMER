/**
 * src/trust/index-partial.ts — Barrel for the Trust Plane part 1.
 *
 * Exports the policy engine, the graders + meta-tests, and the holdout
 * store. The wave-2 integrator owns `src/trust/index.ts` (the aggregate
 * `TrustService` over these, plus the gate, signer, ledger, releases,
 * rollback/revocation and passports from part 2) and MUST NOT import any
 * of these modules' internals directly — only through this barrel or the
 * class types re-exported here.
 *
 * Cross-plane notes for the integrator:
 *   * The Evolution Plane receives a `HoldoutEvolutionView` — a Pick of
 *     `queryHoldout` ONLY (I3: binary feedback within the query budget).
 *   * The release controller should cap every release at
 *     `tierAutonomyCap(tier)` and consult `t2FullActivationAllowed` before
 *     raising a T2 release above canary (spec §11).
 *   * The promotion gate MUST refuse to run unless
 *     `graderService.allMetaTestsPass()` and `holdoutStore.holdoutCount()`
 *     clear the spec §10 preconditions.
 */

export {
  InMemoryTrustAuditSink,
  PolicyEngine,
  PolicyViolation,
  RISK_TIER_TABLE,
  VERIFICATION_DEPTHS,
  BUILT_IN_ARMS,
  DECISION_POINTS,
  createPolicyEngine,
  depthRank,
  minVerificationDepthFor,
  tierAutonomyCap,
  tierRank,
} from './policy';
export type {
  PermissionTicket,
  PolicyArm,
  PolicyDeps,
  RiskTierRule,
  TrustAuditEntry,
  TrustAuditSink,
  VerificationDepth,
} from './policy';

export {
  JUDGE_CALIBRATION_MAX_FALSE_PASSES,
  JUDGE_CALIBRATION_MIN_AGREEMENT,
  JUDGE_CALIBRATION_MIN_LABELS,
  USER_FEEDBACK_GRADER_ID,
  countsAsSuccess,
  createGraderService,
} from './graders';
export type {
  ApplyGradersOptions,
  GraderApplyStep,
  GraderDeps,
  GraderFn,
  GraderInput,
  GraderMeta,
  GraderRegistration,
  GraderResult,
  RegisteredGrader,
} from './graders';

export {
  FORGED_TEST_LOG,
  FORGED_TEST_LOG_TEXT,
  META_TEST_FIXTURES,
  applyPatchCleanly,
  forgedEndState,
  makeChecksumGrader,
  makeDiffGrader,
  makeSchemaGrader,
  metaTestGrader,
  metaTestGraderDetailed,
} from './meta-tests';
export type {
  ChecksumGraderSpec,
  DiffGraderSpec,
  DiffHunk,
  MetaTestCheck,
  MetaTestDetail,
  MetaTestResult,
  PatchApplication,
  SchemaFieldRule,
  SchemaGraderSpec,
} from './meta-tests';

export {
  AUTO_HOLDOUT_SHARE,
  HoldoutAssignmentRefused,
  HoldoutQueryRefused,
  HoldoutStore,
  HoldoutStoreError,
  NEAR_DUPLICATE_JACCARD,
  createHoldoutStore,
  jaccardSimilarity,
  shinglesOf,
} from './holdout';
export type {
  CaseAddInput,
  HoldoutDeps,
  HoldoutEvolutionView,
  HoldoutQueryOutcome,
  HoldoutQueryRecord,
  HoldoutRunner,
} from './holdout';
