/**
 * Commitments: promises with a due time, a source, and a follow-through
 * record. They are deliberately separate from runs — a run is work the agent
 * performs, a commitment is something the user agreed to do or receive.
 *
 * The service composes the three depth pieces:
 * - the vagueness gate (a commitment from vague wording is unconfirmed until
 *   the user confirms it),
 * - the revision ledger (changes are recorded; nothing changes silently),
 * - the drift sentinel (evidence-backed divergence, proposals only).
 */

import {
  workspaceId,
  type Commitment,
  type CommitmentEvidence,
  type DriftSignal,
  type Opportunity,
} from "@co-think/contracts";
import type {
  CommitmentDependencyRepository,
  CommitmentEvidenceRepository,
  CommitmentRepository,
  CommitmentRevisionRepository,
  DriftSignalRepository,
} from "@co-think/storage";
import { assessVagueness } from "./vagueness.js";
import { RevisionLedger, type ApplyInput } from "./revisions.js";
import { DriftSentinel, type ArtifactScopeChecker, type CheckOutcome } from "./drift.js";

export interface CommitmentServiceOptions {
  readonly commitments: CommitmentRepository;
  readonly evidence: CommitmentEvidenceRepository;
  readonly dependencies: CommitmentDependencyRepository;
  readonly revisions: CommitmentRevisionRepository;
  readonly signals: DriftSignalRepository;
  readonly scopeChecker?: ArtifactScopeChecker | null;
}

export interface CreateCommitmentInput {
  readonly title: string;
  readonly detail?: string;
  /** The explicit user statement or approved extraction behind the promise. */
  readonly statement?: string;
  readonly dueAt: string;
  readonly remindAt?: string | null;
  readonly source?: Commitment["source"];
  readonly goalId?: string | null;
  readonly runId?: string | null;
}

export class CommitmentService {
  private readonly commitments: CommitmentRepository;
  readonly ledger: RevisionLedger;
  readonly sentinel: DriftSentinel;

  constructor(options: CommitmentServiceOptions) {
    this.commitments = options.commitments;
    this.ledger = new RevisionLedger({ commitments: options.commitments, revisions: options.revisions });
    this.sentinel = new DriftSentinel(
      {
        commitments: options.commitments,
        dependencies: options.dependencies,
        evidence: options.evidence,
        revisions: options.revisions,
        signals: options.signals,
      },
      options.scopeChecker ?? null,
    );
  }

  /**
   * Create a commitment. Vague wording is recorded but unconfirmed: the
   * acceptance rule is that the agent cannot create a commitment from vague
   * language without confirmation, so the sentinel treats unconfirmed
   * commitments as pending user review instead of watchable promises.
   */
  create(input: CreateCommitmentInput, now: string): Commitment {
    const due = Date.parse(input.dueAt);
    if (!Number.isFinite(due)) {
      throw new Error("A commitment needs a valid due time.");
    }
    if (input.remindAt != null) {
      const remind = Date.parse(input.remindAt);
      if (!Number.isFinite(remind)) {
        throw new Error("The reminder time is not valid.");
      }
      if (remind > due) {
        throw new Error("A reminder cannot be after the commitment is due.");
      }
    }
    const title = input.title.trim().slice(0, 300);
    if (title.length === 0) {
      throw new Error("A commitment needs a title.");
    }
    const statement = (input.statement ?? title).trim();
    const verdict = assessVagueness(statement, true);
    const commitment: Commitment = {
      id: workspaceId("com"),
      title,
      detail: (input.detail ?? "").slice(0, 4000),
      status: "open",
      statement: statement.slice(0, 4000),
      confirmed: verdict.concrete,
      revision: 1,
      dueAt: input.dueAt,
      remindAt: input.remindAt ?? null,
      source: input.source ?? "user",
      goalId: input.goalId ?? null,
      runId: input.runId ?? null,
      createdAt: now,
      updatedAt: now,
      completedAt: null,
      outcomeNote: null,
    };
    this.commitments.create(commitment);
    if (!verdict.concrete) {
      this.sentinel.recordEvidence({
        commitmentId: commitment.id,
        kind: "user-statement",
        ref: commitment.id,
        label: `Vague wording held for confirmation: ${verdict.reasons.join(", ")}`,
        now,
      });
    }
    return commitment;
  }

  /** The user confirms the wording of a previously vague commitment. */
  confirm(id: string, now: string): Commitment | null {
    const commitment = this.commitments.get(id);
    if (commitment === null || commitment.confirmed) return null;
    this.commitments.setConfirmed(id, true, now);
    for (const signal of this.sentinel.signalsFor(id)) {
      if (signal.kind === "unconfirmed" && signal.acknowledgedAt === null) {
        this.sentinel.acknowledge(signal.id, now);
      }
    }
    return this.commitments.get(id);
  }

  /** Turn an accepted opportunity into a concrete, dated promise. */
  fromOpportunity(opportunity: Opportunity, dueAt: string, now: string): Commitment {
    return this.create(
      {
        title: opportunity.nextStep.slice(0, 300),
        detail: opportunity.summary,
        statement: opportunity.summary,
        dueAt,
        source: "opportunity",
        goalId: opportunity.goalId,
      },
      now,
    );
  }

  list(status?: Commitment["status"]): readonly Commitment[] {
    return this.commitments.list(status);
  }

  /** Unconfirmed commitments awaiting user confirmation. */
  unconfirmed(): readonly Commitment[] {
    return this.commitments.list("open").filter((commitment) => !commitment.confirmed);
  }

  get(id: string): Commitment | null {
    return this.commitments.get(id);
  }

  complete(id: string, now: string, note: string | null = null): Commitment | null {
    const commitment = this.commitments.get(id);
    if (commitment === null || (commitment.status !== "open" && commitment.status !== "missed")) {
      return null;
    }
    this.commitments.setStatus(id, "done", now, note);
    return this.commitments.get(id);
  }

  cancel(id: string, now: string, note: string | null = null): Commitment | null {
    const commitment = this.commitments.get(id);
    if (commitment === null || commitment.status !== "open") {
      return null;
    }
    this.commitments.setStatus(id, "cancelled", now, note);
    return this.commitments.get(id);
  }

  /**
   * Apply a change to a commitment. This is the only mutation path and it
   * records a revision; the agent proposes, the user applies.
   */
  applyChange(input: ApplyInput): Commitment {
    return this.ledger.apply(input);
  }

  revisionHistory(id: string) {
    return this.ledger.history(id);
  }

  /** Mark overdue commitments missed and return how many changed. */
  sweep(now: string): number {
    return this.commitments.markMissed(now);
  }

  /** Run a drift check pass over every open commitment. */
  checkDrift(now: string): number {
    return this.sentinel.checkAll(now);
  }

  checkOne(id: string, now: string): CheckOutcome {
    return this.sentinel.check(id, now);
  }

  openDriftSignals(limit = 100): readonly DriftSignal[] {
    return this.sentinel.openSignals(limit);
  }

  addEvidence(input: {
    commitmentId: string;
    kind: CommitmentEvidence["kind"];
    ref: string;
    label: string;
    scope?: string | null;
    now: string;
  }): void {
    this.sentinel.recordEvidence(input);
  }

  watchDependency(input: {
    commitmentId: string;
    kind: "prerequisite" | "artifact" | "input";
    description: string;
    scope?: string | null;
    now: string;
  }): void {
    this.sentinel.watch(input);
  }

  resolveDependency(dependencyId: string, at: string): boolean {
    return this.sentinel.resolveDependency(dependencyId, at);
  }

  dueWithin(now: string, hours: number): readonly Commitment[] {
    const end = new Date(Date.parse(now) + hours * 3_600_000).toISOString();
    return this.commitments.dueBetween(now, end);
  }

  openCount(): number {
    return this.commitments.countOpen();
  }
}
