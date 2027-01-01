/**
 * Repositories for the knowledge-depth layer.
 *
 * Sources, derivations, and reviews are separate tables because they answer
 * questions the claims table cannot: which sources still have consent, which
 * claims were derived from which, and what a human decided about a
 * quarantined claim. Rows are parsed through the contracts schemas on the way
 * out, exactly like the earlier repositories.
 */

import {
  ClaimDerivationSchema,
  ClaimReviewSchema,
  KnowledgeSourceSchema,
  type ClaimDerivation,
  type ClaimReview,
  type KnowledgeSource,
} from "@co-think/contracts";
import { rowNullableString, rowString, type SqliteDatabase } from "./db.js";

function num(value: unknown): number {
  return typeof value === "number" ? value : Number(value ?? 0);
}

/* ------------------------------------------------------------------ *
 * Sources
 * ------------------------------------------------------------------ */

export class KnowledgeSourceRepository {
  constructor(private readonly db: SqliteDatabase) {}

  upsert(source: KnowledgeSource): void {
    this.db
      .prepare(
        `INSERT INTO knowledge_sources (id, kind, label, root_path, consent_scope, revision, registered_at, revoked_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           kind = excluded.kind,
           label = excluded.label,
           root_path = excluded.root_path,
           consent_scope = excluded.consent_scope,
           revision = excluded.revision,
           revoked_at = excluded.revoked_at`,
      )
      .run(
        source.id,
        source.kind,
        source.label,
        source.rootPath,
        source.consentScope,
        source.revision,
        source.registeredAt,
        source.revokedAt,
      );
  }

  get(id: string): KnowledgeSource | null {
    const row = this.db.prepare(`SELECT * FROM knowledge_sources WHERE id = ?`).get(id) as
      | Record<string, unknown>
      | undefined;
    return row === undefined ? null : this.fromRow(row);
  }

  list(options: { includeRevoked?: boolean; limit?: number } = {}): readonly KnowledgeSource[] {
    const limit = options.limit ?? 200;
    const rows = (
      options.includeRevoked
        ? this.db.prepare(`SELECT * FROM knowledge_sources ORDER BY registered_at DESC LIMIT ?`).all(limit)
        : this.db.prepare(`SELECT * FROM knowledge_sources WHERE revoked_at IS NULL ORDER BY registered_at DESC LIMIT ?`).all(limit)
    ) as Record<string, unknown>[];
    return rows.map((row) => this.fromRow(row));
  }

  /** Flip the revocation marker only; the claim cascade lives in the service layer. */
  setRevoked(id: string, revokedAt: string | null): void {
    this.db.prepare(`UPDATE knowledge_sources SET revoked_at = ? WHERE id = ?`).run(revokedAt, id);
  }

  count(): number {
    const row = this.db.prepare(`SELECT COUNT(*) AS n FROM knowledge_sources`).get() as { n: number };
    return Number(row.n);
  }

  private fromRow(row: Record<string, unknown>): KnowledgeSource {
    return KnowledgeSourceSchema.parse({
      id: rowString(row, "id"),
      kind: rowString(row, "kind"),
      label: rowString(row, "label"),
      rootPath: rowNullableString(row, "root_path"),
      consentScope: rowString(row, "consent_scope"),
      revision: rowNullableString(row, "revision"),
      registeredAt: rowString(row, "registered_at"),
      revokedAt: rowNullableString(row, "revoked_at"),
    });
  }
}

/* ------------------------------------------------------------------ *
 * Derivations
 * ------------------------------------------------------------------ */

export class DerivationRepository {
  constructor(private readonly db: SqliteDatabase) {}

  add(derivation: ClaimDerivation): void {
    this.db
      .prepare(
        `INSERT INTO claim_derivations (id, claim_id, derived_from_id, created_at) VALUES (?, ?, ?, ?)`,
      )
      .run(derivation.id, derivation.claimId, derivation.derivedFromId, derivation.createdAt);
  }

  /** Claims directly derived from the given claim. */
  childrenOf(claimId: string): readonly ClaimDerivation[] {
    const rows = this.db
      .prepare(`SELECT * FROM claim_derivations WHERE derived_from_id = ? ORDER BY created_at`)
      .all(claimId) as Record<string, unknown>[];
    return rows.map((row) => this.fromRow(row));
  }

  /** What a claim was derived from; provenance walks upward through this. */
  parentsOf(claimId: string): readonly ClaimDerivation[] {
    const rows = this.db
      .prepare(`SELECT * FROM claim_derivations WHERE claim_id = ? ORDER BY created_at`)
      .all(claimId) as Record<string, unknown>[];
    return rows.map((row) => this.fromRow(row));
  }

  removeForClaim(claimId: string): void {
    this.db.prepare(`DELETE FROM claim_derivations WHERE claim_id = ?`).run(claimId);
  }

  private fromRow(row: Record<string, unknown>): ClaimDerivation {
    return ClaimDerivationSchema.parse({
      id: rowString(row, "id"),
      claimId: rowString(row, "claim_id"),
      derivedFromId: rowString(row, "derived_from_id"),
      createdAt: rowString(row, "created_at"),
    });
  }
}

/* ------------------------------------------------------------------ *
 * Reviews
 * ------------------------------------------------------------------ */

export class ReviewRepository {
  constructor(private readonly db: SqliteDatabase) {}

  add(review: ClaimReview): void {
    this.db
      .prepare(`INSERT INTO claim_reviews (id, claim_id, decision, note, decided_at) VALUES (?, ?, ?, ?, ?)`)
      .run(review.id, review.claimId, review.decision, review.note, review.decidedAt);
  }

  forClaim(claimId: string): readonly ClaimReview[] {
    const rows = this.db
      .prepare(`SELECT * FROM claim_reviews WHERE claim_id = ? ORDER BY decided_at DESC`)
      .all(claimId) as Record<string, unknown>[];
    return rows.map((row) => this.fromRow(row));
  }

  /** Whether any human decision exists for a claim. */
  hasDecision(claimId: string): boolean {
    const row = this.db.prepare(`SELECT 1 AS one FROM claim_reviews WHERE claim_id = ? LIMIT 1`).get(claimId) as
      | { one: number }
      | undefined;
    return row !== undefined;
  }

  private fromRow(row: Record<string, unknown>): ClaimReview {
    return ClaimReviewSchema.parse({
      id: rowString(row, "id"),
      claimId: rowString(row, "claim_id"),
      decision: rowString(row, "decision"),
      note: rowString(row, "note"),
      decidedAt: rowString(row, "decided_at"),
    });
  }
}
