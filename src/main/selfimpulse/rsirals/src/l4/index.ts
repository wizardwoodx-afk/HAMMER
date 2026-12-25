/**
 * L4 module barrel: Darwin Gödel Machine harness evolution
 * (arXiv:2505.22954) + ReHarness guardrails (arXiv:2610.12668).
 * Cross-layer dependencies flow ONLY through src/l4/ports.ts.
 */
export { parseL4Config, L4ConfigSchema, type L4Config } from './config.js';
export {
  ArchiveError,
  VariantNotFoundError,
  PatchValidationError,
  PatchScopeViolationError,
  BenchmarkFrozenError,
  BenchmarkIntegrityError,
  GateRejectedError,
  ApprovalRequiredError,
  TamperError,
  BlobIntegrityError,
  EvolutionLoopError,
  CheckpointError,
} from './errors.js';
export type {
  ModelClient,
  ApprovalGate,
  AuditLogPort,
  HarnessSourceStore,
  BenchmarkExecutor,
  BenchmarkTaskOutcome,
} from './ports.js';
export {
  VariantStatusSchema,
  PatchKindSchema,
  VariantPatchSchema,
  BenchmarkScoreSchema,
  VariantRecordSchema,
  ArchiveQuerySchema,
  PatchProposalSchema,
  SuiteEvalReportSchema,
  RegressionDeltaSchema,
  ComparisonReportSchema,
  GateDecisionSchema,
  EvolutionCheckpointSchema,
  ROOT_VARIANT_ID,
  type VariantStatus,
  type PatchKind,
  type VariantPatch,
  type BenchmarkScore,
  type VariantRecord,
  type ArchiveQuery,
  type PatchProposal,
  type SuiteEvalReport,
  type RegressionDelta,
  type ComparisonReport,
  type GateDecision,
  type EvolutionCheckpoint,
} from './schemas.js';
export * from './archive/index.js';
export * from './patching/index.js';
export * from './evaluation/index.js';
export * from './selection/index.js';
export * from './evolution/index.js';
export * from './audit/index.js';
export * from './gate/index.js';
