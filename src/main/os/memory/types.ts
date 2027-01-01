/**
 * SelfImpulse OS — memory/types
 *
 * The memory service contract. The model PROPOSES; code decides. Write rules
 * (rejection of passwords/cards/IDs, ask-before-save for sensitive Home data,
 * source labelling, conflict questions instead of silent overwrite,
 * off-the-record = nothing) live in the service, not in prompts.
 */

import type { MemoryRecord, MemoryWriteProposal, MemoryType } from "../schemas/shared";

export interface RecallQuery {
  /** The current conversational need (used for semantic + keyword recall). */
  text: string;
  /** Desk: filter by client/project compartment BEFORE searching. */
  compartment?: string | null;
  /** Max items to return (loop calls with the recall window). */
  limit?: number;
  /** Only pinned items (Memory screen "pinned" tab). */
  pinnedOnly?: boolean;
}

export interface RecalledMemory {
  record: MemoryRecord;
  score: number;
  reason: string;
}

export interface MemoryWriteResult {
  status: "written" | "rejected" | "needs_consent" | "conflict" | "off_record";
  record?: MemoryRecord;
  conflictWith?: MemoryRecord;
  rejectionReason?: string;
}

export interface MemoryForgetOptions {
  /** Also remove embeddings, cached summaries, checkpoints containing it. */
  deep: boolean;
}

export interface MemoryService {
  readonly space: "home" | "desk";

  /** Model proposal -> code decision (see write rules). */
  proposeWrite(proposal: MemoryWriteProposal, opts: { offRecord: boolean }): Promise<MemoryWriteResult>;
  /** User consent for a previously-flagged sensitive write. */
  consentWrite(proposal: MemoryWriteProposal): Promise<MemoryWriteResult>;
  /** Resolve a conflict by choosing or merging. */
  resolveConflict(id: string, keep: "old" | "new"): Promise<MemoryRecord>;

  /** Hybrid recall: meaning + keyword + recency + pinned, compartment-first. */
  recall(query: RecallQuery): Promise<RecalledMemory[]>;

  /** Memory screen operations. */
  list(opts: { includeDeleted?: boolean; type?: MemoryType }): Promise<MemoryRecord[]>;
  edit(id: string, newContent: string): Promise<MemoryRecord>;
  pin(id: string, pinned: boolean): Promise<MemoryRecord>;
  forget(id: string, opts: MemoryForgetOptions): Promise<void>;

  /** Expiry sweep — data past expiresAt cannot be recalled ever again. */
  sweepExpiry(): Promise<{ removed: number }>;

  /** Data rights: content-complete export (in-space only). */
  exportAll(): Promise<MemoryRecord[]>;

  /** Redaction rules: reject passwords, card numbers, government IDs.
   *  (Also provided as a static on MemoryServiceImpl — TS interfaces cannot
   *  declare static members, so the instance member carries the contract.) */
  redactCheck(content: string): { ok: boolean; reason?: string };
}

/** Embedding driver (local deterministic by default; remote when configured). */
export interface EmbeddingDriver {
  readonly id: string;
  embed(text: string): Promise<number[]>;
  embedBatch(texts: readonly string[]): Promise<number[][]>;
  readonly dim: number;
}

/** Deterministic local embedding: token-hash TF vector, cosine-comparable. */
export interface LocalEmbeddingConfig {
  dim: number;
  /** Hash rounds for the token fingerprint. */
  seed: number;
}

export const LOCAL_EMBEDDING_DEFAULTS: LocalEmbeddingConfig = { dim: 192, seed: 0x5eed_11fe };
