/**
 * The lesson extractor — failure signatures to lessons WITHOUT a model
 * (Spec §3.3 / F3; consumed by the Verifier Loop meta horizon, U4).
 *
 * A catalog of failure signatures maps (check kind, error text pattern) to
 * a templated heuristic lesson:
 *
 * ```
 * When <checkKind> fails with <pattern>, prefer <heuristic>.
 * ```
 *
 * Determinism rules (why this is not a model call):
 * - The same failure signal ALWAYS produces the same lesson — the meta
 *   loop clusters occurrences and counts them; unstable lessons would
 *   shatter the clusters.
 * - Lessons are free: a failed run's meta analysis costs zero tokens.
 * - Every lesson content is atomic (≤ 240 chars, 1 sentence) — the
 *   recorder accepts it verbatim (see recorder.ts).
 *
 * The catalog is deliberately opinionated about the engine's own check
 * kinds (shared/plan.ts: `command_exit_zero`, `file_exists`, `file_contains`,
 * `file_absent`, `schema_valid`, `test_pass`, `diff_reviewed`,
 * `output_nonempty`, `custom`) and about common tool-failure texts
 * (HTTP statuses, ENOENT, timeouts, auth, rate limits, type errors).
 * Unknown signatures degrade to a generic low-confidence lesson rather
 * than silence — the meta loop still gets a clusterable artifact.
 */

import type { FailureSignal, LessonDraft } from "./types";
import { MEMORY_MAX_CONTENT_CHARS } from "./types";

// ---------------------------------------------------------------------------
// The signature catalog
// ---------------------------------------------------------------------------

/** One failure signature: when it matches and what to prefer next time. */
export interface FailureSignature {
  /** Stable pattern id (becomes the `<pattern>` slot and the dedupe key). */
  id: string;
  /**
   * Check kinds this signature is specific to (`["*"]` = any kind). Kind
   * matches are exact, case-insensitive.
   */
  checkKinds: readonly string[];
  /** Error-text patterns (case-insensitive); ANY match triggers the signature. */
  errorPatterns: readonly RegExp[];
  /** The `<heuristic>` slot — an imperative "prefer …" phrase (≤ 140 chars). */
  heuristic: string;
}

/**
 * The failure-signature catalog. Order matters: the FIRST matching
 * signature wins, so kind-specific signatures precede wildcard ones and
 * specific error patterns precede generic ones (e.g. `pattern_absent`
 * before `resource_missing`, so a `file_contains` miss never reports as a
 * missing HTTP resource).
 */
export const FAILURE_SIGNATURES: readonly FailureSignature[] = [
  {
    id: "command_not_found",
    checkKinds: ["command_exit_zero", "test_pass", "custom"],
    errorPatterns: [/command not found/i, /enoent.*spawn/i, /not found.*executable/i, /spawn\s+\S+\s+enoent/i],
    heuristic: "verifying the binary exists and is on PATH (or installing it) before invoking it",
  },
  {
    id: "exit_code_nonzero",
    checkKinds: ["command_exit_zero", "test_pass"],
    errorPatterns: [/exit(?:ed)?(?:\s+with)?\s+(?:code\s+)?(?:[1-9]\d*|null)/i, /non-zero exit/i],
    heuristic: "capturing stderr and reading the actual error before retrying the command",
  },
  {
    id: "timeout",
    checkKinds: ["*"],
    errorPatterns: [/timed?\s?out/i, /etimedout/i, /deadline exceeded/i, /timeout after \d+ms/i],
    heuristic: "narrowing the command's scope or raising its timeout budget before the next attempt",
  },
  {
    id: "network_refused",
    checkKinds: ["*"],
    errorPatterns: [/econnrefused/i, /econnreset/i, /enotfound/i, /network is unreachable/i, /fetch failed/i],
    heuristic: "checking connectivity and the endpoint URL before assuming the tool is broken",
  },
  {
    id: "rate_limited",
    checkKinds: ["*"],
    errorPatterns: [/\b429\b/, /rate.?limit/i, /too many requests/i],
    heuristic: "exponential backoff with jitter instead of immediate retries",
  },
  {
    id: "auth_rejected",
    checkKinds: ["*"],
    errorPatterns: [/\b40[13]\b/, /unauthorized/i, /forbidden/i, /invalid api key/i, /missing credentials/i],
    heuristic: "checking the credential exists and its scopes cover the call before retrying",
  },
  {
    id: "pattern_absent",
    checkKinds: ["file_contains"],
    errorPatterns: [/pattern.*not (?:found|matched)/i, /no match/i, /expected.*missing/i],
    heuristic: "re-reading the actual file content around the target region before re-asserting",
  },
  {
    id: "resource_missing",
    checkKinds: ["*"],
    errorPatterns: [/\b404\b/, /not found/i, /no such (file|resource|page|issue)/i],
    heuristic: "confirming the resource id/path exists (list first) before fetching it",
  },
  {
    id: "server_error",
    checkKinds: ["*"],
    errorPatterns: [/\b5\d\d\b/, /internal server error/i, /bad gateway/i, /service unavailable/i],
    heuristic: "retrying after a short backoff and reporting the incident if it persists",
  },
  {
    id: "file_not_found",
    checkKinds: ["file_exists", "file_contains", "file_absent", "custom"],
    errorPatterns: [/enoent/i, /no such file/i, /file not found/i, /does not exist/i],
    heuristic: "creating the parent directory (or the file itself) before writing or asserting on it",
  },
  {
    id: "schema_mismatch",
    checkKinds: ["schema_valid", "custom"],
    errorPatterns: [/schema/i, /invalid.*type/i, /type mismatch/i, /validation (?:failed|error)/i, /expected .* got .*/i],
    heuristic: "validating a small representative fixture against the schema before the real payload",
  },
  {
    id: "parse_error",
    checkKinds: ["schema_valid", "output_nonempty", "custom"],
    errorPatterns: [/unexpected token/i, /json/i, /failed to parse/i, /syntaxerror/i],
    heuristic: "inspecting the raw bytes at the reported offset instead of re-parsing blindly",
  },
  {
    id: "permission_denied",
    checkKinds: ["*"],
    errorPatterns: [/permission denied/i, /eacces/i, /not permitted/i, /policy.*den/i],
    heuristic: "requesting the missing permission (or choosing a read-only alternative) explicitly",
  },
  {
    id: "typecheck_failed",
    checkKinds: ["command_exit_zero", "test_pass", "custom"],
    errorPatterns: [/tsc.*error/i, /type error/i, /ts\d{4}/i, /cannot find (?:module|name)/i],
    heuristic: "fixing the first type error first — later errors are usually cascade noise",
  },
  {
    id: "test_failed",
    checkKinds: ["test_pass"],
    errorPatterns: [/\b\d+ (?:failing|failed)\b/i, /assertion/i, /expect\(.*\)\.to/i, /tests? failed/i],
    heuristic: "reading the first assertion diff and reproducing it in isolation before patching",
  },
  {
    id: "empty_output",
    checkKinds: ["output_nonempty"],
    errorPatterns: [/empty/i, /no output/i, /missing field/i],
    heuristic: "checking the upstream producer actually ran and wrote the expected field",
  },
];

/** The fallback signature for unmatched failures. */
export const FALLBACK_SIGNATURE: FailureSignature = {
  id: "unclassified_failure",
  checkKinds: ["*"],
  errorPatterns: [],
  heuristic: "inspecting the failure output verbatim and narrowing the step before retrying",
};

// ---------------------------------------------------------------------------
// Matching
// ---------------------------------------------------------------------------

/** Match result: the signature plus how specifically it matched. */
export interface SignatureMatch {
  /** The matched (or fallback) signature. */
  signature: FailureSignature;
  /** High = check kind explicitly listed; medium = wildcard kind; low = fallback. */
  confidence: LessonDraft["confidence"];
}

/**
 * Find the first signature matching a failure signal.
 *
 * Kind matching is exact (case-insensitive) against `checkKinds`; a
 * `"*"` entry matches any kind. Error patterns match the signal's
 * `errorText` case-insensitively; ANY pattern triggers the signature.
 * When nothing matches, the {@link FALLBACK_SIGNATURE} returns with
 * `low` confidence — extraction never returns null, so the meta loop
 * always has a clusterable artifact.
 *
 * @param signal - the failure signal.
 * @returns the match (never null).
 */
export function matchFailureSignature(signal: FailureSignal): SignatureMatch {
  for (const signature of FAILURE_SIGNATURES) {
    const kindMatches =
      signature.checkKinds.includes("*") ||
      signature.checkKinds.some((kind) => kind.toLowerCase() === signal.checkKind.toLowerCase());
    if (!kindMatches) continue;
    const errorMatches = signature.errorPatterns.some((pattern) => pattern.test(signal.errorText));
    if (!errorMatches) continue;
    const confidence: LessonDraft["confidence"] = signature.checkKinds.includes("*")
      ? "medium"
      : "high";
    return { signature, confidence };
  }
  return { signature: FALLBACK_SIGNATURE, confidence: "low" };
}

// ---------------------------------------------------------------------------
// Lesson templating
// ---------------------------------------------------------------------------

/** Maximum characters of the checkKind slot (defensive; kinds are short). */
const CHECK_KIND_SLOT_CHARS = 48;

/**
 * Build the lesson content for a signal: `When <checkKind> fails with
 * <pattern>, prefer <heuristic>.`
 *
 * Atomicity is guaranteed by construction: one sentence, bounded slots
 * (checkKind clipped to 48 chars, heistics are ≤ 140 by catalog
 * convention) — total ≤ ~240 chars, so the recorder accepts every draft.
 * The clip is a last-resort guard; catalog entries already fit.
 *
 * @param signal - the failure signal.
 * @param signature - the matched signature.
 * @returns the lesson content sentence.
 */
export function lessonContent(signal: FailureSignal, signature: FailureSignature): string {
  const checkKind = signal.checkKind.trim().slice(0, CHECK_KIND_SLOT_CHARS) || "unknown_check";
  const heuristic = signature.heuristic.slice(0, MEMORY_MAX_CONTENT_CHARS - checkKind.length - signature.id.length - 40);
  return `When ${checkKind} fails with ${signature.id}, prefer ${heuristic}.`;
}

/**
 * Extract one lesson draft from a failure signal.
 *
 * @param signal - the failure signal (validated).
 * @returns the templated draft with match confidence.
 * @throws {Error} when the signal is malformed (empty checkKind/errorText).
 */
export function extractLesson(signal: FailureSignal): LessonDraft {
  if (typeof signal.checkKind !== "string" || signal.checkKind.trim().length === 0) {
    throw new Error("extractLesson: signal.checkKind must be a non-empty string");
  }
  if (typeof signal.errorText !== "string") {
    throw new Error("extractLesson: signal.errorText must be a string");
  }
  const match = matchFailureSignature(signal);
  return {
    content: lessonContent(signal, match.signature),
    pattern: match.signature.id,
    checkKind: signal.checkKind.trim(),
    heuristic: match.signature.heuristic,
    confidence: match.confidence,
  };
}

/**
 * Extract deduplicated lessons from one run's failure signals.
 *
 * Dedupe key is the signature id (first occurrence wins — earliest failure
 * defines the lesson); drafts keep first-occurrence order. Confidence is
 * NOT upgraded on later, more specific matches: the meta loop clusters by
 * pattern and re-grades holistically across runs.
 *
 * @param signals - the run's failure signals (from `step.checks_evaluated`
 *   and `step.outcome` events).
 * @returns deduplicated lesson drafts.
 */
export function extractLessonsFromRun(signals: readonly FailureSignal[]): LessonDraft[] {
  const byPattern = new Map<string, LessonDraft>();
  for (const signal of signals) {
    const draft = extractLesson(signal);
    if (!byPattern.has(draft.pattern)) {
      byPattern.set(draft.pattern, draft);
    }
  }
  return [...byPattern.values()];
}

/**
 * Rank lesson drafts by meta-loop value: confidence first (high > medium >
 * low), then lexicographic pattern for deterministic ordering.
 *
 * @param drafts - drafts to rank.
 * @returns a sorted copy (input untouched).
 */
export function rankLessonDrafts(drafts: readonly LessonDraft[]): LessonDraft[] {
  const weight: Record<LessonDraft["confidence"], number> = { high: 3, medium: 2, low: 1 };
  return [...drafts].sort(
    (a, b) =>
      (weight[b.confidence] ?? 0) - (weight[a.confidence] ?? 0) || (a.pattern < b.pattern ? -1 : 1),
  );
}

/**
 * Filter drafts to recordable confidence (the default meta-loop policy:
 * only `high` and `medium` become persistent lessons; `low` fallbacks stay
 * in the run trace where a human can read them).
 *
 * @param drafts - drafts to filter.
 * @param minimum - minimum confidence to keep (default `medium`).
 */
export function recordableLessons(
  drafts: readonly LessonDraft[],
  minimum: LessonDraft["confidence"] = "medium",
): LessonDraft[] {
  const order: Record<LessonDraft["confidence"], number> = { low: 1, medium: 2, high: 3 };
  const floor = order[minimum];
  return drafts.filter((draft) => (order[draft.confidence] ?? 0) >= floor);
}
