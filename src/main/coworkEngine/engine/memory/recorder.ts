/**
 * Memory recorder — one fact per record, embedded and persisted (Spec §3.3).
 *
 * The recorder enforces ATOMICITY: a record is a single fact (≤ 240 chars,
 * ≤ 2 sentences). Multi-fact content is rejected with `memory.not_atomic`
 * and the CALLER splits it — atomic records are what make top-k retrieval
 * precise and the memory block cheap.
 *
 * IDs are content-addressed (`mem_` + fingerprint of kind+scope+content):
 * re-recording an identical fact upserts the same row instead of
 * duplicating it (memory dedup), and provenance reflects the most recent
 * recording. Embeddings come from the local deterministic embedder
 * (shared/embeddings) — free, replay-safe, identical on every machine.
 *
 * Preference extraction from goals is PURE REGEX over imperative patterns
 * ("always X", "never Y", "use X", "prefer X over Y") — no model call,
 * fully documented, deterministic. It is a first-pass net; the verifier
 * meta loop can later refine with graded extraction.
 */

import { ValidationError } from "../shared/errors";
import { contentFingerprint } from "../shared/json";
import { oneLineDigest } from "../shared/text";
import { embed } from "../shared/embeddings";
import type { MemoryRecordData } from "../storage/ports";
import {
  type Clock,
  type MemoryDeps,
  type MemoryDigestLine,
  type MemoryEvents,
  type MemoryKind,
  type MemoryRecordInput,
  type MemoryScope,
  MAX_PREFERENCES_PER_GOAL,
  MEMORY_DIGEST_CHARS,
  MEMORY_KINDS,
  MEMORY_MAX_CONTENT_CHARS,
  MEMORY_MAX_SENTENCES,
  MEMORY_SCOPES,
} from "./types";

// ---------------------------------------------------------------------------
// Atomicity validation
// ---------------------------------------------------------------------------

/**
 * Count the "sentence-like units" in a content string: the maximum of
 * terminal-punctuation segments (`.`, `!`, `?` followed by whitespace/end)
 * and non-empty lines.
 *
 * Why both: "Use TypeScript. It types everything." is 2 sentences, and a
 * newline-separated checklist fragment is multiple facts even without
 * punctuation. Taking the max makes both shapes count honestly.
 *
 * @param content - the record content.
 * @returns the unit count (≥ 0).
 */
export function countSentences(content: string): number {
  if (content.trim().length === 0) return 0;
  const byPunctuation = content
    .split(/(?<=[.!?])\s+/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  const byLines = content
    .split("\n")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  return Math.max(byPunctuation.length, byLines.length);
}

/**
 * Validate record content for atomicity.
 *
 * @param content - the proposed content.
 * @param context - optional context for the error details.
 * @throws {ValidationError} (code `memory.not_atomic`) when the content is
 *   empty, longer than {@link MEMORY_MAX_CONTENT_CHARS}, or contains more
 *   than {@link MEMORY_MAX_SENTENCES} sentence-like units.
 */
export function validateMemoryContent(content: string, context: Record<string, unknown> = {}): void {
  if (typeof content !== "string" || content.trim().length === 0) {
    throw new ValidationError("memory.not_atomic", "Memory content must be a non-empty string", {
      ...context,
      contentLength: typeof content === "string" ? content.length : -1,
    });
  }
  if (content.length > MEMORY_MAX_CONTENT_CHARS) {
    throw new ValidationError(
      "memory.not_atomic",
      `Memory content is ${content.length} chars; the atomic maximum is ${MEMORY_MAX_CONTENT_CHARS} — split it into multiple records`,
      { ...context, contentLength: content.length, maxChars: MEMORY_MAX_CONTENT_CHARS },
    );
  }
  const sentences = countSentences(content);
  if (sentences > MEMORY_MAX_SENTENCES) {
    throw new ValidationError(
      "memory.not_atomic",
      `Memory content has ${sentences} sentence-like units; the atomic maximum is ${MEMORY_MAX_SENTENCES} — split it into multiple records`,
      { ...context, sentences, maxSentences: MEMORY_MAX_SENTENCES },
    );
  }
}

// ---------------------------------------------------------------------------
// Identity
// ---------------------------------------------------------------------------

/**
 * Deterministic, content-addressed record id.
 *
 * `mem_` + 13-hex fingerprint over `{content, kind, scope}` (stable key
 * order via stableStringify). Identical facts collapse to one row across
 * runs — re-recording is an idempotent upsert, and the memory store never
 * accumulates preference spam from repeated goals. Provenance (source) of
 * the surviving row reflects the most recent recording.
 *
 * @param input - kind, scope, content (runId/eventId deliberately NOT part
 *   of the id — they are provenance, not identity).
 */
export function memoryRecordId(input: {
  kind: MemoryKind;
  scope: MemoryScope;
  content: string;
}): string {
  const fingerprint = contentFingerprint({
    content: input.content.trim(),
    kind: input.kind,
    scope: input.scope,
  });
  return `mem_${fingerprint}`;
}

// ---------------------------------------------------------------------------
// Preference extraction (deterministic, no model)
// ---------------------------------------------------------------------------

/**
 * Curated technology vocabulary for the `use X` pattern.
 *
 * The `use`/`must use` pattern is the noisiest one ("use the force",
 * "use it carefully" are not preferences). A capture passes when it starts
 * with a capitalized word (proper noun: "TypeScript", "GitHub Actions")
 * or when every word is in this vocabulary or carries a tech tell
 * (digit, `#`, `+`, `.`, `_`, `-`).
 */
export const TECH_VOCABULARY: readonly string[] = [
  "typescript", "javascript", "tsx", "jsx", "node", "bun", "deno",
  "python", "rust", "go", "golang", "java", "kotlin", "swift", "ruby",
  "php", "csharp", "cpp", "c++", "c", "shell", "bash", "zsh", "powershell",
  "react", "vue", "svelte", "angular", "next", "nextjs", "nuxt", "astro",
  "solid", "preact", "htmx",
  "tailwind", "bootstrap", "css", "scss", "sass",
  "zod", "yup", "prisma", "drizzle", "typeorm", "knex", "sequelize",
  "sqlite", "postgres", "postgresql", "mysql", "mariadb", "mongodb", "redis",
  "elastic", "opensearch", "clickhouse", "duckdb",
  "jest", "vitest", "mocha", "pytest", "junit", "playwright", "cypress",
  "eslint", "biome", "prettier", "oxlint", "stylelint",
  "pnpm", "npm", "yarn", "bun", "pip", "poetry", "cargo", "maven", "gradle",
  "docker", "podman", "kubernetes", "k8s", "helm", "terraform", "ansible",
  "git", "github", "gitlab", "bitbucket", "gitea",
  "make", "cmake", "bazel", "nx", "turbo", "turborepo", "vite", "webpack",
  "esbuild", "rollup", "swc",
  "linux", "macos", "windows", "ubuntu", "debian", "alpine", "nix",
  "rest", "graphql", "grpc", "trpc", "websockets", "mqtt",
  "openai", "anthropic", "claude", "gpt", "ollama", "llama", "mistral",
];

/** Set form of {@link TECH_VOCABULARY} for O(1) lookups. */
const TECH_SET = new Set(TECH_VOCABULARY);

/** Lowercase words that disqualify a `use X` capture ("use the force"). */
export const USE_STOP_PREFIXES: readonly string[] = [
  "the", "a", "an", "this", "that", "it", "them", "these", "those",
  "your", "my", "our", "all", "only", "any", "some", "one", "two",
  "caution", "care", "force",
];

/** Set form of {@link USE_STOP_PREFIXES}. */
const USE_STOP_SET = new Set(USE_STOP_PREFIXES);

/**
 * Connective words that terminate a `use X` capture: everything from the
 * first connective onward is purpose/scope ("Use vitest FOR TESTS"), not
 * the technology itself. Trimming keeps the preference atomic.
 */
export const CONNECTIVE_WORDS: readonly string[] = [
  "for", "with", "in", "on", "at", "to", "when", "while", "instead",
  "rather", "and", "or", "but", "if", "so", "because", "than", "of",
  "into", "per", "as", "from", "by", "across", "within",
];

/** Set form of {@link CONNECTIVE_WORDS}. */
const CONNECTIVE_SET = new Set(CONNECTIVE_WORDS.map((word) => word.toLowerCase()));

/**
 * Trim a `use X` capture at its first connective word.
 *
 * `"vitest for tests"` → `"vitest"`; `"pnpm instead of npm"` → `"pnpm"`.
 * A capture that is ONLY a connective trims to the empty string (and is
 * then rejected by {@link looksLikeTechnology}).
 *
 * @param phrase - the raw capture after "use"/"must use".
 */
export function trimAtConnective(phrase: string): string {
  const kept: string[] = [];
  for (const word of phrase.split(/\s+/).filter(Boolean)) {
    if (CONNECTIVE_SET.has(word.toLowerCase())) break;
    kept.push(word);
  }
  return kept.join(" ");
}

/**
 * Heuristic: does a `use X` capture look like a technology reference?
 *
 * Accepted when the first word is capitalized (proper noun) OR every word
 * is in the tech vocabulary or carries a "tech tell" character
 * (digit/`#`/`+`/`.`/`_`/`-`). At most 4 words.
 *
 * @param phrase - the captured phrase after "use".
 */
export function looksLikeTechnology(phrase: string): boolean {
  const words = phrase.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0 || words.length > 4) return false;
  const first = words[0] ?? "";
  if (first.length === 0 || USE_STOP_SET.has(first.toLowerCase())) return false;
  const firstIsProperNoun = /^[A-Z]/.test(first);
  if (firstIsProperNoun) return true;
  return words.every((word) => {
    const lowered = word.toLowerCase().replace(/[(),;:"']+$/, "");
    return TECH_SET.has(lowered) || /[0-9#+._-]/.test(word);
  });
}

/**
 * Normalize an extracted preference into a single imperative sentence:
 * collapse whitespace, capitalize the first letter, ensure terminal `.`.
 *
 * @param text - the extracted phrase.
 */
export function normalizePreference(text: string): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  if (collapsed.length === 0) return collapsed;
  const capitalized = collapsed[0]!.toUpperCase() + collapsed.slice(1);
  return /[.!?]$/.test(capitalized) ? capitalized : `${capitalized}.`;
}

/** One imperative preference pattern. */
interface PreferencePattern {
  /** Stable pattern id (docs, tests, telemetry). */
  id: string;
  /** Global regex over the goal text. */
  regex: RegExp;
  /** Priority: lower runs first; matched spans are consumed (no overlaps). */
  priority: number;
  /** Build the preference sentence from a match; null discards it. */
  build: (match: RegExpExecArray) => string | null;
}

/**
 * The preference pattern catalog, priority-ordered.
 *
 * Priority matters: "always prefer X over Y" must yield ONE preference
 * (the prefer-over form), not three overlapping ones. Matched spans are
 * consumed before lower-priority patterns run.
 */
export const PREFERENCE_PATTERNS: readonly PreferencePattern[] = [
  {
    id: "prefer-over",
    priority: 1,
    regex: /\bprefer\s+([a-z][^.!?;]{2,60}?)\s+over\s+([a-z][^.!?;]{2,60}?)(?=[.;!?]|$)/gi,
    build: (m) => normalizePreference(`Prefer ${(m[1] ?? "").trim()} over ${(m[2] ?? "").trim()}`),
  },
  {
    id: "always",
    priority: 2,
    regex: /\balways\s+([a-z][^.!?;]{2,120}?)(?=[.;!?]|$)/gi,
    build: (m) => normalizePreference(`Always ${(m[1] ?? "").trim()}`),
  },
  {
    id: "never",
    priority: 3,
    regex: /\bnever\s+([a-z][^.!?;]{2,120}?)(?=[.;!?]|$)/gi,
    build: (m) => normalizePreference(`Never ${(m[1] ?? "").trim()}`),
  },
  {
    id: "do-not",
    priority: 4,
    regex: /\b(?:do\s+not|don't|dont)\s+([a-z][^.!?;]{2,120}?)(?=[.;!?]|$)/gi,
    build: (m) => normalizePreference(`Do not ${(m[1] ?? "").trim()}`),
  },
  {
    id: "avoid",
    priority: 5,
    regex: /\bavoid\s+([a-z][^.!?;]{2,120}?)(?=[.;!?]|$)/gi,
    build: (m) => normalizePreference(`Avoid ${(m[1] ?? "").trim()}`),
  },
  {
    id: "must-use",
    priority: 6,
    regex: /\bmust\s+use\s+([A-Za-z0-9][A-Za-z0-9+#._ -]{1,40}?)(?=[.;,!]|$)/gi,
    build: (m) => {
      const capture = trimAtConnective((m[1] ?? "").trim());
      return capture.length > 0 && looksLikeTechnology(capture)
        ? normalizePreference(`Use ${capture}`)
        : null;
    },
  },
  {
    id: "use",
    priority: 7,
    regex: /\buse\s+([A-Za-z0-9][A-Za-z0-9+#._ -]{1,40}?)(?=[.;,!]|$)/gi,
    build: (m) => {
      const capture = trimAtConnective((m[1] ?? "").trim());
      return capture.length > 0 && looksLikeTechnology(capture)
        ? normalizePreference(`Use ${capture}`)
        : null;
    },
  },
];

/**
 * Extract imperative preferences from a goal text — deterministic, local,
 * documented heuristics only (no model call).
 *
 * Runs the pattern catalog in priority order; matched spans are consumed so
 * overlapping patterns do not double-extract ("always prefer X over Y"
 * yields the prefer-over preference only). Results are deduplicated
 * case-insensitively, ordered by their position in the goal (reading
 * order — provenance reads naturally), and capped at
 * {@link MAX_PREFERENCES_PER_GOAL}.
 *
 * False-positive posture: the loose `use X` pattern requires proper nouns
 * or the tech vocabulary, so natural prose ("use the workspace") is not
 * captured. False NEGATIVES are acceptable (the model can record richer
 * preferences later); false positives pollute every future run.
 *
 * @param goal - the run goal text.
 * @returns normalized preference sentences (≤ 8, in match order).
 * @throws {ValidationError} on non-string/oversized goals.
 */
export function extractPreferences(goal: string): string[] {
  if (typeof goal !== "string" || goal.trim().length === 0) {
    throw new ValidationError("memory.invalid_input", "goal must be a non-empty string", {
      goalType: typeof goal,
    });
  }
  if (goal.length > 4000) {
    throw new ValidationError(
      "memory.invalid_input",
      "goal must be at most 4000 chars (RunConfig.goal bound)",
      { goalLength: goal.length },
    );
  }
  const consumed: Array<[number, number]> = [];
  const overlaps = (start: number, end: number): boolean =>
    consumed.some(([cs, ce]) => start < ce && end > cs);
  const seen = new Set<string>();
  const hits: Array<{ position: number; preference: string }> = [];
  const ordered = [...PREFERENCE_PATTERNS].sort((a, b) => a.priority - b.priority);
  for (const pattern of ordered) {
    pattern.regex.lastIndex = 0;
    for (let match = pattern.regex.exec(goal); match !== null; match = pattern.regex.exec(goal)) {
      const start = match.index;
      const end = start + match[0].length;
      if (overlaps(start, end)) continue;
      const preference = pattern.build(match);
      if (preference === null || preference.length === 0) continue;
      const key = preference.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      consumed.push([start, end]);
      hits.push({ position: start, preference });
    }
  }
  return hits
    .sort((a, b) => a.position - b.position)
    .map((hit) => hit.preference)
    .slice(0, MAX_PREFERENCES_PER_GOAL);
}

// ---------------------------------------------------------------------------
// Atomic splitting (the sanctioned companion to the atomicity rejection)
// ---------------------------------------------------------------------------

/**
 * Split non-atomic content into atomic, recordable facts.
 *
 * The recorder REJECTS multi-fact content (`memory.not_atomic`) and the
 * CALLER splits — this is the splitter. Strategy (deterministic):
 *
 * 1. Split into sentence-like units ({@link countSentences} semantics:
 *   terminal punctuation, then newlines).
 * 2. Greedily pack consecutive units into chunks of at most
 *   {@link MEMORY_MAX_SENTENCES} sentences AND at most
 *   {@link MEMORY_MAX_CONTENT_CHARS} chars (a unit longer than the char
 *   cap is hard-split at the cap — the tail is not silently dropped).
 * 3. Chunks are trimmed; empty chunks never appear.
 *
 * @param content - arbitrary (possibly non-atomic) content.
 * @returns atomic chunks (possibly one — the input may already be atomic;
 *   possibly empty for blank input).
 */
export function splitAtomic(content: string): string[] {
  if (typeof content !== "string" || content.trim().length === 0) return [];
  const byPunctuation = content
    .split(/(?<=[.!?])\s+/)
    .flatMap((part) => part.split("\n"))
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  const chunks: string[] = [];
  let current = "";
  let sentences = 0;
  for (const unit of byPunctuation) {
    const pieces = hardSplit(unit, MEMORY_MAX_CONTENT_CHARS);
    for (const piece of pieces) {
      const candidate = current.length === 0 ? piece : `${current} ${piece}`;
      if (
        current.length > 0 &&
        (sentences + 1 > MEMORY_MAX_SENTENCES || candidate.length > MEMORY_MAX_CONTENT_CHARS)
      ) {
        chunks.push(current);
        current = piece;
        sentences = 1;
      } else {
        current = candidate;
        sentences += 1;
      }
    }
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}

/** Hard-split a single unit at the char cap (no silent tail drops). */
function hardSplit(unit: string, cap: number): string[] {
  if (unit.length <= cap) return [unit];
  const pieces: string[] = [];
  for (let i = 0; i < unit.length; i += cap) {
    pieces.push(unit.slice(i, i + cap));
  }
  return pieces;
}

// ---------------------------------------------------------------------------
// Conflict supersession
// ---------------------------------------------------------------------------

/**
 * Detect whether a NEW preference contradicts an EXISTING one.
 *
 * Narrow, deterministic inversion catalog (documented false-negative
 * posture: only crystal-clear contradictions count — a wrong supersession
 * silently deletes a user preference, which is worse than a duplicate):
 *
 * - `Always X` vs `Never X` (same X, case-insensitive) → conflict;
 * - `Never X` vs `Always X` → conflict;
 * - `Prefer X over Y` vs `Prefer Y over X` → conflict;
 * - `Use X` vs `Do not use X` / `Avoid X` → conflict.
 *
 * @param existing - an existing record's content.
 * @param incoming - the new record's content.
 * @returns true when the pair contradicts.
 */
export function contradicts(existing: string, incoming: string): boolean {
  const alwaysExisting = /^always\s+(.+)$/i.exec(existing.trim());
  const alwaysIncoming = /^always\s+(.+)$/i.exec(incoming.trim());
  const neverExisting = /^never\s+(.+)$/i.exec(existing.trim());
  const neverIncoming = /^never\s+(.+)$/i.exec(incoming.trim());
  if (alwaysExisting && neverIncoming) {
    return samePhrase(alwaysExisting[1] ?? "", neverIncoming[1] ?? "");
  }
  if (neverExisting && alwaysIncoming) {
    return samePhrase(neverExisting[1] ?? "", alwaysIncoming[1] ?? "");
  }
  const preferExisting = /^prefer\s+(.+?)\s+over\s+(.+)$/i.exec(existing.trim());
  const preferIncoming = /^prefer\s+(.+?)\s+over\s+(.+)$/i.exec(incoming.trim());
  if (preferExisting && preferIncoming) {
    return (
      samePhrase(preferExisting[1] ?? "", preferIncoming[2] ?? "") &&
      samePhrase(preferExisting[2] ?? "", preferIncoming[1] ?? "")
    );
  }
  const useExisting = /^use\s+(.+)$/i.exec(existing.trim());
  const avoidIncoming = /^(?:do not use|avoid|never use)\s+(.+)$/i.exec(incoming.trim());
  const avoidExisting = /^(?:do not use|avoid|never use)\s+(.+)$/i.exec(existing.trim());
  const useIncoming = /^use\s+(.+)$/i.exec(incoming.trim());
  if (useExisting && avoidIncoming) {
    return samePhrase(useExisting[1] ?? "", avoidIncoming[1] ?? "");
  }
  if (avoidExisting && useIncoming) {
    return samePhrase(avoidExisting[1] ?? "", useIncoming[1] ?? "");
  }
  return false;
}

/** Case-insensitive, punctuation-insensitive phrase equality. */
function samePhrase(a: string, b: string): boolean {
  const normalize = (s: string): string =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9 ]/g, "")
      .replace(/\s+/g, " ")
      .trim();
  const na = normalize(a);
  const nb = normalize(b);
  return na.length > 0 && na === nb;
}

// ---------------------------------------------------------------------------
// The recorder
// ---------------------------------------------------------------------------

/**
 * Persists atomic memory records with local embeddings.
 *
 * One instance per composition root; per-run data travels in the arguments
 * (the store is the shared state). All writes go through the injected
 * `MemoryStore` port — governance redaction already happened upstream
 * (records receive already-redacted content; Spec §3.4).
 */
export class MemoryRecorder {
  private readonly store: MemoryDeps["store"];
  private readonly clock: Clock;
  private readonly events: MemoryEvents | undefined;

  constructor(deps: MemoryDeps) {
    this.store = deps.store;
    this.clock = deps.clock;
    this.events = deps.events;
  }

  /**
   * Record one atomic memory fact.
   *
   * Pipeline: validate kind/scope/runId → enforce atomicity → compute the
   * content-addressed id → embed locally (deterministic) → persist via the
   * store → emit `memory.recorded`. Re-recording an identical fact is an
   * idempotent upsert (same id) — dedup, not duplication.
   *
   * @param input - the record input (see {@link MemoryRecordInput}).
   * @returns the persisted record (embedding included).
   * @throws {ValidationError} (`memory.invalid_input` / `memory.not_atomic`)
   *   on malformed or non-atomic input.
   */
  async record(input: MemoryRecordInput): Promise<MemoryRecordData> {
    if (!MEMORY_KINDS.includes(input.kind)) {
      throw new ValidationError("memory.invalid_input", `unknown memory kind "${String(input.kind)}"`, {
        kind: String(input.kind),
        known: MEMORY_KINDS,
      });
    }
    if (!MEMORY_SCOPES.includes(input.scope)) {
      throw new ValidationError("memory.invalid_input", `unknown memory scope "${String(input.scope)}"`, {
        scope: String(input.scope),
        known: MEMORY_SCOPES,
      });
    }
    if (typeof input.runId !== "string" || input.runId.trim().length === 0) {
      throw new ValidationError("memory.invalid_input", "runId must be a non-empty string", {
        runIdType: typeof input.runId,
      });
    }
    validateMemoryContent(input.content, { kind: input.kind, scope: input.scope });
    const content = input.content.trim();
    const record: MemoryRecordData = {
      id: memoryRecordId({ kind: input.kind, scope: input.scope, content }),
      kind: input.kind,
      content,
      scope: input.scope,
      embedding: embed(content),
      source: { runId: input.runId, ...(input.eventId !== undefined ? { eventId: input.eventId } : {}) },
      createdAt: this.clock(),
    };
    await this.store.record(record);
    this.events?.recorded?.({
      recordId: record.id,
      kind: record.kind,
      scope: record.scope,
      contentDigest: contentFingerprint(record.content),
    });
    return record;
  }

  /**
   * Record a lesson (convenience for kind `"lesson"` — the verifier meta
   * loop's write path).
   *
   * @param input - content, scope, provenance.
   * @returns the persisted record.
   * @throws {ValidationError} on non-atomic lesson content.
   */
  async recordLesson(input: {
    content: string;
    scope: MemoryScope;
    runId: string;
    eventId?: string;
  }): Promise<MemoryRecordData> {
    return this.record({ kind: "lesson", ...input });
  }

  /**
   * Extract and record preferences from a run goal.
   *
   * Extraction is the pure {@link extractPreferences}; every hit is
   * recorded as a `preference` in `workspace` scope — preferences persist
   * across runs in the workspace, which is the whole point of extracting
   * them. Atomicity is guaranteed by construction (normalized single
   * sentences); if a heuristic ever produced a non-atomic sentence the
   * underlying `record` would reject it loudly.
   *
   * @param goal - the run goal text.
   * @param runId - provenance run id.
   * @returns the recorded records (possibly empty when no pattern matches).
   * @throws {ValidationError} on malformed goals.
   */
  async recordPreferencesFromGoal(goal: string, runId: string): Promise<MemoryRecordData[]> {
    const preferences = extractPreferences(goal);
    const records: MemoryRecordData[] = [];
    for (const preference of preferences) {
      records.push(await this.record({ kind: "preference", content: preference, scope: "workspace", runId }));
    }
    return records;
  }
}

/**
 * Format a stored record as a prompt digest line ({@link MemoryDigestLine}).
 *
 * Shared by the retriever and the workspace index so the memory block is
 * rendered identically wherever it is built: whitespace collapsed, capped
 * at {@link MEMORY_DIGEST_CHARS} chars with an ellipsis.
 *
 * @param record - the stored record.
 */
export function formatMemoryDigestLine(record: MemoryRecordData): MemoryDigestLine {
  return { kind: record.kind, content: oneLineDigest(record.content, MEMORY_DIGEST_CHARS) };
}
