/**
 * Memory module contracts — the layered memory system (Spec §3.3 / F3).
 *
 * Run memory IS the event log. Workspace and org memory live in the
 * `MemoryStore` and are RETRIEVED (top-k per turn, ~500 tokens), never
 * loaded wholesale — retrieval over an external store rather than an
 * ever-growing prompt.
 *
 * This file centralizes the cross-file contracts (recorder, retriever,
 * index, lesson extractor) plus the atomicity rules that keep records
 * useful: ONE FACT PER RECORD. Kinds, scopes, caps and the digest-line
 * format are all defined here so the four implementation files cannot
 * drift apart.
 */

import type { EventPayloadMap } from "../events/schema";
import type { IGateway } from "../shared/gateway";
import type { MemoryRecordData, MemoryStore } from "../storage/ports";

// ---------------------------------------------------------------------------
// Clock
// ---------------------------------------------------------------------------

/**
 * Injectable time source returning ISO-8601 UTC strings (CONVENTIONS §5 —
 * the engine never calls `Date.now()` directly; `createdAt` fields come
 * from this clock so replay and tests stay deterministic).
 */
export type Clock = () => string;

// ---------------------------------------------------------------------------
// Kinds and scopes
// ---------------------------------------------------------------------------

/** Record kinds (mirrors `MemoryRecordData["kind"]`). */
export type MemoryKind = MemoryRecordData["kind"];

/** All valid record kinds — closed set for validation and exhaustive switches. */
export const MEMORY_KINDS: readonly MemoryKind[] = ["preference", "fact", "procedure", "lesson"];

/** Retrieval scopes (mirrors `MemoryRecordData["scope"]`). */
export type MemoryScope = MemoryRecordData["scope"];

/** All valid scopes — closed set. */
export const MEMORY_SCOPES: readonly MemoryScope[] = ["run", "workspace", "org"];

// ---------------------------------------------------------------------------
// Event callbacks (payload shapes match src/events/schema.ts exactly)
// ---------------------------------------------------------------------------

/**
 * Sink callbacks for the two memory.* events.
 *
 * Payloads are the EXACT catalog shapes (`MemoryRecordedPayload`,
 * `MemoryRetrievedPayload`). The runtime binds them to
 * `EventLedger.append("memory.recorded", payload)` etc.
 */
export interface MemoryEvents {
  /** Emitted after a record is persisted. */
  recorded?: (payload: EventPayloadMap["memory.recorded"]) => void;
  /** Emitted after a fresh (non-cached) retrieval. */
  retrieved?: (payload: EventPayloadMap["memory.retrieved"]) => void;
}

// ---------------------------------------------------------------------------
// Dependency bundle
// ---------------------------------------------------------------------------

/**
 * Everything the memory system needs from its environment.
 *
 * `gateway` is accepted for API stability but is NOT used by the current
 * implementation: retrieval is fully local (deterministic hashed
 * embeddings from shared/embeddings — no model calls, no cost, replay-safe).
 * If future kinds of memory (e.g. model-curated org memory) need a model,
 * they will go through this same port.
 */
export interface MemoryDeps {
  /** The memory persistence port (SQLite in production, in-memory in tests). */
  store: MemoryStore;
  /** Gateway port — currently unused; reserved (see note on the interface). */
  gateway?: IGateway;
  /** Injectable clock for `createdAt` fields. */
  clock: Clock;
  /** Optional event sink callbacks. */
  events?: MemoryEvents;
}

// ---------------------------------------------------------------------------
// Records and digest lines
// ---------------------------------------------------------------------------

/** Input for one record operation (one fact per record!). */
export interface MemoryRecordInput {
  /** Record kind. */
  kind: MemoryKind;
  /**
   * The fact itself. MUST be atomic: at most
   * {@link MEMORY_MAX_CONTENT_CHARS} characters and at most
   * {@link MEMORY_MAX_SENTENCES} sentences — the recorder rejects anything
   * larger with `memory.not_atomic` and the CALLER splits it.
   */
  content: string;
  /** Where the record is retrievable from. */
  scope: MemoryScope;
  /** Run that produced the record (provenance, Spec §3.4 audit). */
  runId: string;
  /** Optional ledger event that produced it (provenance). */
  eventId?: string;
}

/**
 * Maximum characters of a record's content (atomicity cap).
 *
 * 240 chars ≈ 60 tokens — small enough to keep top-k blocks cheap, large
 * enough for one meaningful sentence.
 */
export const MEMORY_MAX_CONTENT_CHARS = 240;

/**
 * Maximum sentences per record (atomicity cap). One fact, optionally with
 * a short qualifier clause — never a paragraph.
 */
export const MEMORY_MAX_SENTENCES = 2;

/**
 * Maximum characters of a rendered memory digest line (the one-liners that
 * make up the memory block in the prompt).
 */
export const MEMORY_DIGEST_CHARS = 120;

/** Default top-k for retrieval (Spec §3.3: "typically k=5, ~500 tokens"). */
export const DEFAULT_TOP_K = 5;

/** Hard upper bound for k (retrieval hygiene — more than 20 is a dump, not retrieval). */
export const MAX_TOP_K = 20;

/** Maximum characters of a retrieval query. */
export const MAX_QUERY_CHARS = 2000;

/** Maximum preference records extracted from one goal (heuristic cap). */
export const MAX_PREFERENCES_PER_GOAL = 8;

/**
 * One line of the prompt-facing memory block.
 *
 * Content is capped at {@link MEMORY_DIGEST_CHARS} chars at construction —
 * the memory block is budgeted (top-k × ~30 tokens), and every line obeys
 * the cap by construction.
 */
export interface MemoryDigestLine {
  /** Record kind — lets the model weight org standards above run facts. */
  kind: MemoryKind;
  /** One-line content digest (≤ 120 chars). */
  content: string;
}

// ---------------------------------------------------------------------------
// Lessons (verifier meta-loop contracts)
// ---------------------------------------------------------------------------

/**
 * A failure signal handed to the lesson extractor — one failed check or
 * tool outcome from a run. The verifier meta loop (U4) collects these from
 * `step.checks_evaluated` / `step.outcome` events and passes them here;
 * extraction is DETERMINISTIC (pattern catalog, no model call).
 */
export interface FailureSignal {
  /** The check kind that failed (e.g. `command_exit_zero`, `http_status`). */
  checkKind: string;
  /** The failure detail text (error message, stderr tail, diff excerpt). */
  errorText: string;
  /** Tool that produced the failure, when known (`fs.read`, `shell.run`). */
  tool?: string;
  /** Step the failure belongs to (`s3`). */
  stepId?: string;
  /** Run the failure belongs to (provenance). */
  runId?: string;
}

/**
 * A draft lesson ready to be recorded (kind `lesson`).
 *
 * `content` is templated from the failure-signature catalog
 * ("When <checkKind> fails with <pattern>, prefer <heuristic>.") and always
 * satisfies the atomicity caps — the recorder accepts it verbatim.
 */
export interface LessonDraft {
  /** Ready-to-record lesson content (atomic, templated). */
  content: string;
  /** Signature id that matched (e.g. `command_not_found`). */
  pattern: string;
  /** The check kind as reported by the signal. */
  checkKind: string;
  /** The heuristic phrase embedded in the lesson. */
  heuristic: string;
  /** Match confidence: exact check-kind match > error-only > fallback. */
  confidence: "high" | "medium" | "low";
}

/**
 * A cluster of repeated failures across (or within) runs — the shape the
 * verifier meta loop's `verifier.meta.found` event carries: pattern,
 * occurrence count, and a proposal for what to change.
 */
export interface FailureCluster {
  /** Stable cluster id (`cluster_<pattern>`). */
  clusterId: string;
  /** The failure-signature id all members matched. */
  pattern: string;
  /** How many signals landed in this cluster. */
  occurrences: number;
  /** The proposed remediation (the strongest lesson draft of the cluster). */
  proposal: string;
  /** What kind of artifact the proposal suggests adding. */
  proposalKind: "check" | "skill" | "policy" | "eval";
  /** The check kinds seen in the cluster (unique, sorted). */
  checkKinds: string[];
  /** The run ids the cluster spans (unique, sorted; may be empty). */
  runIds: string[];
}
