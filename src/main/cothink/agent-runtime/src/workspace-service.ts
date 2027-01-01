/**
 * WorkspaceService: product-level orchestration over the domain packages.
 *
 * The desktop shell talks to this service, not to individual repositories.
 * It is still headless: no Electron, no React, no renderer types.
 */

import {
  workspaceId,
  type AttentionPolicy,
  type Briefing,
  type Commitment,
  type ContextClaim,
  type DismissalReason,
  type Goal,
  type HandoffCapsule,
  type HomeOverview,
  type KnowledgeQuery,
  type OperationalReport,
  type Opportunity,
  type Playbook,
  type Routine,
  type RunRecord,
  type SurfaceId,
  type WorkspaceProvenance,
} from "@co-think/contracts";
import type {
  ApprovalBroker,
} from "@co-think/policy";
import type {
  ArtifactRepository,
  AttentionRepository,
  BriefingRepository,
  ClaimRepository,
  CommitmentRepository,
  ConnectorRepository,
  DriftSignalRepository,
  GoalRepository,
  HandoffRepository,
  OpportunityRepository,
  PlaybookRepository,
  RoutineRepository,
  RunRepository,
} from "@co-think/storage";
import type { GoalRadar, RadarScanResult, NotificationRecorder, ReceptivityLearner } from "@co-think/proactivity";import type { WorkspaceSignal } from "@co-think/proactivity";
import type { ContextVault, RetrievalResult } from "@co-think/knowledge";
import type { CommitmentService } from "@co-think/commitments";
import type { ConnectorService } from "@co-think/connectors";
import type { PlaybookService } from "@co-think/playbooks";
import type { BriefingComposer, OperationalReportBuilder, TrendBuilder } from "@co-think/reporting";
import type { HandoffService } from "@co-think/selfimpulse";
import type { RunCoordinator } from "./coordinator.js";
import type { GrantStore } from "@co-think/policy";

export interface WorkspaceDeps {
  readonly goals: GoalRepository;
  readonly opportunities: OpportunityRepository;
  readonly attention: AttentionRepository;
  readonly claims: ClaimRepository;
  readonly commitments: CommitmentRepository;
  readonly playbooks: PlaybookRepository;
  readonly routines: RoutineRepository;
  readonly briefings: BriefingRepository;
  readonly connectors: ConnectorRepository;
  readonly handoffs: HandoffRepository;
  readonly runs: RunRepository;
  readonly artifacts: ArtifactRepository;
  readonly grants: GrantStore;
  readonly approvals: ApprovalBroker;
  readonly coordinator: RunCoordinator;
  readonly radar: GoalRadar;
  readonly vault: ContextVault;
  readonly commitmentService: CommitmentService;
  readonly connectorService: ConnectorService;
  readonly playbookService: PlaybookService;
  readonly briefingComposer: BriefingComposer;
  readonly reports: OperationalReportBuilder;
  readonly trends: TrendBuilder;
  readonly handoffService: HandoffService;
  readonly driftSignals: DriftSignalRepository;
  readonly notificationRecorder: NotificationRecorder;
  readonly learner: ReceptivityLearner;
}

export class WorkspaceService {
  private readonly deps: WorkspaceDeps;

  constructor(deps: WorkspaceDeps) {
    this.deps = deps;
  }

  /* ------------------------------ goals ------------------------------ */

  createGoal(
    input: {
      title: string;
      description?: string;
      priority?: number;
      deadline?: string | null;
      tags?: readonly string[];
    },
    now: string,
  ): Goal {
    const title = input.title.trim();
    if (title.length === 0) {
      throw new Error("A goal needs a title.");
    }
    if (input.deadline != null && !Number.isFinite(Date.parse(input.deadline))) {
      throw new Error("The goal deadline is not a valid date.");
    }
    const goal: Goal = {
      id: workspaceId("goal"),
      title: title.slice(0, 300),
      description: (input.description ?? "").slice(0, 4000),
      status: "active",
      priority: clampPriority(input.priority ?? 3),
      progress: 0,
      deadline: input.deadline ?? null,
      tags: [...(input.tags ?? [])].slice(0, 20),
      source: "user",
      createdAt: now,
      updatedAt: now,
      lastTouchedAt: now,
    };
    this.deps.goals.create(goal);
    return goal;
  }

  updateGoal(
    id: string,
    patch: Partial<Pick<Goal, "title" | "description" | "status" | "priority" | "progress" | "deadline" | "tags">>,
    now: string,
  ): Goal {
    const existing = this.deps.goals.get(id);
    if (existing === null) {
      throw new Error("That goal no longer exists.");
    }
    const updated: Goal = {
      ...existing,
      ...patch,
      priority: patch.priority === undefined ? existing.priority : clampPriority(patch.priority),
      progress: patch.progress === undefined ? existing.progress : Math.max(0, Math.min(100, patch.progress)),
      updatedAt: now,
      lastTouchedAt: now,
    };
    this.deps.goals.update(updated);
    return updated;
  }

  listGoals(): readonly Goal[] {
    return this.deps.goals.list();
  }

  /* --------------------------- opportunities -------------------------- */

  async scan(
    signals: readonly WorkspaceSignal[],
    now: string,
    allowedScopes?: readonly string[],
  ): Promise<RadarScanResult> {
    const scopes = allowedScopes ?? this.deps.grants.active().map((grant) => grant.canonicalRoot);
    return this.deps.radar.scan({ signals, now, allowedScopes: scopes });
  }

  decideOpportunity(
    id: string,
    decision: "accepted" | "dismissed" | "snoozed",
    now: string,
    reason: string | null = null,
  ): Opportunity | null {
    const opportunity = this.deps.radar.decide(id, decision, now, reason);
    if (opportunity !== null && decision === "dismissed") {
      // §11.6: a dismissal carries its reason into the receptivity profile.
      const known: readonly DismissalReason[] = ["not-useful", "wrong-time", "wrong-topic", "too-frequent", "other"];
      const learned = reason !== null && (known as readonly string[]).includes(reason) ? (reason as DismissalReason) : "other";
      this.deps.learner.recordDismissal({ goalId: opportunity.goalId, reason: learned, now });
    }
    return opportunity;
  }

  listOpportunities(status?: Opportunity["status"]): readonly Opportunity[] {
    return this.deps.opportunities.list(status);
  }

  setAttentionPolicy(policy: AttentionPolicy): void {
    this.deps.radar.setPolicy(policy);
  }

  attentionPolicy(): AttentionPolicy {
    return this.deps.radar.policy;
  }

  /* ----------------------------- knowledge ---------------------------- */

  addClaim(
    input: {
      statement: string;
      subject: string;
      trust: ContextClaim["trust"];
      confidence: number;
      source: WorkspaceProvenance;
      tags?: readonly string[];
      expiresAt?: string | null;
    },
    now: string,
  ) {
    return this.deps.vault.add({ ...input, now });
  }

  retrieveKnowledge(query: KnowledgeQuery, now: string): RetrievalResult {
    return this.deps.vault.retrieve(query, now);
  }

  listClaims(options: { includeQuarantined?: boolean; limit?: number } = {}): readonly ContextClaim[] {
    return this.deps.vault.list(options);
  }

  forgetClaim(id: string, now: string): boolean {
    return this.deps.vault.forget(id, now);
  }

  quarantineClaim(id: string, now: string): boolean {
    return this.deps.vault.quarantine(id, now);
  }

  restoreClaim(id: string, now: string): boolean {
    return this.deps.vault.restore(id, now);
  }

  /* ---------------------------- commitments --------------------------- */

  createCommitment(
    input: {
      title: string;
      detail?: string;
      dueAt: string;
      remindAt?: string | null;
      source?: Commitment["source"];
      goalId?: string | null;
      runId?: string | null;
    },
    now: string,
  ): Commitment {
    return this.deps.commitmentService.create(input, now);
  }

  completeCommitment(id: string, now: string, note: string | null = null): Commitment | null {
    return this.deps.commitmentService.complete(id, now, note);
  }

  cancelCommitment(id: string, now: string, note: string | null = null): Commitment | null {
    return this.deps.commitmentService.cancel(id, now, note);
  }

  listCommitments(status?: Commitment["status"]): readonly Commitment[] {
    return this.deps.commitmentService.list(status);
  }

  /* ----------------------------- playbooks ---------------------------- */

  listPlaybooks(): readonly Playbook[] {
    return this.deps.playbookService.list();
  }

  listRoutines(): readonly Routine[] {
    return this.deps.playbookService.listRoutines();
  }

  createRoutine(
    input: {
      playbookId: string;
      name: string;
      cron: string;
      goalTemplate: string;
      timezone?: string;
      enabled?: boolean;
    },
    now: string,
  ): Routine {
    return this.deps.playbookService.createRoutine(input, now);
  }

  setRoutineEnabled(id: string, enabled: boolean, now: string): boolean {
    return this.deps.playbookService.setRoutineEnabled(id, enabled, now);
  }

  /** Compile a playbook and create a run that waits for plan approval. */
  async startPlaybook(
    playbookId: string,
    inputs: Readonly<Record<string, string>>,
    now: string,
    goalOverride?: string,
  ): Promise<{ run: RunRecord; playbook: Playbook }> {
    const playbook = this.deps.playbookService.get(playbookId);
    if (playbook === null) {
      throw new Error("That playbook does not exist.");
    }
    const scopes = this.deps.grants.active().map((grant) => grant.canonicalRoot);
    const generation = this.deps.playbookService.compile(playbookId, {
      inputs,
      workspaceScopes: scopes,
      goalOverride,
    });
    const run = this.deps.coordinator.createRun(generation.goal);
    await this.deps.coordinator.startFromPlan(run.id, generation, `Playbook ${playbook.name} v${playbook.version}`);
    return { run, playbook };
  }

  /** Start every routine whose slot has arrived. Returns started run ids. */
  async tickRoutines(now: string): Promise<readonly string[]> {
    if (this.deps.grants.active().length === 0) {
      return [];
    }
    const started: string[] = [];
    for (const routine of this.deps.playbookService.dueRoutines(now)) {
      try {
        const result = await this.startPlaybook(routine.playbookId, {}, now, routine.goalTemplate);
        started.push(result.run.id);
        this.deps.playbookService.markRoutineRun(routine.id, now);
      } catch {
        // A failing routine stays due; the next tick retries and the error is
        // visible through the run history rather than swallowed silently.
      }
    }
    return started;
  }

  /* ----------------------------- briefing ----------------------------- */

  generateBriefing(now: string, kind: Briefing["kind"] = "daily"): Briefing {
    return this.deps.briefingComposer.generate(now, kind);
  }

  latestBriefing(): Briefing | null {
    return this.deps.briefingComposer.latest();
  }

  dailyReport(now: string, days = 7): OperationalReport {
    return this.deps.reports.build({
      start: new Date(Date.parse(now) - days * 86_400_000).toISOString(),
      end: now,
    });
  }

  /** The period compared against the equal-length window before it. */
  trendReport(now: string, days = 7): ReturnType<TrendBuilder["build"]> {
    return this.deps.trends.build({
      start: new Date(Date.parse(now) - days * 86_400_000).toISOString(),
      end: now,
    });
  }

  /* ------------------------------- home ------------------------------- */

  homeOverview(now: string): HomeOverview {
    const goals = this.deps.goals.list("active");
    const opportunities = this.deps.opportunities.list("new");
    const commitments = this.deps.commitments.list("open");
    const latest = this.deps.briefings.latest();
    const newestChange = [
      ...goals.map((goal) => goal.updatedAt),
      ...opportunities.map((opportunity) => opportunity.decidedAt ?? opportunity.createdAt),
      ...commitments.map((commitment) => commitment.updatedAt),
    ].reduce((latestAt, candidate) => (candidate > latestAt ? candidate : latestAt), "");
    const fresh =
      latest !== null &&
      latest.generatedAt >= newestChange &&
      Date.parse(now) - Date.parse(latest.generatedAt) < 30 * 60_000;
    const briefing = fresh ? latest : this.deps.briefingComposer.generate(now);
    const attention = this.deps.attention.listRecent(
      new Date(Date.parse(now) - 7 * 86_400_000).toISOString(),
    );
    const driftSignals = this.deps.driftSignals.open(100);
    const recentClaims = this.deps.claims.list({ limit: 40 });
    const activeRuns = this.deps.runs.list(500, true);
    const pending = this.deps.approvals.pending(now as import("@co-think/contracts").IsoTimestamp);
    return {
      generatedAt: now,
      briefing,
      goals: [...goals],
      opportunities: [...opportunities],
      commitments: commitments.slice(0, 50),
      attention: attention.slice(0, 50),
      driftSignals: [...driftSignals],
      recentClaims: [...recentClaims],
      notificationDecisions: [
        ...this.deps.notificationRecorder.recent(
          new Date(Date.parse(now) - 7 * 86_400_000).toISOString(),
          50,
        ),
      ],
      counts: {
        activeGoals: goals.length,
        openCommitments: commitments.length,
        newOpportunities: opportunities.length,
        activeRuns: activeRuns.length,
        pendingApprovals: pending.length,
        openDriftSignals: driftSignals.length,
        knowledgeItems: recentClaims.length,
      },
    };
  }

  /** The user saw the drift signal; acknowledging never auto-applies anything. */
  acknowledgeDrift(signalId: string, now: string): boolean {
    this.deps.driftSignals.acknowledge(signalId, now);
    return true;
  }

  /** What the system learned from dismissal reasons (§11.6), for display and editing. */
  receptivityProfile(now: string): ReturnType<ReceptivityLearner["profile"]> {
    return this.deps.learner.profile(now);
  }

  /** The user can always reset what the system learned. */
  forgetLearning(): void {
    this.deps.learner.forget();
  }

  /* ------------------------------ handoff ----------------------------- */

  createHandoff(
    input: {
      title: string;
      summary: string;
      surface?: SurfaceId;
      runId?: string | null;
      goalId?: string | null;
      artifactIds?: readonly string[];
      openQuestions?: readonly string[];
    },
    now: string,
  ): HandoffCapsule {
    let artifactIds = input.artifactIds;
    if (artifactIds === undefined && input.runId != null) {
      artifactIds = this.deps.artifacts.listForRun(input.runId).map((artifact) => artifact.id);
    }
    return this.deps.handoffService.create({ ...input, artifactIds, now });
  }

  latestHandoff(): HandoffCapsule | null {
    return this.deps.handoffService.latest();
  }
}

function clampPriority(priority: number): number {
  return Math.max(1, Math.min(5, Math.round(priority)));
}
