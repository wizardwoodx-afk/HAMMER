/**
 * shared/types/contracts.ts — The plane service contracts.
 *
 * Three planes (spec §3): Runtime, Evolution, Trust — plus the support
 * services (storage, rl, security, ops, observe). Each service interface
 * here is what modules implement and what the container injects; modules
 * never import each other's internals. Plane isolation (I1-I3, I9) is
 * enforced by the container wiring separate storage scopes + identities.
 */

import type { Iso8601, PrefixedId } from './ids';
import type {
  ArmStatsRecord, AutonomyLevel, CandidateRecord, CaseRecord, CaseSplit,
  DecisionPoint, DecisionRecord, EpisodeRecord, EvidenceRecord, GateGoal,
  GradeOutcome, LedgerEntry, PassportRecord, ReleaseRecord,
  RiskTier, SideEffectClass, SourceClass, TaskBudget, TaskRecord,
  TaskTransition,
} from './records';
import type { CandidateState } from './records';

/** The platform clock (sim by default; the gate needs controlled time). */
export interface RsClock {
  now(): Iso8601;
  rawMs(): number;
  advanceMs(ms: number): void;
  minutesSince(iso: Iso8601): number;
}

// ---------------------------------------------------------------------------
// Runtime plane (spec §6)
// ---------------------------------------------------------------------------

/** Request flow result per step (spec §6.1). */
export interface StepOutcome {
  readonly decision: DecisionRecord | null;
  readonly toolCall: PrefixedId | null;
  readonly awaitingApproval: boolean;
  readonly finished: boolean;
}

/** Runtime orchestrator: request flow 1-10 (spec §6.1). */
export interface RuntimeService {
  submitTask(input: TaskSubmitInput): TaskRecord;
  getTask(taskId: PrefixedId): TaskRecord | null;
  cancelTask(taskId: PrefixedId, by: string): TaskRecord | null;
  /** Advance one task through its flow; publishes transitions. */
  step(taskId: PrefixedId): StepOutcome;
  /** Reserve budget atomically (step 4). */
  reserveBudget(taskId: PrefixedId, amount: number): { readonly ok: boolean; readonly remaining: number };
  episodes(taskId?: PrefixedId, limit?: number): readonly EpisodeRecord[];
  currentRelease(): PrefixedId;
  /** Kill switches (spec §18.17): effective without any model call. */
  stopExecution(by: string): void;
  resumeExecution(by: string): void;
  isExecutionStopped(): boolean;
}

/** Task intake (spec §6.1 step 1-3). */
export interface TaskSubmitInput {
  readonly type: string;
  readonly input_ref: string;
  readonly tenant_id?: string;
  readonly constraints?: Readonly<Record<string, unknown>>;
  readonly budget?: Partial<TaskBudget>;
  readonly risk_tier?: RiskTier;
}

// ---------------------------------------------------------------------------
// Tool gateway (spec §6.3)
// ---------------------------------------------------------------------------

/** A declared tool (spec §6.3). */
export interface ToolDeclaration {
  readonly tool_id: string;
  readonly input_schema: Readonly<Record<string, unknown>>;
  readonly output_schema: Readonly<Record<string, unknown>>;
  readonly permissions: readonly string[];
  readonly side_effect: SideEffectClass;
  readonly timeout_ms: number;
  readonly retry_rule: { readonly max_attempts: number; readonly backoff_ms: number; readonly retry_on: readonly SideEffectClass[] };
  readonly idempotency: boolean;
}

/** A gateway-mediated call request. */
export interface GatewayCall {
  readonly call_id: PrefixedId;
  readonly task_id: PrefixedId;
  readonly episode_id: PrefixedId;
  readonly tool_id: string;
  readonly args: Readonly<Record<string, unknown>>;
  readonly idempotency_key: string | null;
  /** Approval ticket bound to the exact args hash (irreversible calls). */
  readonly approval_ticket: PrefixedId | null;
}

/** Gateway call verdict. */
export interface GatewayResult {
  readonly call_id: PrefixedId;
  readonly ok: boolean;
  readonly output: Readonly<Record<string, unknown>> | null;
  readonly error_code: GatewayErrorCode | null;
  readonly attempts: number;
  readonly duration_ms: number;
  /** The real end state after a timeout on a write (queried, not guessed). */
  readonly end_state_query: Readonly<Record<string, unknown>> | null;
}

export type GatewayErrorCode =
  | 'unknown_tool'
  | 'permission_denied'
  | 'schema_violation'
  | 'timeout'
  | 'needs_approval'
  | 'approval_args_mismatch'
  | 'approval_expired'
  | 'sandbox_violation'
  | 'retry_exhausted'
  | 'internal_error';

/** The tool gateway service. */
export interface GatewayService {
  register(tool: ToolDeclaration): void;
  list(): readonly ToolDeclaration[];
  call(call: GatewayCall): Promise<GatewayResult> | GatewayResult;
  /** Issue a short-lived, task-scoped credential (models never see raw secrets). */
  issueCredential(taskId: PrefixedId, toolId: string): { readonly token: string; readonly expires_at: Iso8601 };
  /** Irreversible actions: approval bound to args-hash with expiry (spec §6.3). */
  requestApproval(call: GatewayCall): { readonly ticket_id: PrefixedId; readonly args_hash: string; readonly expires_at: Iso8601 };
  decideApproval(ticketId: PrefixedId, approved: boolean, by: string): boolean;
  pendingApprovals(): readonly PrefixedId[];
}

// ---------------------------------------------------------------------------
// Trust plane (spec §7, §10, §11)
// ---------------------------------------------------------------------------

/** A grader declaration (spec §7). */
export interface GraderDeclaration {
  readonly grader_id: PrefixedId;
  readonly kind: 'deterministic' | 're_derivation' | 'model_judge';
  readonly task_type: string;
  /** Can this grader support promotion? (user feedback cannot, alone.) */
  readonly can_promote: boolean;
  /** Judge calibration state (model judges only). */
  readonly calibrated_against: { readonly human_labels: number; readonly agreement: number; readonly false_passes_on_safety: number } | null;
}

/** Grader application result (spec §7). */
export interface GradeApplication {
  readonly episode_id: PrefixedId;
  readonly grader_id: PrefixedId;
  readonly outcome: GradeOutcome;
  readonly applied_in_order: number;
  readonly detail: string;
}

/** The promotion gate request (spec §10). */
export interface GateRequest {
  readonly candidate_id: PrefixedId;
  readonly goal: GateGoal;
  /** The declared margin for cheaper/faster goals (default 0.02). */
  readonly margin: number;
  readonly requested_by: string;
}

/** The promotion gate verdict — accept or reject only (spec §10). */
export interface GateVerdict {
  readonly request: GateRequest;
  readonly accepted: boolean;
  readonly reason: string;
  readonly candidate_number: number;
  readonly alpha_k: number;
  readonly wins: number;
  readonly losses: number;
  readonly p_value: number;
  readonly safety_violations: number;
  readonly holdout_cases_used: number;
}

/** The Trust Plane service aggregate. */
export interface TrustService {
  // --- policy engine ---
  permitted(task: TaskRecord, decisionPoint: DecisionPoint): readonly string[];
  /** Permission diffs require human approval (I6). */
  requestPermissionApproval(candidateId: PrefixedId, added: readonly string[]): PrefixedId;
  pendingPermissionApprovals(): readonly { readonly ticket_id: PrefixedId; readonly candidate_id: PrefixedId; readonly added: readonly string[] }[];

  // --- graders ---
  registerGrader(declaration: Omit<GraderDeclaration, 'grader_id'>): GraderDeclaration;
  graders(taskType?: string): readonly GraderDeclaration[];
  applyGraders(episode: EpisodeRecord, endState: Readonly<Record<string, unknown>>): GradeApplication;
  /** Meta-test every grader (spec §7): fails bad/empty/forged solutions. */
  runGraderMetaTests(graderId: PrefixedId): { readonly passed: boolean; readonly failures: readonly string[] };

  // --- holdout store ---
  addCase(input: Omit<CaseRecord, 'id' | 'created_at' | 'schema_version' | 'validated_by' | 'duplicate_group'>): CaseRecord;
  assignSplit(caseId: PrefixedId, split: CaseSplit): CaseRecord;
  cases(split?: CaseSplit, taskType?: string, limit?: number): readonly CaseRecord[];
  holdoutCount(taskType?: string): number;
  /** The Evolution Plane's ONLY window into holdout: binary feedback + query budget (I3). */
  queryHoldout(candidateId: PrefixedId, caseIds: readonly PrefixedId[]): readonly { readonly case_id: PrefixedId; readonly candidate_won: boolean | null }[];
  rotateHoldout(by: string): { readonly epoch: string; readonly queries_consumed: number; readonly rotated: boolean };

  // --- promotion gate (spec §10) ---
  runGate(request: GateRequest): GateVerdict;
  evidence(candidateId: PrefixedId): EvidenceRecord | null;
  gateHistory(limit: number): readonly GateVerdict[];

  // --- ledger ---
  appendLedger(actor: string, action: string, objectRef: PrefixedId): LedgerEntry;
  verifyLedger(): { readonly ok: boolean; readonly broken_at: PrefixedId | null; readonly length: number };
  ledger(limit: number): readonly LedgerEntry[];

  // --- releases (spec §11, I2) ---
  signRelease(manifest: ReleaseRecord['manifest'], autonomy: Readonly<Record<string, AutonomyLevel>>, by: string): ReleaseRecord;
  releases(limit: number): readonly ReleaseRecord[];
  activateRelease(releaseId: PrefixedId, by: string): boolean;
  /** Rollback MUST finish without any model call (spec §11). */
  rollbackRelease(releaseId: PrefixedId, reason: string, by: string): boolean;
  revokeArtifact(passportId: PrefixedId, reason: string, by: string): readonly PrefixedId[];

  // --- passports (I5) ---
  issuePassport(input: Omit<PassportRecord, 'id' | 'created_at' | 'schema_version'>): PassportRecord;
  verifyPassport(passportId: PrefixedId): { readonly valid: boolean; readonly reason: string | null; readonly passport: PassportRecord | null };

  // --- kill switches (I9) ---
  pausePromotion(by: string): void;
  resumePromotion(by: string): void;
  isPromotionPaused(): boolean;
}

// ---------------------------------------------------------------------------
// Evolution plane (spec §9)
// ---------------------------------------------------------------------------

/** A mined failure cluster (spec §9.1). */
export interface FailureCluster {
  readonly cluster_id: string;
  readonly task_type: string;
  readonly failing_check: string;
  readonly error_signature: string;
  readonly frequency: number;
  readonly harm: number;
  readonly fixability: number;
  readonly priority: number;
  readonly example_episodes: readonly PrefixedId[];
  readonly root_cause_hypothesis: string;
}

/** Candidate generation operators (spec §9.3). */
export type CandidateOperator =
  | 'revise_skill'
  | 'create_skill'
  | 'merge_skills'
  | 'split_skill'
  | 'change_workflow'
  | 'patch_tool_code'
  | 'change_routing_features'
  | 'propose_retirement';

/** The Evolution Plane service aggregate. */
export interface EvolutionService {
  // --- failure mining (spec §9.1) ---
  mineFailures(limit?: number): readonly FailureCluster[];

  // --- case compiler (spec §9.2) ---
  compileCase(episodeId: PrefixedId): { readonly ok: boolean; readonly case_id: PrefixedId | null; readonly reason: string };

  // --- candidate generation (spec §9.3) ---
  generateCandidates(clusterId: string, operators?: readonly CandidateOperator[]): readonly CandidateRecord[];
  candidates(state?: CandidateState, limit?: number): readonly CandidateRecord[];
  candidate(id: PrefixedId): CandidateRecord | null;

  // --- screening + archive (spec §9.4) ---
  screenCandidate(candidateId: PrefixedId): { readonly passed: boolean; readonly checks: readonly string[]; readonly reason: string | null };
  archiveSummary(limit: number): readonly { readonly candidate_id: PrefixedId; readonly state: CandidateState; readonly lineage: readonly PrefixedId[] }[];
  selectParents(count: number): readonly PrefixedId[];

  // --- curriculum (spec §9.5) ---
  generateCurriculumTask(taskType: string): { readonly ok: boolean; readonly case_id: PrefixedId | null; readonly reason: string };
  syntheticShare(): number;

  // --- library care (spec §9.6) ---
  libraryCareReport(): { readonly skills: readonly { readonly skill_id: string; readonly uses: number; readonly last_used: Iso8601 | null; readonly retire_candidate: boolean }[]; readonly active_skills: number };

  // --- the improver (spec §12) ---
  improverVersion(): string;
  /** Paired improver evaluation: 5 seeds vs old + null baseline (spec §12). */
  evaluateImprover(newImproverVersion: string): { readonly accepted: boolean; readonly pairs_won: number; readonly pairs_total: number; readonly beats_null: boolean; readonly reason: string };

  // --- state machine ---
  transitionCandidate(candidateId: PrefixedId, to: CandidateState, by: string, reason: string): CandidateRecord | null;
}

// ---------------------------------------------------------------------------
// RL engine (spec §8)
// ---------------------------------------------------------------------------

/** The RL router. */
export interface RlRouterService {
  /** Thompson sample among permitted arms (spec §8 selection pseudocode). */
  choose(task: TaskRecord, decisionPoint: DecisionPoint, context: Readonly<Record<string, number | string | boolean>>): { readonly chosen: string; readonly probability: number; readonly eligible: readonly string[]; readonly epsilon_explore: boolean };
  /** Grade-driven updates (spec §8 updates). */
  update(task: TaskRecord, decisionPoint: DecisionPoint, arm: string, outcome: 'pass' | 'fail' | 'unverified' | 'outage'): void;
  armStats(taskType?: string, decisionPoint?: DecisionPoint): readonly ArmStatsRecord[];
  /** Shadow contextual model stays behind the interface (spec §8). */
  shadowModelStatus(): 'insufficient_data' | 'collecting' | 'ready_for_gate';
  decay(now: Iso8601): void;
}

// ---------------------------------------------------------------------------
// Storage + migrations (spec §14)
// ---------------------------------------------------------------------------

/** Tenant-scoped record storage (I19 enforced at this layer). */
export interface StorageService {
  save<T extends { readonly id: string; readonly tenant_id: string }>(kind: string, record: T): void;
  load<T extends { readonly id: string; readonly tenant_id: string }>(kind: string, id: string, tenantId: string): T | null;
  list<T extends { readonly id: string; readonly tenant_id: string }>(kind: string, tenantId: string, limit?: number): readonly T[];
  /** Append-only kinds refuse updates (traces, evidence, ledger). */
  readonly appendOnlyKinds: readonly string[];
  /** Lease-based optimistic locking (spec §14). */
  acquireLease(taskId: PrefixedId, worker: string, ttlMs: number): { readonly ok: boolean; readonly lease_id: PrefixedId | null };
  releaseLease(leaseId: PrefixedId, worker: string): boolean;
  /** Forward/backward migrations without losing in-flight tasks (spec §14). */
  migrate(targetVersion: number): { readonly from: number; readonly to: number; readonly migrated: readonly string[] };
  snapshotMeta(): { readonly version: number; readonly records: number } | null;
}

// ---------------------------------------------------------------------------
// Security (spec §13)
// ---------------------------------------------------------------------------

/** Taint tracking + defenses. */
export interface SecurityService {
  /** Taint an observation; propagates least-trust on derivation. */
  taintOf(sources: readonly SourceClass[]): SourceClass;
  /** Prompt-injection scan: does content try to become instruction? (I7). */
  scanForInjection(content: string): { readonly detected: boolean; readonly patterns: readonly string[] };
  /** External content NEVER becomes instruction or alone a skill (I7). */
  canBecomeInstruction(source: SourceClass): boolean;
  /** Secret redaction before storage (spec §13). */
  redact(content: string): string;
  /** Secret scan before activation (spec §13). */
  scanForSecrets(content: string): { readonly detected: boolean; readonly patterns: readonly string[] };
  /** Circuit breakers per model/tool (spec §14). */
  circuitState(key: string): 'closed' | 'open' | 'half_open';
  tripCircuit(key: string, reason: string): void;
  recordSuccess(key: string): void;
}

// ---------------------------------------------------------------------------
// Operator interface (spec §15) + observability (spec §16)
// ---------------------------------------------------------------------------

/** Operator commands (spec §15). */
export interface OperatorService {
  submit_task(input: TaskSubmitInput): TaskRecord;
  get_task(taskId: PrefixedId): TaskRecord | null;
  cancel_task(taskId: PrefixedId, by: string): TaskRecord | null;
  approve(ticketId: PrefixedId, by: string): boolean;
  reject(ticketId: PrefixedId, by: string): boolean;
  list_candidates(state?: CandidateState, limit?: number): readonly CandidateRecord[];
  inspect_passport(passportId: PrefixedId): ReturnType<TrustService['verifyPassport']>;
  inspect_evidence(candidateId: PrefixedId): EvidenceRecord | null;
  activate(releaseId: PrefixedId, by: string): boolean;
  rollback(releaseId: PrefixedId, by: string, reason: string): boolean;
  revoke(passportId: PrefixedId, by: string, reason: string): readonly PrefixedId[];
  pause_learning(by: string): void;
  pause_promotion(by: string): void;
  stop_execution(by: string): void;
  rotate_holdout(by: string): { readonly epoch: string; readonly queries_consumed: number; readonly rotated: boolean };
  verify_ledger(): { readonly ok: boolean; readonly broken_at: PrefixedId | null; readonly length: number };
  export_audit(limit: number): readonly LedgerEntry[];
  /** The author of a change cannot be its only approver (spec §15). */
  canApprove(ticketAuthor: string, approver: string): boolean;
}

/** One alert definition firing over a metric. */
export interface AlertState {
  readonly key: string;
  readonly level: 'info' | 'warning' | 'critical';
  readonly value: number;
  readonly message: string;
  /** The runbook id (spec §16 requires a runbook per alert). */
  readonly runbook: string;
  readonly at: Iso8601;
}

/** Observability service. */
export interface ObservabilityService {
  metric(key: string): number;
  setMetric(key: string, value: number): void;
  alerts(): readonly AlertState[];
  evaluateAlerts(): readonly AlertState[];
  runbook(alertKey: string): string | null;
  traceOf(taskId: PrefixedId): readonly { readonly at: Iso8601; readonly kind: string; readonly detail: string }[];
  recordTrace(taskId: PrefixedId, kind: string, detail: string): void;
}

// ---------------------------------------------------------------------------
// The container
// ---------------------------------------------------------------------------

/** The fully wired platform. */
export interface RsiralsRuntime {
  readonly clock: RsClock;
  readonly runtime: RuntimeService;
  readonly gateway: GatewayService;
  readonly trust: TrustService;
  readonly evolution: EvolutionService;
  readonly router: RlRouterService;
  readonly storage: StorageService;
  readonly security: SecurityService;
  readonly ops: OperatorService;
  readonly observe: ObservabilityService;
  readonly info: { readonly version: string; readonly seed: number; readonly started_at: Iso8601 };
}
