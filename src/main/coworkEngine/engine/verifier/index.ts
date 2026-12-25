/**
 * Verifier module barrel — the three-horizon Verifier Loop (Spec §5.4 U4).
 *
 * Public surface (explicit named exports only, CONVENTIONS §8):
 * - Factory: {@link createVerifier} → {@link Verifier} facade.
 * - Horizon 1 (per step): {@link InnerVerifier}, {@link summarizeInner},
 *   {@link foldStepChecks}, {@link strictFailureLines}, {@link failedCheckKinds},
 *   {@link strictCheckStatus}, {@link emptyInnerSummary}.
 * - Horizon 2 (per run): {@link OuterVerifier}, {@link collectEvidence},
 *   {@link localPreChecks}, {@link localFailureLines}, {@link reconcile},
 *   {@link isWorldChangingTool}, {@link joinWorkspacePath},
 *   {@link extractStepPaths}, {@link describeGradeFailure}.
 * - Horizon 3 (across runs): {@link MetaMiner}, {@link mineActionSequences},
 *   {@link buildActionChain}, {@link isContiguousSubsequence},
 *   {@link foldFailureRecords}, {@link clusterBySignature},
 *   {@link buildFailureSignature}, {@link firstErrorToken},
 *   {@link proposalKindFor}, {@link buildProposalDescription},
 *   {@link sequenceClusters}, {@link runRecordFallback}.
 * - Rubric fragments: {@link GRADER_SYSTEM}, {@link EVIDENCE_FORMAT},
 *   {@link buildGraderUser}, {@link buildPlanTable}, {@link buildRepairHint},
 *   {@link clampModelGrade}.
 * - All contract types from `./types`.
 */

export { createVerifier } from "./createVerifier";
export type { Verifier } from "./createVerifier";

export { InnerVerifier, summarizeInner, foldStepChecks, strictFailureLines, failedCheckKinds, strictCheckStatus, emptyInnerSummary, innerPassRate, stepIdsWithFailures } from "./inner";
export { ChecksEvaluatedShape, VerifierInnerShape } from "./inner";

export { OuterVerifier, collectEvidence, localPreChecks, localFailureLines, reconcile, isWorldChangingTool, joinWorkspacePath, extractStepPaths, describeGradeFailure, explainEvidence } from "./outer";
export {
  EVIDENCE_FILE_MAX_BYTES,
  MAX_EVIDENCE_FILES,
  EVIDENCE_EXCERPT_CHARS,
  MAX_ARTIFACT_REFS,
  MAX_EVIDENCE_LINES,
} from "./outer";

export { GRADER_SYSTEM, GRADING_RUBRIC, EVIDENCE_FORMAT, buildGraderUser, buildPlanTable, buildRepairHint, clampModelGrade, OuterGradeModelSchema } from "./rubrics";
export {
  NOTES_MAX_CHARS,
  EVIDENCE_GAPS_MAX,
  SUGGESTED_FIX_MAX_CHARS,
  EVIDENCE_GAP_MAX_CHARS,
  GRADER_MAX_TOKENS,
  ANSWER_PROMPT_MAX_CHARS,
} from "./rubrics";
export type { GraderPromptInput, RepairHintInput, OuterGradeModel } from "./rubrics";

export { MetaMiner, foldFailureRecords, clusterBySignature, buildFailureSignature, firstErrorToken, proposalKindFor, buildProposalDescription, buildCheckTemplate, buildPolicyDraft, buildEvalCase, artifactFor, sequenceClusters, lessonContent, lessonOccurrences, clusterIdFor, lessonIdFor, runRecordFallback } from "./meta";
export type { FailureRecord, InternalCluster } from "./meta";
export { DEFAULT_MINE_LIMIT, SEQUENCE_RUN_LIMIT, MINE_MAX_RUNS, MAX_SAMPLE_RUNS, MAX_SKILL_PROPOSALS, LESSON_LOOKBACK } from "./meta";

export { mineActionSequences, buildActionChain, isContiguousSubsequence, isRetryEcho, describeChain, sequenceToSkillOutline } from "./metaSequences";
export type { SequenceRunInput, SequenceMiningOptions, MinedSequence } from "./metaSequences";

export {
  EMPTY_EVENT_READER,
  toLedgerEvents,
  orderedLedgerEvents,
} from "./types";
export type {
  VerifierInnerPayload,
  VerifierOuterGradePayload,
  VerifierMetaFoundPayload,
  VerifierEvents,
  ReaderEvent,
  LedgerEventInput,
  EventReader,
  VerifierDeps,
  StepCheckResultInput,
  StrictFailure,
  InnerSummary,
  StepCheckFold,
  StepTally,
  PromisedFileCheck,
  WorldChangingStepCheck,
  ObservationDigest,
  OuterEvidence,
  CollectEvidenceInput,
  LocalFailureKind,
  LocalFailure,
  LocalVerdict,
  ModelGrade,
  GradeInput,
  GradeOutcome,
  ProposalKind,
  FailureCluster,
  ClusterArtifact,
  CheckTemplate,
  EvalCase,
  SkillOutline,
  MineInput,
  MineStats,
  MineResult,
} from "./types";
