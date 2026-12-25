/**
 * The drift sentinel: evidence-backed divergence detection for commitments.
 *
 * Three kinds of divergence, each with its own evidence rule:
 * - deadline moved: the due time changed, recorded in the revision ledger;
 * - prerequisite unresolved: a watched dependency is still pending as the
 *   due time approaches;
 * - promised artifact missing: an artifact dependency was checked for and
 *   not found — but absence is evidence only for the exact searched scope,
 *   never proof the user did nothing elsewhere.
 *
 * Every signal carries a suggested next step and is a proposal. The sentinel
 * never reschedules, never sends apologies, never touches the commitment.
 * Resolved and withdrawn commitments stop generating alerts entirely.
 */

import { workspaceId, type Commitment, type CommitmentEvidence, type DriftSignal } from "@co-think/contracts";
import type {
  CommitmentDependencyRepository,
  CommitmentEvidenceRepository,
  CommitmentRepository,
  CommitmentRevisionRepository,
  DriftSignalRepository,
} from "@co-think/storage";

export interface DriftOptions {
  readonly commitments: CommitmentRepository;
  readonly dependencies: CommitmentDependencyRepository;
  readonly evidence: CommitmentEvidenceRepository;
  readonly revisions: CommitmentRevisionRepository;
  readonly signals: DriftSignalRepository;
}

/**
 * The scope checker is injected so the sentinel never invents a search. A
 * real implementation runs against the workspace index; tests inject a stub.
 */
export interface ArtifactScopeChecker {
  /** Search exactly this scope for the described artifact. */
  search(scope: string, description: string): { found: boolean; searchedScope: string };
}

export interface CheckOutcome {
  readonly signals: readonly DriftSignal[];
  readonly skipped: "resolved" | "unconfirmed" | null;
}

const DAY_MS = 86_400_000;

function severityRank(severity: DriftSignal["severity"]): number {
  return severity === "info" ? 0 : severity === "warn" ? 1 : 2;
}

export class DriftSentinel {
  private readonly commitments: CommitmentRepository;
  private readonly dependencies: CommitmentDependencyRepository;
  private readonly evidence: CommitmentEvidenceRepository;
  private readonly revisions: CommitmentRevisionRepository;
  private readonly signals: DriftSignalRepository;
  private readonly scopeChecker: ArtifactScopeChecker | null;

  constructor(options: DriftOptions, scopeChecker: ArtifactScopeChecker | null = null) {
    this.commitments = options.commitments;
    this.dependencies = options.dependencies;
    this.evidence = options.evidence;
    this.revisions = options.revisions;
    this.signals = options.signals;
    this.scopeChecker = scopeChecker;
  }

  /**
   * Check one commitment. Deduplicated: an unacknowledged signal of the same
   * kind is refreshed in place, not duplicated. Resolved and unconfirmed
   * commitments are skipped — alerts stop the moment a commitment resolves.
   */
  check(commitmentId: string, now: string): CheckOutcome {
    const commitment = this.commitments.get(commitmentId);
    if (commitment === null) {
      throw new Error(`unknown commitment: ${commitmentId}`);
    }
    if (commitment.status === "done" || commitment.status === "cancelled") {
      return { signals: [], skipped: "resolved" };
    }
    if (!commitment.confirmed) {
      if (!this.signals.hasOpen(commitmentId, "unconfirmed")) {
        const signal = this.build(commitment, "unconfirmed", "info", now, {
          detail: "This commitment came from vague wording and needs your confirmation before it is watched.",
          suggestedNextStep: "Confirm or reword the commitment.",
        });
        this.signals.add(signal);
        return { signals: [signal], skipped: "unconfirmed" };
      }
      return { signals: [], skipped: "unconfirmed" };
    }

    const produced: DriftSignal[] = [];
    const overdue = this.checkOverdue(commitment, now);
    if (overdue !== null) produced.push(overdue);
    const moved = this.checkDeadlineMoved(commitment, now);
    if (moved !== null) produced.push(moved);
    produced.push(...this.checkPrerequisites(commitment, now));
    produced.push(...this.checkArtifacts(commitment, now));

    const added: DriftSignal[] = [];
    for (const signal of produced) {
      const existing = this.signals.openFor(commitmentId).find((entry) => entry.kind === signal.kind);
      if (existing !== undefined) {
        // Escalate in place: a warn that became high must surface again, but
        // a repeat of the same severity is noise, not news.
        if (severityRank(existing.severity) < severityRank(signal.severity)) {
          this.signals.acknowledge(existing.id, now);
          this.signals.add(signal);
          added.push(signal);
        }
        continue;
      }
      this.signals.add(signal);
      added.push(signal);
    }
    return { signals: added, skipped: null };
  }

  /** Check every open, confirmed commitment; returns how many signals were new. */
  checkAll(now: string): number {
    let created = 0;
    for (const commitment of this.commitments.list("open")) {
      created += this.check(commitment.id, now).signals.length;
    }
    return created;
  }

  openSignals(limit = 100): readonly DriftSignal[] {
    return this.signals.open(limit);
  }

  signalsFor(commitmentId: string): readonly DriftSignal[] {
    return this.signals.forCommitment(commitmentId);
  }

  acknowledge(signalId: string, at: string): void {
    this.signals.acknowledge(signalId, at);
  }

  /** Record evidence for a commitment; the audit trail drift is judged against. */
  recordEvidence(input: {
    commitmentId: string;
    kind: CommitmentEvidence["kind"];
    ref: string;
    label: string;
    scope?: string | null;
    now: string;
  }): void {
    this.evidence.add({
      id: workspaceId("ev"),
      commitmentId: input.commitmentId,
      kind: input.kind,
      ref: input.ref,
      label: input.label,
      scope: input.scope ?? null,
      observedAt: input.now,
    });
  }

  /** Watch a new dependency. */
  watch(input: {
    commitmentId: string;
    kind: "prerequisite" | "artifact" | "input";
    description: string;
    scope?: string | null;
    now: string;
  }): void {
    this.dependencies.add({
      id: workspaceId("dep"),
      commitmentId: input.commitmentId,
      kind: input.kind,
      description: input.description,
      status: "pending",
      scope: input.scope ?? null,
      resolvedAt: null,
      createdAt: input.now,
      updatedAt: input.now,
    });
  }

  resolveDependency(dependencyId: string, at: string): boolean {
    const dependency = this.dependencies.get(dependencyId);
    if (dependency === null || dependency.status === "resolved") return false;
    this.dependencies.setStatus(dependencyId, "resolved", at);
    return true;
  }

  dependenciesFor(commitmentId: string) {
    return this.dependencies.forCommitment(commitmentId);
  }

  /** Evidence trail for one commitment, newest first. */
  evidenceFor(commitmentId: string) {
    return this.evidence.forCommitment(commitmentId);
  }

  private checkOverdue(commitment: Commitment, now: string): DriftSignal | null {
    if (commitment.status !== "open") return null;
    const due = Date.parse(commitment.dueAt);
    const at = Date.parse(now);
    if (!Number.isFinite(due) || !Number.isFinite(at) || due >= at) return null;
    const days = Math.floor((at - due) / DAY_MS);
    return this.build(commitment, "overdue", days >= 7 ? "high" : "warn", now, {
      detail: `The commitment is ${days} day${days === 1 ? "" : "s"} past its due time and still open.`,
      suggestedNextStep: "Complete it, propose a new due time, or withdraw the commitment.",
    });
  }

  private checkDeadlineMoved(commitment: Commitment, now: string): DriftSignal | null {
    const moves = this.revisions.countDueMoves(commitment.id);
    if (moves < 2) return null;
    return this.build(commitment, "deadline-moved", moves >= 3 ? "high" : "warn", now, {
      detail: `The due time has moved ${moves} times since this commitment was made.`,
      suggestedNextStep: "Re-check the real deadline and set it once, or split the commitment.",
    });
  }

  private checkPrerequisites(commitment: Commitment, now: string): DriftSignal[] {
    const due = Date.parse(commitment.dueAt);
    const at = Date.parse(now);
    if (!Number.isFinite(due) || !Number.isFinite(at)) return [];
    const horizon = due - 2 * DAY_MS;
    if (at < horizon) return [];
    const open = this.dependencies
      .forCommitment(commitment.id)
      .filter((dependency) => dependency.kind === "prerequisite" && dependency.status === "pending");
    if (open.length === 0) return [];
    return [
      this.build(commitment, "prerequisite-open", "warn", now, {
        detail: `${open.length} prerequisite${open.length === 1 ? " remains" : "s remain"} unresolved with the due time approaching: ${open
          .map((dependency) => dependency.description)
          .join("; ")}.`,
        suggestedNextStep: "Resolve the prerequisites, or move the due time with a reason.",
        evidenceRefs: open.map((dependency) => dependency.id),
      }),
    ];
  }

  private checkArtifacts(commitment: Commitment, now: string): DriftSignal[] {
    if (this.scopeChecker === null) return [];
    const artifacts = this.dependencies
      .forCommitment(commitment.id)
      .filter((dependency) => dependency.kind === "artifact" && dependency.status === "pending");
    const signals: DriftSignal[] = [];
    for (const artifact of artifacts) {
      const scope = artifact.scope ?? "";
      if (scope.length === 0) continue;
      const result = this.scopeChecker.search(scope, artifact.description);
      // Absence is evidence only for the exact searched scope.
      this.evidence.add({
        id: workspaceId("ev"),
        commitmentId: commitment.id,
        kind: "scope-check",
        ref: artifact.id,
        label: `Searched "${result.searchedScope}" for: ${artifact.description}`,
        scope: result.searchedScope,
        observedAt: now,
      });
      if (result.found) {
        this.dependencies.setStatus(artifact.id, "resolved", now);
        continue;
      }
      this.dependencies.setStatus(artifact.id, "missing", now);
      signals.push(
        this.build(commitment, "artifact-missing", "warn", now, {
          detail: `The promised artifact "${artifact.description}" was not found in the searched scope "${result.searchedScope}".`,
          suggestedNextStep: "Check whether it lives outside the searched scope, or produce it before the due time.",
          evidenceRefs: [artifact.id],
        }),
      );
    }
    return signals;
  }

  private build(
    commitment: Commitment,
    kind: DriftSignal["kind"],
    severity: DriftSignal["severity"],
    now: string,
    parts: { detail: string; suggestedNextStep: string; evidenceRefs?: readonly string[] },
  ): DriftSignal {
    return {
      id: workspaceId("drift"),
      commitmentId: commitment.id,
      kind,
      severity,
      detail: parts.detail,
      suggestedNextStep: parts.suggestedNextStep,
      evidenceRefs: [...(parts.evidenceRefs ?? [])],
      detectedAt: now,
      acknowledgedAt: null,
    };
  }
}
