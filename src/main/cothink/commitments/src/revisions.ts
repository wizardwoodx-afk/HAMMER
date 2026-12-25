/**
 * Revisions: every accepted change to a commitment is recorded, and nothing
 * changes without an accepted proposal.
 *
 * The sentinel may propose a new due time; it may never apply one. Applying
 * is a user action. The revision log is what makes "the deadline moved" a
 * detectable, auditable fact instead of a silent drift.
 */

import { workspaceId, type Commitment, type CommitmentRevision } from "@co-think/contracts";
import type { CommitmentRepository, CommitmentRevisionRepository } from "@co-think/storage";

export interface RevisionOptions {
  readonly commitments: CommitmentRepository;
  readonly revisions: CommitmentRevisionRepository;
}

export interface ApplyInput {
  readonly commitmentId: string;
  readonly field: "title" | "detail" | "dueAt";
  readonly to: string;
  readonly reason: string;
  readonly by: "user" | "accepted-proposal";
  readonly now: string;
}

export class RevisionLedger {
  private readonly commitments: CommitmentRepository;
  private readonly revisions: CommitmentRevisionRepository;

  constructor(options: RevisionOptions) {
    this.commitments = options.commitments;
    this.revisions = options.revisions;
  }

  history(commitmentId: string): readonly CommitmentRevision[] {
    return this.revisions.forCommitment(commitmentId);
  }

  /** How many times the due time has moved. Drift detection reads this. */
  dueMoveCount(commitmentId: string): number {
    return this.revisions.countDueMoves(commitmentId);
  }

  /**
   * Apply a change and record it. `by: "user"` is a direct edit from the
   * user; `by: "accepted-proposal"` is a sentinel proposal the user accepted.
   * Both are user actions — the agent has no path here.
   */
  apply(input: ApplyInput): Commitment {
    const commitment = this.commitments.get(input.commitmentId);
    if (commitment === null) {
      throw new Error(`unknown commitment: ${input.commitmentId}`);
    }
    if (commitment.status === "done" || commitment.status === "cancelled") {
      throw new Error("a resolved commitment does not change");
    }

    const from =
      input.field === "title" ? commitment.title : input.field === "detail" ? commitment.detail : commitment.dueAt;
    if (from === input.to) {
      return commitment;
    }

    if (input.field === "dueAt") {
      const due = Date.parse(input.to);
      if (!Number.isFinite(due)) {
        throw new Error("The new due time is not a valid date.");
      }
    }

    this.commitments.updateFields(
      input.commitmentId,
      input.field === "title" ? { title: input.to } : input.field === "detail" ? { detail: input.to } : { dueAt: input.to },
      input.now,
    );
    const revision: CommitmentRevision = {
      id: workspaceId("rev"),
      commitmentId: input.commitmentId,
      field: input.field,
      from,
      to: input.to,
      reason: input.reason.slice(0, 2000),
      by: input.by,
      at: input.now,
    };
    this.revisions.add(revision);
    return this.commitments.get(input.commitmentId) ?? commitment;
  }

  /** Read one commitment's current value for a field. */
  currentValue(commitment: Commitment, field: CommitmentRevision["field"]): string {
    return field === "title" ? commitment.title : field === "detail" ? commitment.detail : commitment.dueAt;
  }
}
