/**
 * Run coordinator (blueprint Â§4, Â§14): the bounded plan/execute loop.
 *
 * One coordinator instance owns all runs. Per-run state is serialized: only
 * one drive loop per run, one action at a time. The model decides among
 * PERMITTED steps; policy authorizes every action; approvals bind to exact
 * digests; verification runs after writes; budgets and loop detection stop
 * the loop. The loop never runs unattended external writes.
 */

import {
  CoWorkError,
  computeActionDigest,
  describeTargets,
  deriveRunTitle,
  digestEquals,
  idempotencyKey,
  makeActionIntent,
  newInvocationId,
  nowIso,
  parseEventPayload,
  transitionRun,
  toCoWorkError,
  type ActionIntent,
  type ActionIntentRecord,
  type ActionProposal,
  type CompletionCheck,
  type IsoTimestamp,
  type ModelConfig,
  type PlanContract,
  type PlanDefinition,
  type OperationClass,
  type ResourceTarget,
  type RunBudget,
  type RunEventEnvelope,
  type RunEventType,
  type RunRecord,
  type ToolCallProposalValue,
} from "@co-think/contracts";
import {
  ApprovalBroker,
  LoopDetector,
  errorClassOf,
  buildInitialContract,
  contractFromPlan,
  operationClassesForPlan,
  reviewContractChange,
  type CapabilityLedger,
  type GrantStore,
} from "@co-think/policy";
import type {
  ActionIntentRepository,
  ArtifactRepository,
  EventStore,
  InvocationRepository,
  PlanVersionRepository,
  ProvenanceRepository,
  RecoveryCardRepository,
  RunRepository,
  SettingsRepository,
  UsageRepository,
} from "@co-think/storage";
import type { ArtifactVerificationRepository } from "@co-think/storage";
import { buildBuiltinRegistry, executeToolCall, ToolRegistry } from "@co-think/tools";
import type { ApprovalPolicySettings } from "@co-think/contracts";
import type { ModelGateway } from "@co-think/providers";
import type { Capability, POLICY_VERSION } from "@co-think/contracts";
import { PolicyEngine } from "@co-think/policy";
import type { SkillRegistry } from "@co-think/skills";
import { ContextBuilder, renderPlanText, selectWithinBudget, APP_POLICY_ITEM_ID } from "./context-builder.js";
import { BudgetTracker } from "./budgets.js";
import { PlanValidationError, validatePlan, type PlanValidationContext } from "./plan-validator.js";
import { RunScheduler } from "./scheduler.js";
import { registerBuiltinChecks, VerifierRegistry } from "./verifier.js";
import { ArtifactService } from "./artifact-service.js";
import { compareLocalWrite, type RecoveryChoice } from "./recovery-manager.js";
import type { StepExecutionStatus } from "./scheduler.js";

export interface CoordinatorEventSink {
  (envelope: RunEventEnvelope): void;
}

export interface CoordinatorDeps {
  readonly events: EventStore;
  readonly runs: RunRepository;
  readonly plans: PlanVersionRepository;
  readonly actions: ActionIntentRepository;
  readonly invocations: InvocationRepository;
  readonly artifacts: ArtifactRepository;
  readonly provenance: ProvenanceRepository;
  readonly verifications: ArtifactVerificationRepository;
  readonly usage: UsageRepository;
  readonly cards: RecoveryCardRepository;
  readonly settings: SettingsRepository;
  readonly grants: GrantStore;
  readonly capabilities: CapabilityLedger;
  readonly gateway: ModelGateway;
  readonly skills: SkillRegistry;
  readonly policyEngine: PolicyEngine;
  readonly approvalBroker: ApprovalBroker;
  readonly approvalSettings: ApprovalPolicySettings;
  readonly modelConfig: () => ModelConfig;
  readonly onEvent?: CoordinatorEventSink;
  readonly appVersion: string;
}

interface RunState {
  readonly run: RunRecord;
  scheduler: RunScheduler | null;
  plan: PlanDefinition | null;
  contract: PlanContract | null;
  budget: BudgetTracker | null;
  controller: AbortController;
  historicalSummary: string | null;
  loopDetector: LoopDetector;
  modelCallCount: number;
  repairAttempts: number;
  lastPlanRevision: number;
  pendingActionId: string | null;
  pauseRequested: boolean;
}

export class CoordinatorError extends CoWorkError {
  constructor(code: Parameters<typeof makeCoordinatorError>[0], message: string, userSafeMessage: string) {
    super({ code, message, userSafeMessage });
    this.name = "CoordinatorError";
  }
}

function makeCoordinatorError(code: "run/invalid-transition" | "run/not-running" | "run/unknown" | "common/invalid-state" | "plan/revision-conflict") {
  return code;
}

const MAX_PLAN_REPAIRS = 2;
const APPROVAL_TTL_SECONDS_DEFAULT = 900;

export class RunCoordinator {
  private readonly deps: CoordinatorDeps;
  private readonly verifier: VerifierRegistry;
  private readonly artifactService: ArtifactService;
  private readonly states = new Map<string, RunState>();
  private readonly loops = new Map<string, Promise<void>>();

  constructor(deps: CoordinatorDeps) {
    this.deps = deps;
    this.verifier = new VerifierRegistry();
    registerBuiltinChecks(this.verifier);
    this.artifactService = new ArtifactService({
      artifacts: deps.artifacts,
      provenance: deps.provenance,
      verifications: deps.verifications,
      verifier: this.verifier,
      modelConfigSummary: null,
    });
    deps.approvalBroker.onExpiry((record) => this.handleApprovalExpiry(record));
  }

  /* ---------------------------------------------------------------- *
   * Lifecycle entry points (called by RunService)
   * ---------------------------------------------------------------- */

  createRun(goal: string, budget?: RunBudget): RunRecord {
    const at = nowIso();
    const record: RunRecord = {
      id: `run-${crypto.randomUUID()}`,
      title: deriveRunTitle(goal),
      goal,
      status: "created",
      createdAt: at as IsoTimestamp,
      updatedAt: at as IsoTimestamp,
      modelConfigRef: null,
      contractVersion: 0,
      generation: 1,
      budget: budget ?? { maxToolCalls: 60, maxModelCalls: 40, maxWallTimeSeconds: 900, maxOutputBytes: 5_242_880, maxCostMicros: null },
    };
    this.deps.runs.create(record);
    this.emit(record.id, "run.created", { title: record.title, goal: record.goal, budget: record.budget }, at);
    return record;
  }

  async startRun(runId: string): Promise<void> {
    const run = this.requireRun(runId);
    this.transition(run, "planning", "user requested start");
    const state = this.ensureState(run);
    state.modelCallCount += 1;
    const manifest = this.buildPlanningManifest(state, run);
    try {
      const proposal = await this.deps.gateway.plan(
        {
          goal: run.goal,
          manifest,
          toolCatalog: this.staticCatalog(),
          budget: { maxToolCalls: run.budget.maxToolCalls, maxModelCalls: run.budget.maxModelCalls, maxWallTimeSeconds: run.budget.maxWallTimeSeconds },
          workspaceScopes: this.deps.grants.active().map((grant) => grant.canonicalRoot),
          schemaDescription: "Produce the plan JSON described below.",
        },
        { runId, purpose: "plan", signal: state.controller.signal, maxOutputTokens: 4096 },
        this.deps.modelConfig(),
      );
      this.recordModelUsage(runId, "plan");
      await this.proposePlan(state, run, proposal.plan, proposal.rationaleSummary, "model");
    } catch (error) {
      this.failPlanning(run, error);
      throw error;
    }
  }

  /**
   * Start a run from an already-compiled typed plan (playbooks, routines,
   * deterministic templates). The plan still goes through the same validation
   * and the same user approval gate; nothing about this path skips consent.
   */
  async startFromPlan(runId: string, generation: import("@co-think/contracts").PlanGeneration, rationale: string): Promise<void> {
    const run = this.requireRun(runId);
    this.transition(run, "planning", "typed plan supplied");
    const state = this.ensureState(run);
    await this.proposePlan(state, run, generation, rationale, "user");
  }

  approvePlan(runId: string, revision: number): void {
    const run = this.requireRun(runId);
    const state = this.ensureState(run);
    if (state.plan === null || state.lastPlanRevision !== revision) {
      throw new CoordinatorError("plan/revision-conflict", `plan revision mismatch: have ${state.lastPlanRevision}, got ${revision}`, "The plan changed; review the latest version.");
    }
    const at = nowIso();
    const contract = buildInitialContract({
      runId,
      revision,
      plan: state.plan,
      writePolicy: this.deps.settings.get("writePolicy") as PlanContract["writePolicy"] ?? "preview-approve",
      maxCostMicros: run.budget.maxCostMicros,
      deadline: null,
    });
    state.contract = contract;
    state.scheduler = new RunScheduler(state.plan);
    this.deps.runs.updateContractVersion(runId, revision, at);
    this.emit(runId, "plan.approved", { revision, contractJson: JSON.stringify(contract), approvedAt: at }, at);
    this.emit(runId, "contract.updated", {
      revision,
      addedRoots: [...contract.roots],
      removedRoots: [],
      addedOperationClasses: [...contract.allowedOperationClasses],
      removedOperationClasses: [],
      requiresUserConsent: false,
    }, at);
    this.transition(run, "ready", "plan approved");
    this.transition(run, "running", "starting execution");
    this.driveDetached(runId);
  }

  async rejectPlan(runId: string, feedback: string): Promise<void> {
    const run = this.requireRun(runId);
    const state = this.ensureState(run);
    const at = nowIso();
    const revision = state.lastPlanRevision;
    this.emit(runId, "plan.rejected", { revision, feedback: feedback.slice(0, 4000) }, at);
    if (state.repairAttempts >= MAX_PLAN_REPAIRS) {
      this.transition(run, "blocked", "plan rejected repeatedly; awaiting user input");
      this.emit(runId, "run.blocked", { code: "plan/invalid-schema", reason: "plan rejected too many times", needs: ["user-input"] }, at);
      return;
    }
    state.repairAttempts += 1;
    this.transition(run, "planning", "plan rejected; one repair attempt");
    const manifest = this.buildPlanningManifest(state, run);
    try {
      const proposal = await this.deps.gateway.plan(
        {
          goal: `${run.goal}\n\nUSER FEEDBACK ON THE PREVIOUS PLAN (address it): ${feedback}`,
          manifest,
          toolCatalog: this.staticCatalog(),
          budget: { maxToolCalls: run.budget.maxToolCalls, maxModelCalls: run.budget.maxModelCalls, maxWallTimeSeconds: run.budget.maxWallTimeSeconds },
          workspaceScopes: this.deps.grants.active().map((grant) => grant.canonicalRoot),
          schemaDescription: "Produce the plan JSON described below.",
        },
        { runId, purpose: "plan", signal: state.controller.signal, maxOutputTokens: 4096 },
        this.deps.modelConfig(),
      );
      this.recordModelUsage(runId, "plan");
      await this.proposePlan(state, run, proposal.plan, proposal.rationaleSummary, "model");
    } catch (error) {
      this.failPlanning(run, error);
      throw error;
    }
  }

  async revisePlan(runId: string, instruction: string): Promise<void> {
    const run = this.requireRun(runId);
    const state = this.ensureState(run);
    if (state.plan === null) {
      throw new CoordinatorError("common/invalid-state", "no plan to revise", "There is no plan to revise yet.");
    }
    this.transition(run, "planning", "user requested revision");
    const manifest = this.buildPlanningManifest(state, run);
    try {
      const proposal = await this.deps.gateway.plan(
        {
          goal: `${run.goal}\n\nUSER REVISION INSTRUCTION: ${instruction}`,
          manifest,
          toolCatalog: this.staticCatalog(),
          budget: { maxToolCalls: run.budget.maxToolCalls, maxModelCalls: run.budget.maxModelCalls, maxWallTimeSeconds: run.budget.maxWallTimeSeconds },
          workspaceScopes: this.deps.grants.active().map((grant) => grant.canonicalRoot),
          schemaDescription: "Produce the plan JSON described below.",
        },
        { runId, purpose: "plan", signal: state.controller.signal, maxOutputTokens: 4096 },
        this.deps.modelConfig(),
      );
      this.recordModelUsage(runId, "plan");
      await this.proposePlan(state, run, proposal.plan, proposal.rationaleSummary, "user");
    } catch (error) {
      this.failPlanning(run, error);
      throw error;
    }
  }

  extendContract(runId: string, newContract: PlanContract): void {
    const run = this.requireRun(runId);
    const state = this.ensureState(run);
    if (state.contract === null) {
      throw new CoordinatorError("common/invalid-state", "no active contract", "Approve a plan first.");
    }
    const diff = reviewContractChange(state.contract, newContract);
    const at = nowIso();
    if (diff.expandsScope) {
      // This call IS the explicit user consent path (blueprint Â§17.1).
      state.contract = { ...newContract, approvedAt: at, revision: newContract.revision };
      this.deps.runs.updateContractVersion(runId, newContract.revision, at);
      this.emit(runId, "contract.updated", {
        revision: newContract.revision,
        addedRoots: diff.changes.filter((change) => change.kind === "added-root").map((change) => change.detail),
        removedRoots: diff.changes.filter((change) => change.kind === "removed-root").map((change) => change.detail),
        addedOperationClasses: diff.changes.filter((change) => change.kind === "added-operation").map((change) => change.detail),
        removedOperationClasses: diff.changes.filter((change) => change.kind === "removed-operation").map((change) => change.detail),
        requiresUserConsent: true,
      }, at);
      return;
    }
    state.contract = { ...newContract, approvedAt: state.contract.approvedAt };
    this.deps.runs.updateContractVersion(runId, newContract.revision, at);
    this.emit(runId, "contract.updated", { revision: newContract.revision, addedRoots: [], removedRoots: [], addedOperationClasses: [], removedOperationClasses: [], requiresUserConsent: false }, at);
  }

  async pause(runId: string, reason: "user" | "budget" = "user"): Promise<void> {
    const run = this.requireRun(runId);
    if (run.status !== "running" && run.status !== "verifying") return;
    const state = this.ensureState(run);
    // Cooperative pause: the in-flight model/tool work settles on its own;
    // "ready" is published only after the drive loop has fully unwound.
    state.pauseRequested = true;
    const loop = this.loops.get(runId);
    if (loop !== undefined) await loop;
    this.publishPause(this.requireRun(runId), state);
  }

  private publishPause(run: RunRecord, state: RunState): void {
    if (run.status !== "running" && run.status !== "verifying") return;
    for (const step of state.plan?.steps ?? []) {
      if (state.scheduler?.statusOf(step.id) === "running") state.scheduler.setStatus(step.id, "ready");
    }
    this.transition(run, "ready", "paused by user");
    this.emit(run.id, "run.paused", { reason: "user" }, nowIso());
  }

  resume(runId: string): void {
    const run = this.requireRun(runId);
    if (run.status !== "ready") {
      throw new CoordinatorError("run/not-running", `cannot resume from ${run.status}`, "Resolve recovery before resuming this task.");
    }
    const state = this.ensureState(run);
    state.controller = new AbortController();
    state.pauseRequested = false;
    this.emit(runId, "run.resumed", { by: "user" }, nowIso());
    this.transition(run, "running", "resumed by user");
    this.driveDetached(runId);
  }

  cancel(runId: string, note: string | null): void {
    const run = this.requireRun(runId);
    const state = this.ensureState(run);
    const at = nowIso();
    // Persist cancel intent BEFORE any shutdown behavior (blueprint Â§15.4).
    this.emit(runId, "run.cancel-requested", { requestedBy: "user", note: note === null ? null : note.slice(0, 2000) }, at);
    state.controller.abort("user cancel");
    if (run.status === "awaiting-plan-approval" || run.status === "awaiting-action-approval" || run.status === "awaiting-user-input" || run.status === "ready" || run.status === "planning") {
      this.transition(run, "cancelled", note ?? "cancelled by user");
      const progress = state.scheduler?.progress() ?? { total: 0, verified: 0, failed: 0, skipped: 0 };
      this.emit(runId, "run.cancelled", { completedStepIds: [], verifiedArtifactIds: this.artifactService.listForRun(runId).filter((a) => a.status === "verified").map((a) => a.id), note: note === null ? null : note.slice(0, 2000) }, nowIso());
      void progress;
    } else if (run.status === "running" || run.status === "verifying") {
      this.transition(run, "cancelling", "cancel requested");
    }
    this.states.delete(runId);
  }

  answerUser(runId: string, text: string): void {
    const run = this.requireRun(runId);
    if (run.status !== "awaiting-user-input") {
      throw new CoordinatorError("run/not-running", `run is ${run.status}, not awaiting input`, "There is no open question for this task.");
    }
    const at = nowIso();
    this.emit(runId, "user.message", { text: text.slice(0, 20_000), attachments: [] }, at);
    this.transition(run, "running", "user answered");
    this.driveDetached(runId);
  }

  /** Durably fail a run whose planning call could not produce a plan. */
  private failPlanning(run: RunRecord, error: unknown): void {
    const coError = toCoWorkError(error, "plan/planning-failed");
    const at = nowIso();
    try {
      this.transition(run, "failed", coError.userSafeMessage);
    } catch {
      // already terminal
    }
    this.emit(run.id, "run.failed", { code: coError.code, userSafeMessage: coError.userSafeMessage }, at);
  }

  async approveAction(approvalId: string): Promise<void> {
    const record = this.deps.approvalBroker.get(approvalId);
    if (record === null) {
      throw new CoordinatorError("run/unknown", `unknown approval ${approvalId.slice(0, 8)}`, "That approval no longer exists.");
    }
    const runId = record.runId;
    const run = this.requireRun(runId);
    const state = this.ensureState(run);
    this.deps.approvalBroker.decide(approvalId, "approved", nowIso(), {});
    this.emit(runId, "approval.granted", { approvalId, actionId: record.actionId, decidedAt: nowIso(), rememberScope: "none" }, nowIso());
    const action = this.deps.actions.get(record.actionId);
    if (action !== null && action.status === "awaiting-approval") {
      this.transition(run, "running", "action approved; executing");
      state.pendingActionId = record.actionId;
      await this.executeAuthorized(run, state, action, approvalId);
      await this.drive(runId);
      return;
    }
    this.transition(run, "running", "action approved");
    state.pendingActionId = record.actionId;
    await this.drive(runId);
  }

  /** Settle an expired approval and let the scheduler continue safely. */
  private handleApprovalExpiry(record: import("@co-think/contracts").ApprovalRecord): void {
    const run = this.deps.runs.get(record.runId);
    if (run === null || run.status !== "awaiting-action-approval") return;
    const state = this.ensureState(run);
    const action = this.deps.actions.get(record.actionId);
    const at = nowIso();
    this.emit(run.id, "approval.expired", { approvalId: record.id, actionId: record.actionId, expiredAt: at }, at);
    if (action !== null) {
      this.deps.actions.updateStatus(action.actionId, "denied", at);
      this.emit(run.id, "action.denied", { actionId: action.actionId, code: "policy/approval-expired", reason: "approval expired before execution" }, at);
      if (state.scheduler !== null) {
        try {
          state.scheduler.setStatus(action.stepId, "failed");
          this.emit(run.id, "step.status", { stepId: action.stepId, from: "running", to: "failed", reason: "approval expired" }, at);
        } catch { /* already terminal */ }
      }
    }
    state.pendingActionId = null;
    this.transition(run, "running", "approval expired; action denied");
    this.driveDetached(run.id);
  }

  /** Resolve a restart recovery card and return the run to a legal resumable/terminal state. */
  resolveRecovery(actionId: string, choice: RecoveryChoice): void {
    const card = this.deps.cards.listOpen().find((entry) => entry.actionId === actionId);
    if (card === undefined) throw new CoordinatorError("run/unknown", "no open recovery card", "That recovery item is no longer open.");
    const run = this.requireRun(card.runId);
    const state = this.ensureState(run);
    const action = this.deps.actions.get(actionId);
    const at = nowIso();
    if (run.status === "interrupted") this.transition(run, "reconciling", "user resolved recovery");
    if (choice === "ask-user") {
      this.transition(run, "blocked", "recovery requires user review");
      this.emit(run.id, "run.blocked", { code: "run/reconciliation-required", reason: "uncertain action requires manual review", needs: ["user-input"] }, at);
      return;
    }
    if (action === null) throw new CoordinatorError("run/unknown", "recovery action missing", "The interrupted action record is missing.");
    if (choice === "reconcile") {
      const comparison = compareLocalWrite(action);
      if (comparison.classification === "conflict") {
        this.deps.actions.updateStatus(action.actionId, "needs-user-review", at);
        this.deps.cards.resolve(card.id, "conflict; manual review required", at);
        this.deps.cards.open({ ...card, id: undefined, detail: "Reconciliation found an unexpected state; manual review required.", options: ["abandon", "ask-user"], at } as never);
        this.transition(run, "blocked", "recovery conflict requires review");
        return;
      }
      const succeeded = comparison.classification === "intended";
      this.deps.actions.updateStatus(action.actionId, succeeded ? "succeeded" : "failed", at);
      // The superseded "outcome unknown" invocation rows are removed once the
      // outcome is classified; the reconciliation journal and events keep the
      // audit trail.
      for (const invocation of this.deps.invocations.listForRun(run.id).filter((entry) => entry.actionId === actionId && entry.status === "uncertain")) {
        this.deps.invocations.delete(invocation.id);
      }
      if (succeeded) {
        this.restoreReconciledArtifact(run, state, action, comparison.currentHash ?? action.digest, at);
      }
    } else {
      this.deps.actions.updateStatus(action.actionId, choice === "retry" ? "failed" : "cancelled", at);
      if (choice === "retry") this.deps.actions.bumpAttempt(action.actionId, at);
    }
    this.deps.cards.resolve(card.id, choice, at);
    // run.reconciled is the registered journal event for a settled recovery
    // card; the outcome mirrors the action's post-resolution status.
    const reconciled = this.deps.actions.get(actionId);
    const outcome = reconciled?.status === "succeeded"
      ? "succeeded" as const
      : reconciled?.status === "needs-user-review"
        ? "needs-user-review" as const
        : reconciled?.status === "failed"
          ? "failed" as const
          : "no-side-effect" as const;
    this.emit(run.id, "run.reconciled", { results: [{ actionId, outcome, detail: `recovery choice: ${choice}` }] }, at);
    // Keep the live state (it already carries the restored step status);
    // rebuilding it here would drop the reconciliation evidence.
    if (this.deps.cards.listOpen().some((entry) => entry.runId === run.id)) {
      this.transition(run, "blocked", "other recovery items remain");
      return;
    }
    const progress = state.scheduler?.progress();
    if ((progress?.failed ?? 0) > 0) {
      this.transition(run, (progress?.verified ?? 0) > 0 ? "partial" : "failed", "recovery resolved with failed work");
    } else {
      this.transition(run, "ready", "recovery resolved; ready to resume");
    }
  }

  private restoreReconciledArtifact(run: RunRecord, state: RunState, action: ActionIntentRecord, hash: string, at: string): void {
    const target = action.args.path ?? action.args.toPath;
    if (typeof target !== "string") return;
    const existing = this.artifactService.listForRun(run.id).find((artifact) => artifact.pathOrUri === target);
    const artifact = existing ?? this.artifactService.register({
      runId: run.id, stepId: action.stepId, actionId: action.actionId, toolId: action.toolId,
      pathOrUri: target, contentHash: hash, bytes: 0, provenanceEventId: "recovery", at,
      inputs: [{ resourceId: action.toolId, contentHash: action.digest, trustClass: "tool-observation", observedAt: at }],
    });
    this.emit(run.id, "artifact.registered", { artifactId: artifact.id, runId: run.id, stepId: action.stepId, pathOrUri: target, contentHash: hash, mimeType: artifact.mimeType, provenanceEventId: "recovery", bytes: artifact.bytes }, at);
    state.scheduler?.restore({ [action.stepId]: "verified" });
  }

  /** Explicit human decision for a run whose only unmet criteria are subjective reviews. */
  completeHumanReview(runId: string, evidence: string): void {
    const run = this.requireRun(runId);
    const state = this.ensureState(run);
    if (run.status !== "partial" || state.plan === null) throw new CoordinatorError("common/invalid-state", "no partial review to complete", "This task is not awaiting human review.");
    const at = nowIso();
    const reviews = state.plan.completionCriteria.filter((check) => check.kind === "human-review");
    if (reviews.length === 0) throw new CoordinatorError("common/invalid-state", "no human-review criteria", "This task has no subjective review criterion.");
    this.emit(runId, "user.message", { text: `Human review approved: ${evidence.slice(0, 4000)}`, attachments: [] }, at);
    this.emit(runId, "verification.result", { stepId: "completion", passed: true, evidence: reviews.map((check) => ({ kind: "human-review", detail: `approved by user: ${evidence.slice(0, 1000)}`, passed: true })), message: "human review approved" }, at);
    this.transition(run, "running", "human review approved");
    this.transition(run, "verifying", "recording human review");
    this.transition(run, "completed", "human review approved");
    this.emit(runId, "run.completed", { summary: "Completed after explicit human review.", completionChecks: [{ kind: "human-review", detail: evidence.slice(0, 1000), passed: true }], artifactIds: this.artifactService.listForRun(runId).map((artifact) => artifact.id) }, at);
  }

  rejectAction(approvalId: string, feedback: string | null): void {
    const record = this.deps.approvalBroker.get(approvalId);
    if (record === null) {
      throw new CoordinatorError("run/unknown", `unknown approval ${approvalId.slice(0, 8)}`, "That approval no longer exists.");
    }
    const runId = record.runId;
    const run = this.requireRun(runId);
    const state = this.ensureState(run);
    const at = nowIso();
    this.deps.approvalBroker.decide(approvalId, "rejected", at, { feedback });
    this.emit(runId, "approval.rejected", { approvalId, actionId: record.actionId, decidedAt: at, feedback: feedback === null ? null : feedback.slice(0, 4000) }, at);
    const action = this.deps.actions.get(record.actionId);
    if (action !== null) {
      this.deps.actions.updateStatus(action.actionId, "denied", at);
      this.emit(runId, "action.denied", { actionId: action.actionId, code: "policy/denied", reason: "rejected by user" }, at);
    }
    if (state.scheduler !== null && action !== null) {
      try {
        state.scheduler.setStatus(action.stepId, "failed");
        this.emit(runId, "step.status", { stepId: action.stepId, from: "running", to: "failed", reason: "user rejected the action" }, at);
      } catch {
        // step already terminal
      }
    }
    this.transition(run, "running", "action rejected; continuing remaining steps");
    this.driveDetached(runId);
  }

  /* ---------------------------------------------------------------- *
   * The drive loop
   * ---------------------------------------------------------------- */

  private drive(runId: string): Promise<void> {
    const existing = this.loops.get(runId);
    if (existing !== undefined) {
      return existing;
    }
    const loop = this.driveLoop(runId).finally(() => {
      this.loops.delete(runId);
    });
    this.loops.set(runId, loop);
    return loop;
  }

  /**
   * Fire-and-forget a drive loop without leaving a rejection unhandled: the
   * loop's own error path can itself fail (a transition or event write throws),
   * and none of these callers await it.
   */
  private driveDetached(runId: string): void {
    void this.drive(runId).catch((error: unknown) => {
      console.warn(`[coordinator] background drive failed for ${runId}`, error);
    });
  }

  private async driveLoop(runId: string): Promise<void> {
    let run = this.requireRun(runId);
    const state = this.ensureState(run);
    try {
      while (!state.controller.signal.aborted) {
        run = this.requireRun(runId);
        if (run.status !== "running") {
          return;
        }
        if (state.pauseRequested) {
          this.publishPause(run, state);
          return;
        }
        const exceeded = state.budget?.firstExceeded() ?? null;
        if (exceeded !== null) {
          await this.stopForBudget(run, state, exceeded);
          return;
        }
        const scheduler = state.scheduler;
        if (scheduler === null || state.plan === null) {
          return;
        }
        const next = scheduler.nextStep();
        if (next === null) {
          await this.finalize(run, state);
          return;
        }
        const step = state.plan.steps.find((candidate) => candidate.id === next.stepId);
        if (step === undefined) {
          return;
        }
        const prevStatus = scheduler.statusOf(step.id);
        scheduler.setStatus(step.id, "running");
        this.emit(runId, "step.status", { stepId: step.id, from: prevStatus, to: "running" }, nowIso());

        state.modelCallCount += 1;
        state.budget?.recordModelCall();
        const actionResult = await this.deps.gateway.nextAction(
          {
            goal: run.goal,
            planSnapshotText: renderPlanText(state.plan),
            stepId: step.id,
            stepObjective: step.objective,
            allowedTools: step.allowedTools,
            workspaceScopes: this.deps.grants.active().map((grant) => grant.canonicalRoot),
            manifest: this.buildStepManifest(state, run, step.id, step.allowedTools),
            toolCatalog: this.staticCatalog(),
            recentObservations: this.recentObservations(runId),
            instructions: "Propose the next single action for the current step. Prefer the smallest useful, reversible action. Ask the user when something material is unclear.",
          },
          { runId, purpose: "next-action", signal: state.controller.signal, maxOutputTokens: 2048 },
          this.deps.modelConfig(),
        );
        this.recordModelUsage(runId, "next-action");
        if (state.pauseRequested) {
          this.publishPause(run, state);
          return;
        }

        const proposal = actionResult.proposal;
        if (proposal.kind === "ask_user") {
          this.transition(run, "awaiting-user-input", proposal.whyBlocking);
          // The options travel with the question: a surface that only receives
          // the text would render a question with no way to answer it by button.
          this.emit(runId, "assistant.message", { text: proposal.question, referencesEventIds: [], options: proposal.options }, nowIso());
          return;
        }
        if (proposal.kind === "blocked") {
          this.transition(run, "blocked", proposal.reason);
          this.emit(runId, "run.blocked", { code: "run/unknown", reason: proposal.reason.slice(0, 4000), needs: proposal.needs }, nowIso());
          return;
        }
        if (proposal.kind === "complete") {
          scheduler.setStatus(step.id, "verified");
          this.emit(runId, "step.status", { stepId: step.id, from: "running", to: "verified", reason: "model declared completion" }, nowIso());
          if (scheduler.nextStep() === null) {
            await this.finalize(run, state);
            return;
          }
          continue;
        }
        // tool_call
        await this.executeProposal(run, state, step.id, proposal);
        if (this.requireRun(runId).status !== "running") {
          return;
        }
      }
    } catch (error) {
      await this.handleLoopError(runId, state, error);
    }
  }

  /** Authorize → approval-or-execute one tool_call proposal. */
  private async executeProposal(run: RunRecord, state: RunState, stepId: string, proposal: ToolCallProposalValue): Promise<void> {
    const runId = run.id;
    const at = nowIso();
    const metadata = this.toolMetadata(proposal.toolId);
    if (metadata === null) {
      const unknownDigest = computeActionDigest({ runId, stepId, toolId: proposal.toolId, schemaVersion: 1, args: proposal.args, targets: [] });
      this.emit(runId, "action.denied", { actionId: "n/a", code: "tool/unknown", reason: `tool ${proposal.toolId} is not registered` }, at);
      const check = state.loopDetector.record({ toolId: proposal.toolId, targetIds: [], argumentDigest: unknownDigest, errorClass: "tool", seenAt: at });
      if (state.scheduler !== null) {
        try {
          state.scheduler.setStatus(stepId, "failed");
          this.emit(runId, "step.status", { stepId, from: "running", to: "failed", reason: `tool ${proposal.toolId} is not registered` }, at);
        } catch {
          // already terminal
        }
      }
      if (check.shouldStop) {
        this.emit(runId, "loop.detected", { fingerprint: unknownDigest, occurrences: check.occurrences, toolId: proposal.toolId, lastErrorClass: "tool" }, at);
        this.transition(run, "blocked", "the same unknown tool repeated; stopping for review");
        this.emit(runId, "run.blocked", { code: "run/loop-detected", reason: "identical unknown tool repeated beyond threshold", needs: ["user-input"] }, nowIso());
      }
      return;
    }

    const targets = deriveTargets(proposal.toolId, proposal.args);
    const intent: ActionIntent = makeActionIntent({
      runId,
      stepId,
      proposal,
      risk: metadata.risk,
      targets,
      proposedAt: at as IsoTimestamp,
    });
    const digest = computeActionDigest({
      runId,
      stepId,
      toolId: intent.toolId,
      schemaVersion: intent.schemaVersion,
      args: intent.args,
      targets,
    });
    const record: ActionIntentRecord = {
      ...intent,
      status: "proposed",
      digest,
      idempotencyKey: idempotencyKey(runId, stepId, digest),
      approvalId: null,
      attempt: 1,
      updatedAt: at,
    };
    this.deps.actions.insert(record, this.deps.policyEngine.resourceLockIds({
      runId,
      stepId,
      toolId: intent.toolId,
      risk: metadata.risk,
      operations: [...metadata.operations],
      targets,
      contract: state.contract ?? emptyContract(runId),
    }));
    this.deps.actions.updateStatus(record.actionId, "validated", at);
    this.emit(runId, "action.proposed", {
      actionId: record.actionId,
      stepId,
      toolId: intent.toolId,
      argsJson: JSON.stringify(intent.args).slice(0, 20_000),
      risk: metadata.risk,
      targets: targets.map((target) => ({ kind: target.kind, id: target.id, ...(target.label !== undefined ? { label: target.label } : {}) })),
      proposalKind: "tool_call",
    }, at);
    this.emit(runId, "action.validated", { actionId: record.actionId, digest, normalizedArgsJson: JSON.stringify(intent.args).slice(0, 20_000) }, at);

    const decision = this.deps.policyEngine.authorize({
      runId,
      stepId,
      toolId: intent.toolId,
      risk: metadata.risk,
      operations: [...metadata.operations],
      targets,
      contract: state.contract ?? emptyContract(runId),
      contentHashBinding: null,
    }, at);

    if (decision.kind === "deny") {
      this.deps.actions.updateStatus(record.actionId, "denied", at);
      this.emit(runId, "action.denied", { actionId: record.actionId, code: decision.code, reason: decision.reason.slice(0, 2000) }, at);
      const check = state.loopDetector.record({
        toolId: intent.toolId,
        targetIds: targets.map((target) => target.id),
        argumentDigest: digest,
        errorClass: errorClassOf(decision.code),
        seenAt: at,
      });
      if (state.scheduler !== null) {
        try {
          state.scheduler.setStatus(stepId, "failed");
          this.emit(runId, "step.status", { stepId, from: "running", to: "failed", reason: decision.reason.slice(0, 200) }, at);
        } catch {
          // already terminal
        }
      }
      if (check.shouldStop) {
        this.emit(runId, "loop.detected", { fingerprint: digest, occurrences: check.occurrences, toolId: intent.toolId, lastErrorClass: errorClassOf(decision.code) }, at);
        this.transition(run, "blocked", "the same failing action repeated; stopping for review");
        this.emit(runId, "run.blocked", { code: "run/loop-detected", reason: "identical failed action repeated beyond threshold", needs: ["user-input"] }, nowIso());
      }
      return;
    }

    if (decision.kind === "allow-with-approval") {
      await this.requestApproval(run, state, record, metadata, targets, at);
      return;
    }

    // allow
    this.deps.actions.updateStatus(record.actionId, "authorized", at);
    this.emit(runId, "action.authorized", { actionId: record.actionId, capabilityIds: decision.capabilities.slice(0, 20) }, at);
    await this.executeAuthorized(run, state, record, null);
  }

  /** Preview + persist a pending approval, then pause. */
  private async requestApproval(run: RunRecord, state: RunState, record: ActionIntentRecord, metadata: ToolMetadata, targets: readonly ResourceTarget[], at: string): Promise<void> {
    const runId = run.id;
    this.deps.actions.updateStatus(record.actionId, "awaiting-approval", at);
    let contentPreview: string | null = null;
    let diffPreview: string | null = null;
    // Stage the change now (dry run) so the approval card shows the exact diff.
    if (metadata.previewable) {
      const preview = await this.tryExecute(run, state, record, true);
      if (preview.ok && preview.output !== null && typeof preview.output === "object") {
        const output = preview.output as Record<string, unknown>;
        if (typeof output.diff === "string") {
          diffPreview = output.diff.slice(0, 40_000);
        }
        contentPreview = JSON.stringify(output).slice(0, 20_000);
      }
    } else {
      contentPreview = JSON.stringify(record.args).slice(0, 20_000);
    }
    const approval = this.deps.approvalBroker.request(
      {
        runId,
        actionId: record.actionId,
        actionDigest: record.digest,
        verb: metadata.verb,
        targetSummary: describeTargets(targets).slice(0, 2000),
        contentPreview,
        diffPreview,
        risk: record.risk,
        reversible: metadata.reversible,
        sourceStepId: record.stepId,
        sourceToolId: record.toolId,
        ttlSeconds: this.deps.approvalSettings.approvalTtlSeconds ?? APPROVAL_TTL_SECONDS_DEFAULT,
      },
      at as IsoTimestamp,
    );
    this.deps.actions.setApproval(record.actionId, approval.id, at);
    state.pendingActionId = record.actionId;
    this.emit(runId, "approval.requested", {
      approvalId: approval.id,
      actionId: record.actionId,
      digest: record.digest,
      verb: metadata.verb,
      targetSummary: describeTargets(targets).slice(0, 2000),
      contentPreview,
      diffPreview,
      risk: record.risk,
      reversible: metadata.reversible,
      expiresAt: approval.expiresAt,
      sourceStepId: record.stepId,
      sourceToolId: record.toolId,
    }, at);
    this.transition(run, "awaiting-action-approval", "waiting for exact-target approval");
    this.emit(runId, "run.paused", { reason: "approval-required" }, nowIso());
  }

  /** Execute an authorized (or approval-consumed) action. */
  private async executeAuthorized(run: RunRecord, state: RunState, record: ActionIntentRecord, consumeApprovalId: string | null): Promise<void> {
    const runId = run.id;
    const at = nowIso();
    // Re-run the deterministic gate at execution time: capabilities are
    // per-run leases and a persisted approval may be consumed in a fresh
    // process (restart) where the original lease no longer exists. A granted
    // approval satisfies "allow-with-approval"; only a deny blocks.
    const executionMetadata = this.toolMetadata(record.toolId);
    if (executionMetadata !== null) {
      const decision = this.deps.policyEngine.authorize({
        runId,
        stepId: record.stepId,
        toolId: record.toolId,
        risk: record.risk,
        operations: [...executionMetadata.operations],
        targets: record.targets,
        contract: state.contract ?? emptyContract(runId),
        contentHashBinding: null,
      }, at);
      if (decision.kind === "deny") {
        this.deps.actions.updateStatus(record.actionId, "denied", at);
        this.emit(runId, "action.denied", { actionId: record.actionId, code: decision.code, reason: decision.reason.slice(0, 2000) }, at);
        if (state.scheduler !== null) {
          try {
            state.scheduler.setStatus(record.stepId, "failed");
            this.emit(runId, "step.status", { stepId: record.stepId, from: "running", to: "failed", reason: decision.reason.slice(0, 2000) }, at);
          } catch {
            // already terminal
          }
        }
        return;
      }
    }
    const invocationId = newInvocationId();
    if (consumeApprovalId !== null) {
      const consumed = this.deps.approvalBroker.consume(consumeApprovalId, record.actionId, record.digest, at);
      this.emit(runId, "approval.consumed", { approvalId: consumeApprovalId, actionId: record.actionId, invocationId, consumedAt: at }, at);
      void consumed;
    }
    this.deps.actions.updateStatus(record.actionId, "executing", at);
    this.deps.invocations.start({
      id: invocationId,
      runId,
      stepId: record.stepId,
      actionId: record.actionId,
      toolId: record.toolId,
      inputDigest: record.digest,
      idempotencyKey: record.idempotencyKey,
      attempt: record.attempt,
      at: at as IsoTimestamp,
    });
    this.emit(runId, "tool.invocation.started", { invocationId, actionId: record.actionId, toolId: record.toolId, attempt: record.attempt, idempotencyKey: record.idempotencyKey }, at);
    state.budget?.recordToolCall();

    const result = await this.tryExecute(run, state, record, false);
    const finishedAt = nowIso();
    if (!result.ok) {
      this.deps.invocations.finish({
        id: invocationId,
        status: "failed",
        resultDigest: null,
        outputBytes: 0,
        errorCode: result.envelope.errorCode,
        detail: result.envelope.userSafeMessage ?? "tool error",
        at: finishedAt as IsoTimestamp,
      });
      this.emit(runId, "tool.invocation.completed", {
        invocationId,
        actionId: record.actionId,
        toolId: record.toolId,
        status: "failed",
        durationMs: 0,
        resultDigest: null,
        outputBytes: 0,
        errorCode: result.envelope.errorCode,
      }, finishedAt);
      this.deps.actions.updateStatus(record.actionId, "failed", finishedAt);
      const check = state.loopDetector.record({
        toolId: record.toolId,
        targetIds: record.targets.map((target) => target.id),
        argumentDigest: record.digest,
        errorClass: errorClassOf(result.envelope.errorCode ?? "tool/execution-failed"),
        seenAt: finishedAt,
      });
      if (check.shouldStop) {
        this.emit(runId, "loop.detected", { fingerprint: record.digest, occurrences: check.occurrences, toolId: record.toolId, lastErrorClass: errorClassOf(result.envelope.errorCode ?? "tool/execution-failed") }, finishedAt);
        this.transition(run, "blocked", "the same tool failure repeated; stopping for review");
        this.emit(runId, "run.blocked", { code: "run/loop-detected", reason: "identical tool failure repeated", needs: ["user-input"] }, finishedAt);
        return;
      }
      if (state.scheduler !== null) {
        try {
          state.scheduler.setStatus(record.stepId, "failed");
          this.emit(runId, "step.status", { stepId: record.stepId, from: "running", to: "failed", reason: result.envelope.userSafeMessage ?? "tool error" }, finishedAt);
        } catch {
          // already terminal
        }
      }
      return;
    }

    const outputJson = JSON.stringify(result.output);
    const resultDigest = sha256Short(outputJson);
    this.deps.invocations.finish({
      id: invocationId,
      status: "succeeded",
      resultDigest,
      outputBytes: result.bytes,
      errorCode: null,
      detail: summarizeOutput(result.output).slice(0, 2000),
      at: finishedAt,
    });
    this.emit(runId, "tool.invocation.completed", {
      invocationId,
      actionId: record.actionId,
      toolId: record.toolId,
      status: "succeeded",
      durationMs: 0,
      resultDigest,
      outputBytes: result.bytes,
      errorCode: null,
    }, finishedAt);
    state.budget?.recordOutputBytes(result.bytes);
    this.deps.actions.updateStatus(record.actionId, "succeeded", finishedAt);
    this.emit(runId, "observation.recorded", {
      invocationId,
      actionId: record.actionId,
      trustClass: "tool-observation",
      summary: summarizeOutput(result.output).slice(0, 8000),
      truncated: result.truncated,
      evidenceDigests: result.provenance?.contentDigests.slice(0, 20) ?? [],
    }, finishedAt);

    await this.registerArtifactsFromOutput(run, state, record, result.output, finishedAt);
    await this.verifyStepAfterTool(run, state, record, result.output, finishedAt);
  }

  private async registerArtifactsFromOutput(run: RunRecord, state: RunState, record: ActionIntentRecord, output: unknown, at: string): Promise<void> {
    if (output === null || typeof output !== "object") {
      return;
    }
    const outputRecord = output as Record<string, unknown>;
    const path = outputRecord.path ?? outputRecord.toPath;
    const hash = outputRecord.newHash;
    if (typeof path !== "string" || typeof hash !== "string" || state.plan === null) {
      return;
    }
    const artifact = this.artifactService.register({
      runId: run.id,
      stepId: record.stepId,
      actionId: record.actionId,
      toolId: record.toolId,
      pathOrUri: path,
      contentHash: hash,
      bytes: typeof outputRecord.newBytes === "number" ? outputRecord.newBytes : 0,
      provenanceEventId: "self",
      at,
      inputs: [
        {
          resourceId: record.toolId,
          contentHash: record.digest,
          trustClass: "tool-observation",
          observedAt: at,
        },
      ],
    });
    this.emit(run.id, "artifact.registered", {
      artifactId: artifact.id,
      runId: run.id,
      stepId: record.stepId,
      pathOrUri: path,
      contentHash: hash,
      mimeType: "application/octet-stream",
      provenanceEventId: "self",
      bytes: artifact.bytes,
    }, at);
    // Map step verification strings to concrete checks when possible.
    const checks: CompletionCheck[] = [{ kind: "file-exists", artifactId: artifact.id }];
    if (state.plan.steps.find((step) => step.id === record.stepId)?.risk !== "read") {
      checks.push({ kind: "content-hash", artifactId: artifact.id, sha256: hash });
    }
    await this.artifactService.verifyArtifact({
      artifactId: artifact.id,
      checks,
      capabilities: this.deps.capabilities.listForRun(run.id) as never,
      bundleId: `builtin:${record.toolId}`,
      at,
      signal: state.controller.signal,
    });
  }

  private async verifyStepAfterTool(run: RunRecord, state: RunState, record: ActionIntentRecord, output: unknown, at: string): Promise<void> {
    const scheduler = state.scheduler;
    if (scheduler === null) {
      return;
    }
    let verified = true;
    let reason = "";
    if (output !== null && typeof output === "object" && typeof (output as Record<string, unknown>).committed === "boolean") {
      const committed = (output as Record<string, unknown>).committed;
      verified = committed === true;
      reason = committed === true ? "write committed and re-read" : "write staged only (awaiting approval flow)";
    }
    try {
      const target = verified ? "verified" : "running";
      const from = scheduler.statusOf(record.stepId);
      try {
        scheduler.setStatus(record.stepId, target);
      } catch {
        // A restart-resumed execution starts from a fresh scheduler where the
        // step never reached "running"; settled tool evidence allows the
        // direct durable restore.
        scheduler.restore({ [record.stepId]: target });
      }
      this.emit(run.id, "step.status", { stepId: record.stepId, from, to: target, reason }, at);
    } catch {
      // step already terminal
    }
  }

  /** Finalize: completion criteria → completed | partial. */
  private async finalize(run: RunRecord, state: RunState): Promise<void> {
    const runId = run.id;
    const at = nowIso();
    const scheduler = state.scheduler;
    const plan = state.plan;
    if (scheduler === null || plan === null) {
      return;
    }
    const artifacts = this.artifactService.listForRun(runId);
    // File-exists checks re-read artifacts, and the capability ledger is
    // process-local: re-arm the least-privileged read capability from the
    // active grants so restart-resumed runs can verify their own artifacts.
    for (const artifact of artifacts) {
      this.deps.policyEngine.authorize({
        runId,
        stepId: artifact.stepId,
        toolId: "fs.read",
        risk: "read",
        operations: ["filesystem.read"],
        targets: [{ kind: "file", id: artifact.pathOrUri, label: "completion verification" }],
        contract: state.contract ?? emptyContract(runId),
        contentHashBinding: null,
      }, at);
    }
    // A completion criterion that describes file existence is mechanically
    // checkable once write artifacts exist: substitute the human-review
    // placeholder with concrete file-exists checks instead of deferring.
    const writeArtifacts = artifacts.filter(
      (artifact) => plan.steps.find((step) => step.id === artifact.stepId)?.risk !== "read",
    );
    const criteria: CompletionCheck[] = plan.completionCriteria.flatMap((check) => {
      if (check.kind === "human-review" && writeArtifacts.length > 0 && /\bexists?\b/i.test(check.prompt)) {
        return writeArtifacts.map((artifact) => ({ kind: "file-exists" as const, artifactId: artifact.id }));
      }
      return [check];
    });
    const { allPassed, results, anyDeferred } = await this.verifier.runAll(criteria, {
      capabilities: this.deps.capabilities.listForRun(runId) as never,
      artifacts: artifacts.map((artifact) => ({ artifactId: artifact.id, pathOrUri: artifact.pathOrUri, contentHash: artifact.contentHash, bytes: artifact.bytes })),
      now: at,
      signal: state.controller.signal,
    });
    this.emit(runId, "verification.result", {
      stepId: "completion",
      passed: allPassed,
      evidence: results.map((result) => ({
        kind: result.kind,
        detail: result.detail.slice(0, 2000),
        passed: result.passed,
        ...(result.digest !== undefined ? { digest: result.digest } : {}),
      })),
      message: allPassed ? "all completion criteria satisfied" : "some completion criteria unmet",
    }, at);
    const progress = scheduler.progress();
    const summary = `Completed ${progress.verified}/${progress.total} steps; ${artifacts.length} artifact(s).`;
    if (allPassed && !anyDeferred) {
      this.transition(run, "verifying", "checking completion criteria");
      this.transition(run, "completed", "all criteria verified");
      this.emit(runId, "run.completed", {
        summary,
        completionChecks: results.map((result) => ({ kind: result.kind, detail: result.detail.slice(0, 1000), passed: result.passed, ...(result.digest !== undefined ? { digest: result.digest } : {}) })),
        artifactIds: artifacts.map((artifact) => artifact.id).slice(0, 200),
      }, at);
      return;
    }
    this.transition(run, "verifying", "checking completion criteria");
    this.transition(run, "partial", "criteria partially met or deferred to human review");
    this.emit(runId, "run.partial", {
      summary: anyDeferred ? `${summary} Human review pending.` : summary,
      unmetCriteria: results.filter((result) => !result.passed && !result.deferred).map((result) => result.detail.slice(0, 300)),
      verifiedArtifactIds: artifacts.filter((artifact) => artifact.status === "verified").map((artifact) => artifact.id).slice(0, 200),
    }, at);
  }

  private async stopForBudget(run: RunRecord, state: RunState, resource: string): Promise<void> {
    const at = nowIso();
    const snapshot = state.budget?.snapshot();
    this.transition(run, "partial", `budget exceeded: ${resource}`);
    this.emit(run.id, "run.partial", {
      summary: `Stopped because the ${resource} budget was reached.`,
      unmetCriteria: [`budget ${resource} exhausted`],
      verifiedArtifactIds: this.artifactService.listForRun(run.id).filter((artifact) => artifact.status === "verified").map((artifact) => artifact.id),
    }, at);
    void snapshot;
    this.states.delete(run.id);
  }

  private async handleLoopError(runId: string, state: RunState, error: unknown): Promise<void> {
    const coError = toCoWorkError(error, "run/unknown");
    const run = this.deps.runs.get(runId);
    if (run === null) {
      return;
    }
    const at = nowIso();
    if (state.pauseRequested) {
      for (const step of state.plan?.steps ?? []) {
        if (state.scheduler?.statusOf(step.id) === "running") state.scheduler.setStatus(step.id, "ready");
      }
      if (run.status === "running" || run.status === "verifying") this.transition(run, "ready", "paused after in-flight work settled");
      return;
    }
    if (coError.code === "common/cancelled" || state.controller.signal.aborted) {
      this.transition(run, "cancelled", "cancelled");
      this.emit(runId, "run.cancelled", { completedStepIds: [], verifiedArtifactIds: [], note: "cancelled" }, at);
      return;
    }
    if (coError.code === "run/budget-exceeded") {
      this.transition(run, "partial", "budget exceeded");
      return;
    }
    if (coError.retryable) {
      // Provider transient failure: leave the run ready so the user can retry.
      this.transition(run, "ready", `transient failure: ${coError.code}`);
      this.emit(runId, "assistant.message", { text: `A provider error occurred (${coError.code}); the task paused and can be retried.`, referencesEventIds: [] }, at);
      return;
    }
    this.transition(run, "failed", coError.userSafeMessage);
    this.emit(runId, "run.failed", { code: coError.code, userSafeMessage: coError.userSafeMessage }, at);
    this.states.delete(runId);
  }

  /* ---------------------------------------------------------------- *
   * Helpers
   * ---------------------------------------------------------------- */

  private async tryExecute(run: RunRecord, state: RunState, record: ActionIntentRecord, dryRun: boolean): Promise<{ ok: boolean; envelope: { errorCode: string | null; userSafeMessage: string | null }; output: unknown; bytes: number; truncated: boolean; provenance: { contentDigests: readonly string[] } | null }> {
    const capabilities = this.deps.capabilities.listForRun(run.id);
    const { registry } = buildBuiltinRegistry({ capabilities: capabilities as never, networkFetchAllowed: this.networkFetchAllowed() });
    const ctx = {
      runId: run.id,
      stepId: record.stepId,
      actionId: record.actionId,
      invocationId: newInvocationId(),
      idempotencyKey: record.idempotencyKey,
      capabilities: capabilities as never,
      limits: { timeoutMs: 30_000, maxOutputBytes: 262_144, maxOutputItems: 5000, maxDepth: 16 },
      signal: state.controller.signal,
      now: nowIso,
      audit: { note: () => undefined },
      stagingRoot: null,
      dryRun,
    };
    try {
      const outcome = await executeToolCall(registry, record.toolId, record.args, ctx as never);
      return { ok: outcome.envelope.status !== "error", envelope: { errorCode: outcome.envelope.errorCode, userSafeMessage: outcome.envelope.userSafeMessage }, output: outcome.rawOutput, bytes: outcome.envelope.bytes, truncated: outcome.truncated, provenance: outcome.provenance as never };
    } catch (error) {
      const coError = toCoWorkError(error, "tool/execution-failed");
      return { ok: false, envelope: { errorCode: coError.code, userSafeMessage: coError.userSafeMessage }, output: null, bytes: 0, truncated: false, provenance: null };
    }
  }

  private async proposePlan(state: RunState, run: RunRecord, generation: import("@co-think/contracts").PlanGeneration, rationale: string, createdBy: "model" | "user" | "system"): Promise<void> {
    const runId = run.id;
    const at = nowIso();
    const revision = state.lastPlanRevision + 1;
    const plan: PlanDefinition = {
      schemaVersion: 2,
      goal: generation.goal,
      assumptions: [...generation.assumptions],
      questionsForUser: [...generation.questionsForUser],
      workspaceScopes: [...generation.workspaceScopes],
      steps: generation.steps.map((step) => ({ ...step, dependsOn: [...step.dependsOn], allowedTools: [...step.allowedTools], expectedOutputs: [...step.expectedOutputs], verification: [...step.verification] })),
      completionCriteria: generation.completionCriteria.length > 0 ? [] : [],
      limits: { ...generation.limits },
    };
    // completionCriteria arrive as strings from the generation schema; map
    // them onto the checkable vocabulary conservatively.
    const mappedCriteria: CompletionCheck[] = generation.completionCriteria.map((criterion) => ({
      kind: "human-review" as const,
      prompt: criterion.slice(0, 2000),
    }));
    plan.completionCriteria = mappedCriteria.length > 0 ? mappedCriteria : [{ kind: "human-review", prompt: "User confirms the outcome matches the request." }];

    const validation = validatePlan(plan, this.validationContext());
    this.emit(runId, "plan.proposed", { revision, planJson: JSON.stringify(plan).slice(0, 100_000), rationale: rationale.slice(0, 4000), schemaVersion: 2 }, at);
    this.emit(runId, "plan.validation", { revision, valid: validation.valid, issues: validation.issues.map((issue) => ({ code: issue.code, message: issue.message.slice(0, 500), ...(issue.stepId !== undefined ? { stepId: issue.stepId } : {}) })) }, at);
    if (!validation.valid) {
      if (state.repairAttempts >= MAX_PLAN_REPAIRS) {
        this.transition(run, "blocked", "plan invalid after repair attempts");
        this.emit(runId, "run.blocked", { code: "plan/invalid-schema", reason: validation.issues.map((issue) => issue.message.slice(0, 200)).join("; ").slice(0, 4000), needs: ["user-input"] }, at);
        return;
      }
      state.repairAttempts += 1;
      await this.rejectPlan(runId, `deterministic validation failed: ${validation.issues[0]?.message ?? "unknown"}`);
      return;
    }
    state.plan = plan;
    state.lastPlanRevision = revision;
    state.repairAttempts = 0;
    this.deps.plans.insert(runId, revision, plan, {
      revision,
      createdAt: at,
      createdBy,
      replacesRevision: revision > 0 ? revision - 1 : null,
      changeSummary: rationale.slice(0, 4000),
    }, at as IsoTimestamp);
    this.transition(run, "awaiting-plan-approval", "plan proposed; awaiting approval");
    this.emit(runId, "run.paused", { reason: "approval-required" }, at);
    if (plan.questionsForUser.length > 0) {
      this.emit(runId, "assistant.message", { text: plan.questionsForUser.join("\n"), referencesEventIds: [] }, at);
    }
  }

  private validationContext(): PlanValidationContext {
    return {
      registeredToolIds: staticToolIds(),
      grantedRoots: this.deps.grants.active().map((grant) => grant.canonicalRoot),
      appLimits: { maxToolCalls: 10_000, maxModelCalls: 10_000, maxWallTimeSeconds: 86_400 },
      maxSteps: 20,
    };
  }

  private buildPlanningManifest(state: RunState, run: RunRecord) {
    const builder = new ContextBuilder();
    const manifest = builder.build({
      runId: run.id,
      goal: run.goal,
      plan: state.plan,
      stepId: null,
      toolCatalogText: this.staticCatalog().map((tool) => `${tool.id} (${tool.risk}): ${tool.purpose}`).join("\n"),
      skillTexts: this.selectedSkillTexts(run.goal),
      evidence: [],
      recentObservations: [],
      historicalSummary: state.historicalSummary,
      tokenBudget: 8000,
      grantsSummary: this.deps.grants.active().map((grant) => `${grant.operations.join("|")} on ${grant.canonicalRoot}`).join("; ") || "none",
      workspaceRoots: this.deps.grants.active().map((grant) => grant.canonicalRoot),
      at: nowIso(),
    });
    return selectWithinBudget(manifest, { stepId: null, purpose: "plan", tokenBudget: 8000 }).items.length > 0
      ? { ...manifest, items: [...selectWithinBudget(manifest, { stepId: null, purpose: "plan", tokenBudget: 8000 }).items], totalTokenEstimate: selectWithinBudget(manifest, { stepId: null, purpose: "plan", tokenBudget: 8000 }).tokenEstimate }
      : manifest;
  }

  private buildStepManifest(state: RunState, run: RunRecord, stepId: string, allowedTools: readonly string[]) {
    const builder = new ContextBuilder();
    const manifest = builder.build({
      runId: run.id,
      goal: run.goal,
      plan: state.plan,
      stepId,
      toolCatalogText: this.staticCatalog().filter((tool) => allowedTools.includes(tool.id)).map((tool) => `${tool.id}: ${tool.inputShape}`).join("\n"),
      skillTexts: this.selectedSkillTexts(run.goal),
      evidence: [],
      recentObservations: this.recentObservations(run.id).map((observation) => ({ invocationId: observation.invocationId, toolId: observation.toolId, summary: observation.summary })),
      historicalSummary: state.historicalSummary,
      tokenBudget: 8000,
      grantsSummary: this.deps.grants.active().map((grant) => `${grant.operations.join("|")} on ${grant.canonicalRoot}`).join("; ") || "none",
      workspaceRoots: this.deps.grants.active().map((grant) => grant.canonicalRoot),
      at: nowIso(),
    });
    const selection = selectWithinBudget(manifest, { stepId, purpose: "next-action", tokenBudget: 8000 });
    return { ...manifest, items: [...selection.items], totalTokenEstimate: selection.tokenEstimate };
  }

  private selectedSkillTexts(goal: string): readonly { skillId: string; name: string; body: string }[] {
    try {
      const ids = this.deps.skills.selectForGoal({ goalText: goal, maxSkills: 2 });
      const out: { skillId: string; name: string; body: string }[] = [];
      for (const id of ids) {
        const loaded = this.deps.skills.select(id);
        if (loaded !== null) {
          out.push({ skillId: id, name: loaded.descriptor.name, body: loaded.body });
        }
      }
      return out;
    } catch {
      return [];
    }
  }

  private recentObservations(runId: string): readonly { invocationId: string; toolId: string; summary: string }[] {
    const invocations = this.deps.invocations.listForRun(runId);
    return invocations
      .filter((invocation) => invocation.status === "succeeded" && invocation.detail !== null)
      .slice(-8)
      .map((invocation) => ({ invocationId: invocation.id, toolId: invocation.toolId, summary: invocation.detail ?? "" }));
  }

  private recordModelUsage(runId: string, purpose: "plan" | "next-action" | "summarize" | "review"): void {
    this.deps.usage.insert({
      id: `usg-${crypto.randomUUID()}`,
      runId,
      provider: this.deps.modelConfig().provider,
      model: this.deps.modelConfig().model,
      purpose,
      inputTokens: 0,
      outputTokens: 0,
      estimatedCostMicros: null,
      isEstimate: true,
      durationMs: 0,
      at: nowIso(),
    });
  }

  private networkFetchAllowed(): boolean {
    return this.deps.settings.get("networkFetchAllowed") === true;
  }

  private toolMetadata(toolId: string): ToolMetadata | null {
    return STATIC_TOOL_METADATA.get(toolId) ?? null;
  }

  private staticCatalog() {
    return [...STATIC_TOOL_METADATA.values()]
      .filter((metadata) => metadata.risk !== "destructive")
      .map((metadata) => ({
        id: metadata.toolId,
        title: metadata.title,
        purpose: metadata.purpose,
        risk: metadata.risk,
        inputShape: metadata.inputShape,
        supportsDryRun: metadata.previewable,
      }));
  }

  private emit<T extends RunEventType>(runId: string, type: T, payload: Record<string, unknown>, at: string): RunEventEnvelope {
    const envelope = this.deps.events.appendUnsafe(runId, type, payload, at as IsoTimestamp);
    this.deps.onEvent?.(envelope);
    return envelope;
  }

  private transition(run: RunRecord, to: import("@co-think/contracts").RunStatus, reason: string): void {
    const from = run.status;
    assertTransition(from, to);
    const at = nowIso();
    this.deps.runs.updateStatus(run.id, to, at);
    run.status = to;
    this.emit(run.id, "run.status-changed", { from, to, reason: reason.slice(0, 2000) }, at);
  }

  private requireRun(runId: string): RunRecord {
    const run = this.deps.runs.get(runId);
    if (run === null) {
      throw new CoordinatorError("run/unknown", `unknown run ${runId.slice(0, 8)}`, "That task no longer exists.");
    }
    return run;
  }

  private ensureState(run: RunRecord): RunState {
    const existing = this.states.get(run.id);
    if (existing !== undefined) {
      return existing;
    }
    // Durability: rebuild the plan view from storage. Without this, a run that
    // was awaiting plan approval before a restart could never be approved.
    const latest = this.deps.plans.getLatest(run.id);
    const plan = latest === null ? null : (JSON.parse(latest.planJson) as PlanDefinition);
    const lastPlanRevision = latest === null ? -1 : latest.revision;
    // A persisted plan is approved when the run has moved past plan approval.
    // contractVersion cannot be used here: revision 0 is a valid approved
    // revision, so `contractVersion > 0` silently disabled durable rebuilds
    // for every first-revision run (scheduler and contract came back null).
    const beforeApproval =
      run.status === "created" || run.status === "planning" || run.status === "awaiting-plan-approval";
    const approved = plan !== null && !beforeApproval;
    const contract = approved && plan !== null
      ? buildInitialContract({
          runId: run.id,
          revision: lastPlanRevision,
          plan,
          writePolicy: this.deps.settings.get("writePolicy") as PlanContract["writePolicy"] ?? "preview-approve",
          maxCostMicros: run.budget.maxCostMicros,
          deadline: null,
        })
      : null;
    const state: RunState = {
      run,
      scheduler: approved && plan !== null ? new RunScheduler(plan) : null,
      plan,
      contract,
      budget: new BudgetTracker(run.budget, {
        onThreshold: (event) => {
          this.emit(run.id, "budget.threshold", { resource: event.resource, fraction: event.fraction, current: event.current, limit: event.limit }, nowIso());
        },
        onExceeded: (event) => {
          this.emit(run.id, "budget.exceeded", { resource: event.resource, current: event.current, limit: event.limit }, nowIso());
        },
      }, run.createdAt),
      controller: new AbortController(),
      historicalSummary: null,
      loopDetector: new LoopDetector(),
      modelCallCount: 0,
      repairAttempts: 0,
      lastPlanRevision,
      pendingActionId: null,
      pauseRequested: false,
    };
    this.states.set(run.id, state);
    // Durability: a step with a settled successful invocation is verified
    // evidence; without this restore a restart would replay verified steps.
    if (state.scheduler !== null && plan !== null) {
      const succeededSteps = new Set(
        this.deps.invocations.listForRun(run.id)
          .filter((invocation) => invocation.status === "succeeded")
          .map((invocation) => invocation.stepId),
      );
      const restored: Record<string, StepExecutionStatus> = {};
      for (const step of plan.steps) {
        if (succeededSteps.has(step.id)) restored[step.id] = "verified";
      }
      if (Object.keys(restored).length > 0) state.scheduler.restore(restored);
    }
    return state;
  }
}

export interface ToolMetadata {
  readonly toolId: string;
  readonly title: string;
  readonly purpose: string;
  readonly risk: "read" | "reversible-write" | "external-write" | "destructive";
  readonly operations: readonly OperationClass[];
  readonly verb: string;
  readonly reversible: boolean;
  readonly previewable: boolean;
  readonly inputShape: string;
}

function sha256Short(text: string): string {
  // Short digest for observation records (full digests live in provenance).
  const bytes = new TextEncoder().encode(text);
  let h1 = 0x811c9dc5;
  for (const byte of bytes) {
    h1 = ((h1 ^ byte) * 0x01000193) >>> 0;
  }
  return `fnv1a:${h1.toString(16).padStart(8, "0")}`;
}

function summarizeOutput(output: unknown): string {
  if (output === null || output === undefined) {
    return "(empty result)";
  }
  const json = JSON.stringify(output);
  if (json === undefined) {
    return "(unserializable result)";
  }
  if (json.length <= 1200) {
    return json;
  }
  return `${json.slice(0, 1200)}… (truncated)`;
}

function deriveTargets(toolId: string, args: Record<string, unknown>): readonly ResourceTarget[] {
  const targets: ResourceTarget[] = [];
  const pushFile = (value: unknown, label: string): void => {
    if (typeof value === "string" && (value.startsWith("/") || /^[A-Za-z]:[\\/]/u.test(value))) {
      targets.push({ kind: "file", id: value, label });
    }
  };
  switch (toolId) {
    case "fs.list":
    case "fs.search":
      pushFile(args.root ?? args.path, "folder to inspect");
      break;
    case "fs.read":
      pushFile(args.path, "file to read");
      break;
    case "fs.create":
    case "fs.edit":
      pushFile(args.path, "file to write");
      break;
    case "fs.move":
      pushFile(args.fromPath, "move source");
      pushFile(args.toPath, "move destination");
      break;
    case "fs.delete":
      pushFile(args.path, "file to delete");
      break;
    case "net.fetch":
      if (typeof args.url === "string") {
        targets.push({ kind: "network", id: args.url, label: "web fetch target" });
      }
      break;
    default:
      if (toolId.startsWith("mcp.")) {
        targets.push({ kind: "connector-record", id: toolId, label: "MCP tool call" });
      }
      break;
  }
  return targets;
}

function emptyContract(runId: string): PlanContract {
  return contractFromPlan({
    runId,
    revision: 0,
    plan: { workspaceScopes: [], limits: { maxToolCalls: 1 } },
    allowedOperationClasses: operationClassesForPlan({ steps: [], goal: "", assumptions: [], questionsForUser: [], workspaceScopes: [], completionCriteria: [], limits: { maxToolCalls: 1, maxWallTimeSeconds: 1, maxModelCalls: 1 }, schemaVersion: 2 }),
    maxCostMicros: null,
    deadline: null,
    writePolicy: "preview-approve",
  });
}

function assertTransition(from: string, to: import("@co-think/contracts").RunStatus): void {
  const table: Record<string, readonly string[]> = {
    created: ["planning", "cancelled"],
    planning: ["awaiting-plan-approval", "ready", "blocked", "failed", "cancelling"],
    "awaiting-plan-approval": ["ready", "planning", "cancelled"],
    ready: ["running", "cancelling"],
    running: ["awaiting-action-approval", "awaiting-user-input", "verifying", "ready", "blocked", "partial", "completed", "failed", "cancelling"],
    "awaiting-action-approval": ["running", "ready", "cancelled", "cancelling"],
    "awaiting-user-input": ["running", "ready", "cancelled", "cancelling"],
    verifying: ["running", "ready", "partial", "completed", "failed", "blocked", "cancelling"],
    completed: [],
    partial: ["running"],
    blocked: ["running"],
    failed: [],
    cancelling: ["cancelled", "partial"],
    cancelled: [],
    interrupted: ["reconciling", "ready", "cancelled"],
    reconciling: ["ready", "blocked", "failed", "partial"],
  };
  const allowed = table[from] ?? [];
  if (!allowed.includes(to)) {
    throw new CoordinatorError("run/invalid-transition", `illegal transition ${from} -> ${to}`, "An internal state error occurred.");
  }
}

/* ------------------------------------------------------------------ *
 * Static tool metadata: known before capabilities exist. Built once from
 * a zero-capability registry; MCP tools add their own metadata at runtime.
 * ------------------------------------------------------------------ */

const STATIC_REGISTRY: ToolRegistry = buildBuiltinRegistry({ capabilities: [], networkFetchAllowed: false }).registry;

export const STATIC_TOOL_METADATA: ReadonlyMap<string, ToolMetadata> = new Map(
  STATIC_REGISTRY.describeAll().map((description) => {
    const tool = STATIC_REGISTRY.get(description.id)!;
    const reversible = description.risk === "read" || description.risk === "reversible-write";
    const verb =
      description.id === "fs.create" ? "Create file" :
      description.id === "fs.edit" ? "Overwrite file" :
      description.id === "fs.move" ? "Move file" :
      description.id === "fs.delete" ? "Delete file" :
      description.id === "net.fetch" ? "Fetch web page" :
      `Run ${description.title}`;
    return [
      description.id,
      {
        toolId: description.id,
        title: description.title,
        purpose: description.purpose,
        risk: description.risk,
        operations: [...tool.operations],
        verb,
        reversible,
        previewable: description.supportsDryRun && (description.risk === "reversible-write" || description.risk === "destructive"),
        inputShape: description.inputShape,
      } satisfies ToolMetadata,
    ] as const;
  }),
);

export function staticToolIds(): readonly string[] {
  return [...STATIC_TOOL_METADATA.keys()].sort();
}

export { digestEquals, APP_POLICY_ITEM_ID };

