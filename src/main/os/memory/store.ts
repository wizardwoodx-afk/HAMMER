/**
 * SelfImpulse OS — memory/store
 *
 * MemoryServiceImpl: the write rules enforced IN CODE, not in prompts. The
 * model proposes; this service decides. Every proposal walks a fixed
 * pipeline before a single byte is persisted:
 *
 *   1. off_record          -> nothing is written — no row, no event, no
 *                              tombstone (the whole point of off-record chat).
 *   2. redaction           -> card numbers (Luhn), credentials, government
 *                              ids, IBANs are rejected outright, every space.
 *   3. consent gate        -> sensitive data in the Home space is ask-first
 *                              by default (needs_consent; consentWrite then
 *                              bypasses exactly this gate).
 *   4. conflict           -> a live same-type/same-compartment record whose
 *                              embedding is > CONFLICT_SIMILARITY similar
 *                              blocks the write with a question, not a
 *                              silent duplicate/overwrite.
 *   5. write               -> content and the embedding vector are sealed
 *                              with the space keyring, a whitespace-collapsed
 *                              summary is derived, inferred sources are
 *                              confidence-capped at 0.6, and a content-blind
 *                              `memory.written` bus event is emitted.
 *
 * Recall is hybrid and compartment-first: meaning (cosine over sealed
 * embeddings) 0.55 + keyword (Jaccard over opened content) 0.20 + recency
 * (21-day half-life on createdAt) 0.15 + pinned 0.10. Deleted rows are
 * invisible (engine tombstones), expired rows are dropped AND permanently
 * removed on sight.
 */

import type { Clock } from "@/main/os/kernel/clock";
import { isoPlusDays, parseIsoMs } from "@/main/os/kernel/clock";
import type { SpaceEventBus } from "@/main/os/kernel/bus";
import { newId } from "@/main/os/kernel/ids";
import { OsError } from "@/main/os/kernel/errors";
import type { Space } from "@/main/os/kernel/space";
import type {
  MemoryRecord,
  MemorySourceKind,
  MemoryType,
  MemoryWriteProposal,
} from "@/main/os/schemas/shared";
import { parseWith, zMemoryWriteProposal } from "@/main/os/schemas/zod";
import { z } from "zod";
import type { SpaceStore, SpaceTable } from "@/main/os/storage";
import { openJson } from "@/main/os/storage";
import type { SpaceKeyring } from "@/main/os/wall/keys";
import { conflictQuestion, CONFLICT_SIMILARITY } from "./conflicts";
import { cosine, jaccard, tokenize } from "./embeddings";
import { redactCheck } from "./redact";
import type {
  EmbeddingDriver,
  MemoryForgetOptions,
  MemoryService,
  MemoryWriteResult,
  RecalledMemory,
  RecallQuery,
} from "./types";

/* ---------------------------------------------------------------- */
/* Tuning constants                                                  */
/* ---------------------------------------------------------------- */

/** Default recall window (also `osConfig().limits.recallWindow`'s default). */
export const RECALL_DEFAULT_LIMIT = 8;

/** Recall score weights — semantic, keyword, recency, pinned. */
export const RECALL_WEIGHTS = {
  semantic: 0.55,
  keyword: 0.2,
  recency: 0.15,
  pinned: 0.1,
} as const;

/** Recency half-life in days (exponential decay on `createdAt`). */
export const RECALL_RECENCY_HALF_LIFE_DAYS = 21;

/** Agent-inferred memories are capped at this confidence — labelled, never fact. */
export const AGENT_INFERRED_CONFIDENCE = 0.6;

/** Summary length cap: whitespace-collapsed prefix of the content. */
export const SUMMARY_MAX_CHARS = 110;

/** Deep-forget blanks derived artifacts to this marker (summary field). */
export const FORGOTTEN_SUMMARY = "[forgotten]";

/** Edit input must be non-empty text (zod min bound mirrors the proposal schema). */
const zEditContent = z.string().min(1);

/** The vocabulary of `RecalledMemory.reason` — names the dominant factor. */
export type RecallFactor = "semantic" | "keyword" | "recency" | "pinned";

/* ---------------------------------------------------------------- */
/* Bus payloads (content-blind by construction)                      */
/* ---------------------------------------------------------------- */

/** Payload of `memory.written` — ids and enums only, never content. */
export interface MemoryWrittenPayload {
  id: string;
  type: MemoryType;
  sourceKind: MemorySourceKind;
  compartment: string | null;
  confidence: number;
}

/** Payload of `memory.deleted` — ids and flags only, never content. */
export interface MemoryDeletedPayload {
  id: string;
  deep: boolean;
  expired: boolean;
}

/** Payload of `memory.proposed`: the content-blind conflict question. */
export interface MemoryProposedPayload {
  question: string;
}

/** Constructor dependencies; the factory in ./index.ts fills the defaults. */
export interface MemoryServiceDeps {
  /** Injectable time — fixedClock in tests, systemClock in production. */
  clock: Clock;
  /** Embedding provider for conflict detection and recall scoring. */
  embedding: EmbeddingDriver;
  /** The space's keyring: seals content + embeddings at rest. */
  keyring: SpaceKeyring;
  /** Optional in-space event bus for memory.written / memory.deleted. */
  bus?: SpaceEventBus;
  /** Ask-before-save for sensitive memories; defaults to `space === "home"`. */
  sensitiveAskFirst?: boolean;
  /** Row stamp for the single human; default "usr_local" (single-user runtime). */
  userId?: string;
}

/* ---------------------------------------------------------------- */
/* Module-private helpers                                            */
/* ---------------------------------------------------------------- */

/** Clamp an optional limit to a non-negative integer with a default. */
function positiveLimit(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.max(0, Math.floor(value));
}

/** Whitespace-collapsed ~110-char prefix used as the memory-screen summary. */
function summarize(content: string): string {
  const collapsed = content.replace(/\s+/g, " ").trim();
  if (collapsed.length <= SUMMARY_MAX_CHARS) return collapsed;
  return `${collapsed.slice(0, SUMMARY_MAX_CHARS - 1)}…`;
}

/** Exponential decay on createdAt: 1.0 now, 0.5 after 21 days, ~0 after a year. */
function recencyScore(createdAt: string, nowMs: number): number {
  const createdMs = parseIsoMs(createdAt);
  if (createdMs === null) return 0;
  const ageDays = Math.max(0, (nowMs - createdMs) / 86_400_000);
  return Math.pow(2, -ageDays / RECALL_RECENCY_HALF_LIFE_DAYS);
}

/** Name of the highest-weighted score component (ties: earlier factor wins). */
function dominantFactor(
  semantic: number,
  keyword: number,
  recency: number,
  pinned: number
): RecallFactor {
  const parts: Array<[RecallFactor, number]> = [
    ["semantic", semantic],
    ["keyword", keyword],
    ["recency", recency],
    ["pinned", pinned],
  ];
  let best: [RecallFactor, number] = parts[0];
  for (const part of parts) {
    if (part[1] > best[1]) best = part;
  }
  return best[0];
}

/** Sort comparator: score desc, then id asc so ordering is fully deterministic. */
function byScoreDesc(a: RecalledMemory, b: RecalledMemory): number {
  if (b.score !== a.score) return b.score - a.score;
  return a.record.id < b.record.id ? -1 : a.record.id > b.record.id ? 1 : 0;
}

/** A row is past its TTL (missing/unparsable expiry never counts as expired). */
function isExpired(record: MemoryRecord, nowMs: number): boolean {
  if (record.expiresAt === null) return false;
  const expiryMs = parseIsoMs(record.expiresAt);
  if (expiryMs === null) return false;
  return expiryMs <= nowMs;
}

/** Defensive shape check for rows read back from the sealed whole-store export. */
function asMemoryRecord(row: unknown): MemoryRecord | null {
  if (typeof row !== "object" || row === null) return null;
  const r = row as Record<string, unknown>;
  const mustBeString = [
    "id",
    "userId",
    "space",
    "type",
    "contentEnc",
    "summary",
    "embeddingEnc",
    "sourceKind",
    "sensitivity",
    "createdAt",
    "updatedAt",
  ];
  for (const field of mustBeString) {
    if (typeof r[field] !== "string") return null;
  }
  if (typeof r.pinned !== "boolean" || typeof r.confidence !== "number") return null;
  return row as MemoryRecord;
}

/* ---------------------------------------------------------------- */
/* MemoryServiceImpl                                                 */
/* ---------------------------------------------------------------- */

/**
 * The MemoryService for ONE space. The wall is structural: the store, the
 * keyring and the service are all space-scoped, so this class physically
 * cannot read or write the other space's memories.
 */
export class MemoryServiceImpl implements MemoryService {
  readonly space: Space;

  private readonly store: SpaceStore;
  private readonly memories: SpaceTable<MemoryRecord>;
  private readonly clock: Clock;
  private readonly embedding: EmbeddingDriver;
  private readonly keyring: SpaceKeyring;
  private readonly bus: SpaceEventBus | undefined;
  private readonly sensitiveAskFirst: boolean;
  private readonly userId: string;

  /**
   * Prospective records blocked by the conflict rule, keyed by the LIVE
   * record they collided with: `resolveConflict(id, keep)` consumes them.
   * In-memory only — the new content is never persisted before resolution.
   */
  private readonly pendingConflicts = new Map<string, MemoryRecord>();

  /** @param store The space's encrypted store; the `memories` table is used. */
  constructor(space: Space, store: SpaceStore, deps: MemoryServiceDeps) {
    this.space = space;
    this.store = store;
    this.memories = store.table<MemoryRecord>("memories");
    this.clock = deps.clock;
    this.embedding = deps.embedding;
    this.keyring = deps.keyring;
    this.bus = deps.bus;
    this.sensitiveAskFirst = deps.sensitiveAskFirst ?? space === "home";
    this.userId = deps.userId ?? "usr_local";
  }

  /**
   * Static redaction entry point (contract: `MemoryService.redactCheck`):
   * pure delegation to the shared function so callers never need the class.
   */
  static redactCheck(content: string): { ok: boolean; reason?: string } {
    return redactCheck(content);
  }

  /**
   * Instance delegation of the same rule (the interface member); keeps both
   * call shapes — `svc.redactCheck(x)` and `MemoryServiceImpl.redactCheck(x)`.
   */
  redactCheck(content: string): { ok: boolean; reason?: string } {
    return redactCheck(content);
  }

  /* -------------------------------------------------------------- */
  /* Write pipeline                                                  */
  /* -------------------------------------------------------------- */

  /**
   * Model proposal -> code decision. `offRecord` short-circuits before any
   * other rule (off-record is off-record, even for a card number);
   * `derivedTtlDays` sets a TTL (derived connector data expires, e.g. 30d).
   */
  async proposeWrite(
    proposal: MemoryWriteProposal,
    opts: { offRecord: boolean; derivedTtlDays?: number }
  ): Promise<MemoryWriteResult> {
    const checked = parseWith(zMemoryWriteProposal, proposal);
    return this.pipeline(checked, {
      offRecord: opts.offRecord,
      skipConsent: false,
      derivedTtlDays: opts.derivedTtlDays,
    });
  }

  /**
   * User-approved write of a previously-flagged sensitive proposal: skips
   * exactly the consent gate — redaction and conflict rules still apply
   * (consent never legitimizes a card number or a silent overwrite).
   */
  async consentWrite(proposal: MemoryWriteProposal): Promise<MemoryWriteResult> {
    const checked = parseWith(zMemoryWriteProposal, proposal);
    return this.pipeline(checked, { offRecord: false, skipConsent: true });
  }

  /** The shared decision pipeline behind proposeWrite / consentWrite. */
  private async pipeline(
    proposal: MemoryWriteProposal,
    flags: { offRecord: boolean; skipConsent: boolean; derivedTtlDays?: number }
  ): Promise<MemoryWriteResult> {
    // (1) Off the record: write NOTHING — not even a tombstone or an event.
    if (flags.offRecord) return { status: "off_record" };

    // (2) Redaction — hard rule, every space, no exceptions.
    const verdict = redactCheck(proposal.content);
    if (!verdict.ok) {
      return { status: "rejected", rejectionReason: verdict.reason };
    }

    // (3) Consent gate: sensitive Home data is ask-first unless consent was
    // already given. Desk has no extra gate: work data sensitivity is
    // handled by policy levels, not memory consent.
    if (
      !flags.skipConsent &&
      this.space === "home" &&
      this.sensitiveAskFirst &&
      proposal.sensitivity === "sensitive"
    ) {
      return { status: "needs_consent" };
    }

    const nowIso = this.clock.iso();
    const vector = await this.embedding.embed(proposal.content);

    // (4) Conflict: near-duplicate of a LIVE same-type/same-compartment
    // record — ask a question instead of writing a second copy.
    const compartment = this.normalizeCompartment(proposal.compartment);
    const conflictWith = await this.findConflict(proposal.type, compartment, vector);
    if (conflictWith !== null) {
      const prospective = this.buildRecord(proposal, vector, null, nowIso, compartment);
      this.pendingConflicts.set(conflictWith.id, prospective);
      // The UI renders the question from the event (or rebuilds it from the
      // result row); the prospective record itself stays out of storage.
      this.bus?.emit(
        "memory.proposed",
        { question: conflictQuestion(conflictWith, prospective) } satisfies MemoryProposedPayload,
        nowIso
      );
      return { status: "conflict", conflictWith };
    }

    // (5) Write: sealed content, sealed embedding, collapsed summary,
    // inferred-confidence cap, optional TTL, pinned=false, one blind event.
    const expiresAt = flags.derivedTtlDays ? isoPlusDays(nowIso, flags.derivedTtlDays) : null;
    const record = this.buildRecord(proposal, vector, expiresAt, nowIso, compartment);
    await this.memories.put(record);
    this.emitWritten(record);
    return { status: "written", record };
  }

  /**
   * Resolve a conflict the user was asked about. `keep: "old"` returns the
   * live record untouched (the new version is discarded). `keep: "new"`
   * overwrites the old row's content, embedding, summary and updatedAt with
   * the pending new version — id, createdAt, source labels and pin state of
   * the old row are preserved, so history and provenance stay honest.
   */
  async resolveConflict(id: string, keep: "old" | "new"): Promise<MemoryRecord> {
    const row = await this.memories.get(id);
    if (row === null) {
      throw new OsError("not_found", `memory '${id}' not found in '${this.space}'`);
    }
    if (keep === "old") {
      this.pendingConflicts.delete(id);
      return row;
    }
    const pending = this.pendingConflicts.get(id);
    if (pending === undefined) {
      throw new OsError(
        "conflict",
        `memory '${id}' has no pending new version to resolve (resolveConflict is called after a 'conflict' write result)`
      );
    }
    const nowIso = this.clock.iso();
    const updated: MemoryRecord = {
      ...row,
      contentEnc: pending.contentEnc,
      embeddingEnc: pending.embeddingEnc,
      summary: pending.summary,
      updatedAt: nowIso,
    };
    await this.memories.put(updated);
    this.pendingConflicts.delete(id);
    this.emitWritten(updated);
    return updated;
  }

  /* -------------------------------------------------------------- */
  /* Recall                                                          */
  /* -------------------------------------------------------------- */

  /**
   * Hybrid recall, compartment filter FIRST: a Desk query scoped to one
   * compartment sees that compartment's rows plus unscoped rows, never
   * another compartment's. Deleted rows are invisible (engine tombstones);
   * expired rows are dropped and permanently removed on sight. Scores:
   * 0.55·cosine + 0.20·Jaccard + 0.15·recency(21d half-life) + 0.10·pinned,
   * sorted desc, default limit 8; `reason` names the dominant factor.
   */
  async recall(query: RecallQuery): Promise<RecalledMemory[]> {
    const limit = positiveLimit(query.limit, RECALL_DEFAULT_LIMIT);
    const nowIso = this.clock.iso();
    const nowMs = this.clock.epochMs();
    const queryVector = await this.embedding.embed(query.text);
    const queryTokens = tokenize(query.text);

    const rows = await this.memories.find({ where: { space: this.space } });

    // Compartment filter FIRST — the one hard cross-client boundary.
    const visible = rows.filter((row) =>
      this.compartmentVisible(row.compartment, query.compartment ?? null)
    );

    // Expired rows are dead data walking: drop them and remove permanently.
    const alive: MemoryRecord[] = [];
    const expiredIds: string[] = [];
    for (const row of visible) {
      if (isExpired(row, nowMs)) expiredIds.push(row.id);
      else alive.push(row);
    }
    for (const id of expiredIds) {
      await this.memories.delete(id);
      this.emitDeleted(id, { deep: false, expired: true }, nowIso);
    }

    const candidates = query.pinnedOnly ? alive.filter((row) => row.pinned) : alive;

    const scored: RecalledMemory[] = [];
    for (const row of candidates) {
      const content = this.openContent(row.contentEnc);
      const recordVector = this.openEmbedding(row.embeddingEnc);
      const semantic = RECALL_WEIGHTS.semantic * cosine(queryVector, recordVector);
      const keyword = RECALL_WEIGHTS.keyword * jaccard(queryTokens, tokenize(content));
      const recency = RECALL_WEIGHTS.recency * recencyScore(row.createdAt, nowMs);
      const pinned = RECALL_WEIGHTS.pinned * (row.pinned ? 1 : 0);
      scored.push({
        record: row,
        score: semantic + keyword + recency + pinned,
        reason: dominantFactor(semantic, keyword, recency, pinned),
      });
    }
    scored.sort(byScoreDesc);
    return scored.slice(0, limit);
  }

  /* -------------------------------------------------------------- */
  /* Memory screen operations                                        */
  /* -------------------------------------------------------------- */

  /**
   * Memory screen listing: live rows by default (newest first); with
   * `includeDeleted` the soft-deleted tombstones come back too (the engine
   * hides them from every table read, so they are read through the one
   * sanctioned path that still sees them: the sealed whole-store envelope).
   */
  async list(opts: { includeDeleted?: boolean; type?: MemoryType }): Promise<MemoryRecord[]> {
    if (opts.includeDeleted !== true) {
      const where: Record<string, unknown> = { space: this.space };
      if (opts.type !== undefined) where.type = opts.type;
      return this.memories.find({
        where,
        orderBy: { field: "createdAt", order: "desc" },
      });
    }
    const rows = await this.allRowsIncludingDeleted();
    const filtered = rows.filter(
      (row) => row.space === this.space && (opts.type === undefined || row.type === opts.type)
    );
    return filtered.sort((a, b) => {
      if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? 1 : -1;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
  }

  /**
   * Edit stored content: reruns the full redaction rule (an edited-in card
   * number is exactly as forbidden as a written-in one), re-embeds, and
   * recomputes the summary. Identity/provenance fields stay untouched.
   */
  async edit(id: string, newContent: string): Promise<MemoryRecord> {
    const content = parseWith(zEditContent, newContent);
    const verdict = redactCheck(content);
    if (!verdict.ok) {
      throw new OsError("bad_request", "memory edit rejected by the write rules", {
        detail: { reason: verdict.reason ?? "unknown" },
      });
    }
    const vector = await this.embedding.embed(content);
    const nowIso = this.clock.iso();
    const updated = await this.memories.update(id, (row) => ({
      ...row,
      contentEnc: this.keyring.seal(content),
      embeddingEnc: this.keyring.seal(JSON.stringify(vector)),
      summary: summarize(content),
      updatedAt: nowIso,
    }));
    if (updated === null) {
      throw new OsError("not_found", `memory '${id}' not found in '${this.space}'`);
    }
    this.emitWritten(updated);
    return updated;
  }

  /** Pin or unpin one memory (pins outrank recency in recall scoring). */
  async pin(id: string, pinned: boolean): Promise<MemoryRecord> {
    const nowIso = this.clock.iso();
    const updated = await this.memories.update(id, (row) => ({
      ...row,
      pinned,
      updatedAt: nowIso,
    }));
    if (updated === null) {
      throw new OsError("not_found", `memory '${id}' not found in '${this.space}'`);
    }
    return updated;
  }

  /**
   * Forget one memory. Always a soft delete (tombstone — reversible in the
   * data-rights sense that the row shape survives for audit/export). Deep
   * additionally scrubs the derived artifacts: the summary becomes
   * "[forgotten]" and the embedding vector is re-sealed as empty, so the
   * memory can never be recalled or similarity-matched again.
   */
  async forget(id: string, opts: MemoryForgetOptions): Promise<void> {
    const nowIso = this.clock.iso();
    if (opts.deep) {
      // Scrub BEFORE tombstoning: once deletedAt is set, update() can't see it.
      const scrubbed = await this.memories.update(id, (row) => ({
        ...row,
        summary: FORGOTTEN_SUMMARY,
        embeddingEnc: this.keyring.seal(JSON.stringify([])),
        updatedAt: nowIso,
      }));
      if (scrubbed === null) {
        throw new OsError("not_found", `memory '${id}' not found in '${this.space}'`);
      }
    }
    const removed = await this.memories.delete(id, { soft: true, deletedAt: nowIso });
    if (!removed) {
      throw new OsError("not_found", `memory '${id}' not found in '${this.space}'`);
    }
    this.pendingConflicts.delete(id);
    this.emitDeleted(id, { deep: opts.deep, expired: false }, nowIso);
  }

  /**
   * Hard-remove every expired row (data past its TTL can never be recalled
   * again). Cheap enough to run on a schedule tick; recall also prunes what
   * it sees, so this is the belt to that brace.
   */
  async sweepExpiry(): Promise<{ removed: number }> {
    const nowMs = this.clock.epochMs();
    const rows = await this.memories.find({ where: { space: this.space } });
    let removed = 0;
    for (const row of rows) {
      if (!isExpired(row, nowMs)) continue;
      const hard = await this.memories.delete(row.id);
      if (hard) {
        removed += 1;
        this.emitDeleted(row.id, { deep: false, expired: true }, this.clock.iso());
      }
    }
    return { removed };
  }

  /**
   * Data-rights export: every LIVE record exactly as stored — sealed
   * content and embedding envelopes intact, no decryption, no re-sealing.
   */
  async exportAll(): Promise<MemoryRecord[]> {
    return this.memories.find({
      where: { space: this.space },
      orderBy: { field: "createdAt", order: "desc" },
    });
  }

  /* -------------------------------------------------------------- */
  /* Privates                                                        */
  /* -------------------------------------------------------------- */

  /** Home memories are never compartmented (schema comment is law here). */
  private normalizeCompartment(proposed: string | null | undefined): string | null {
    if (this.space !== "desk") return null;
    return proposed ?? null;
  }

  /**
   * Compartment visibility for recall: an unscoped query sees the whole
   * space; a scoped query sees its own compartment's rows plus unscoped
   * rows — never another compartment's (cross-client bleed is a bug).
   */
  private compartmentVisible(
    recordCompartment: string | null,
    queryCompartment: string | null
  ): boolean {
    if (queryCompartment === null) return true;
    return recordCompartment === null || recordCompartment === queryCompartment;
  }

  /**
   * Find the live record this write would duplicate: same space+type+
   * compartment, embedding cosine strictly above CONFLICT_SIMILARITY.
   * Expired-but-unswept rows are skipped — dead data is not a conflict.
   */
  private async findConflict(
    type: MemoryType,
    compartment: string | null,
    vector: readonly number[]
  ): Promise<MemoryRecord | null> {
    const nowMs = this.clock.epochMs();
    const rows = await this.memories.find({ where: { space: this.space, type } });
    for (const row of rows) {
      if (row.compartment !== compartment) continue;
      if (isExpired(row, nowMs)) continue;
      const stored = this.openEmbedding(row.embeddingEnc);
      if (cosine(vector, stored) > CONFLICT_SIMILARITY) return row;
    }
    return null;
  }

  /** Stamp a proposal into a full MemoryRecord (nothing persisted here). */
  private buildRecord(
    proposal: MemoryWriteProposal,
    vector: readonly number[],
    expiresAt: string | null,
    nowIso: string,
    compartment: string | null
  ): MemoryRecord {
    return {
      id: newId.memoryId(),
      userId: this.userId,
      space: this.space,
      type: proposal.type,
      contentEnc: this.keyring.seal(proposal.content),
      summary: summarize(proposal.content),
      embeddingEnc: this.keyring.seal(JSON.stringify(vector)),
      sourceKind: proposal.sourceKind,
      sourceRef: proposal.sourceRef,
      sensitivity: proposal.sensitivity,
      confidence:
        proposal.sourceKind === "agent_inferred" ? AGENT_INFERRED_CONFIDENCE : proposal.confidence,
      expiresAt,
      compartment,
      pinned: false,
      createdAt: nowIso,
      updatedAt: nowIso,
      deletedAt: null,
    };
  }

  /** Open a sealed embedding; corrupt/junk envelopes degrade to []. */
  private openEmbedding(envelope: string): number[] {
    try {
      const parsed: unknown = JSON.parse(this.keyring.open(envelope));
      if (!Array.isArray(parsed)) return [];
      const out: number[] = [];
      for (const value of parsed) {
        if (typeof value !== "number" || !Number.isFinite(value)) return [];
        out.push(value);
      }
      return out;
    } catch {
      return [];
    }
  }

  /** Open sealed content; an unreadable envelope reads as empty text. */
  private openContent(envelope: string): string {
    try {
      return this.keyring.open(envelope);
    } catch {
      return "";
    }
  }

  /**
   * Every row of the memories table including tombstones, via the sealed
   * whole-store export envelope (the only read path that sees soft-deleted
   * rows). Rows are shape-checked defensively — a hand-forged vault yields
   * junk rows skipped, never a crash.
   */
  private async allRowsIncludingDeleted(): Promise<MemoryRecord[]> {
    const parsed: unknown = openJson(this.keyring, await this.store.exportEnvelope());
    if (typeof parsed !== "object" || parsed === null) return [];
    const tables = (parsed as { tables?: unknown }).tables;
    if (typeof tables !== "object" || tables === null) return [];
    const rows = (tables as Record<string, unknown>)["memories"];
    if (!Array.isArray(rows)) return [];
    const out: MemoryRecord[] = [];
    for (const row of rows) {
      const record = asMemoryRecord(row);
      if (record !== null) out.push(record);
    }
    return out;
  }

  /** Emit the content-blind `memory.written` event (no-op without a bus). */
  private emitWritten(record: MemoryRecord): void {
    const payload: MemoryWrittenPayload = {
      id: record.id,
      type: record.type,
      sourceKind: record.sourceKind,
      compartment: record.compartment,
      confidence: record.confidence,
    };
    this.bus?.emit("memory.written", payload, this.clock.iso());
  }

  /** Emit the content-blind `memory.deleted` event (no-op without a bus). */
  private emitDeleted(
    id: string,
    flags: { deep: boolean; expired: boolean },
    atIso: string
  ): void {
    const payload: MemoryDeletedPayload = { id, ...flags };
    this.bus?.emit("memory.deleted", payload, atIso);
  }
}
