/**
 * Prompt digests and prefix-stability measurement (Spec §3.3 / F3).
 *
 * The KV-cache is the production metric (~100:1 token ratio, ~10x
 * cost gap between cached and uncached input). Caching works only when the
 * prompt PREFIX is byte-stable across turns — so the engine ships a
 * first-class measurement: how many leading characters two consecutive
 * prompts share.
 *
 * `prefixStabilityIndex` is the number the runtime asserts in the CI
 * diff-the-prompt-prefix test (Spec §4.3): per-turn changes must touch only
 * the tail of the prompt; anyone who breaks cache stability breaks the
 * build.
 */

import { ValidationError } from "../shared/errors";
import { contentFingerprint } from "../shared/json";
import { estimateTokens } from "../shared/text";

/**
 * Deterministic digest of a prompt (13 hex chars, `contentFingerprint`).
 *
 * Not cryptographic — used for change detection in events and dashboards.
 * The same text always digests identically; different texts collide with
 * probability ~2^-52, negligible for advisory digests.
 *
 * @param text - prompt text.
 * @returns 13-char hex digest.
 */
export function promptDigest(text: string): string {
  return contentFingerprint(text);
}

/** Measurement of how much of two prompts' byte prefixes coincide. */
export interface PrefixStabilityIndex {
  /** Leading characters (UTF-16 code units) the two prompts share. */
  commonPrefixChars: number;
  /** Token estimate of the previous prompt. */
  prevTokens: number;
  /** Token estimate of the next prompt. */
  nextTokens: number;
  /**
   * `commonPrefixChars / nextPrompt.length` — the fraction of the NEW
   * prompt already present in the old one (the cache-reusable share,
   * assuming the provider caches by prefix).
   */
  stableRatio: number;
}

/**
 * Length of the common leading character run of two strings.
 *
 * Char-based (UTF-16 code units): prompts are overwhelmingly ASCII where
 * chars ≈ bytes; multi-byte content makes this an upper bound on the byte
 * prefix, which is the safe direction for cache assertions.
 *
 * @param a - first string.
 * @param b - second string.
 * @returns count of identical leading characters.
 */
export function commonPrefixChars(a: string, b: string): number {
  const n = Math.min(a.length, b.length);
  let i = 0;
  while (i < n && a.charCodeAt(i) === b.charCodeAt(i)) i += 1;
  return i;
}

/**
 * Measure the prefix stability between two prompts.
 *
 * @param prevPrompt - the previous turn's prompt text.
 * @param nextPrompt - the next turn's prompt text.
 * @returns the stability index (see {@link PrefixStabilityIndex}).
 */
export function prefixStabilityIndex(
  prevPrompt: string,
  nextPrompt: string,
): PrefixStabilityIndex {
  if (typeof prevPrompt !== "string" || typeof nextPrompt !== "string") {
    throw new ValidationError("context.invalid_input", "prompts must be strings", {
      prevType: typeof prevPrompt,
      nextType: typeof nextPrompt,
    });
  }
  const common = commonPrefixChars(prevPrompt, nextPrompt);
  return {
    commonPrefixChars: common,
    prevTokens: estimateTokens(prevPrompt),
    nextTokens: estimateTokens(nextPrompt),
    stableRatio: nextPrompt.length === 0 ? 0 : common / nextPrompt.length,
  };
}

/** Options for {@link assertStablePrefix}. */
export interface StablePrefixOptions {
  /**
   * Minimum acceptable `stableRatio` (default 0.5). Tune per suite: early
   * turns have small stable prefixes by nature (the conversation tail is a
   * large fraction of a short prompt); long runs should sit far above 0.9.
   */
  minRatio?: number;
  /**
   * A marker string (e.g. the `─── conversation ───` banner) that must lie
   * ENTIRELY inside the stable prefix — the strong form of the layout test:
   * everything before the conversation section must be byte-identical.
   */
  mustCover?: string;
  /** Label for failure messages (test name, run id). */
  label?: string;
}

/**
 * Assert the cache-prefix contract between two consecutive prompts.
 *
 * The CI-style gate behind "diff-the-prompt-prefix": throws
 * `ValidationError` (code `context.prefix_unstable`) when the prompts share
 * less than `minRatio` of a common prefix, or when `mustCover` appears in
 * the previous prompt but the common prefix does not reach past its end.
 * The runtime also calls it in debug mode to catch layout regressions live.
 *
 * @param prevPrompt - previous turn's prompt text.
 * @param nextPrompt - next turn's prompt text.
 * @param options - `minRatio`, `mustCover`, `label`.
 * @returns the measured index when the assertion passes.
 * @throws {ValidationError} when the prefix is unstable.
 */
export function assertStablePrefix(
  prevPrompt: string,
  nextPrompt: string,
  options: StablePrefixOptions = {},
): PrefixStabilityIndex {
  const minRatio = options.minRatio ?? 0.5;
  const label = options.label ?? "prompt";
  const index = prefixStabilityIndex(prevPrompt, nextPrompt);
  if (index.stableRatio < minRatio) {
    throw new ValidationError(
      "context.prefix_unstable",
      `Prompt prefix stability ${(index.stableRatio.toFixed(4))} is below the required ${minRatio} for "${label}"`,
      { label, ...index, minRatio },
    );
  }
  if (options.mustCover !== undefined) {
    const at = prevPrompt.indexOf(options.mustCover);
    if (at >= 0) {
      const coverEnd = at + options.mustCover.length;
      if (index.commonPrefixChars < coverEnd) {
        throw new ValidationError(
          "context.prefix_unstable",
          `Stable prefix (${index.commonPrefixChars} chars) does not cover the marker at chars ${at}..${coverEnd} for "${label}" — a stable section changed`,
          { label, marker: options.mustCover, markerAt: at, markerEnd: coverEnd, ...index },
        );
      }
    }
  }
  return index;
}

// ---------------------------------------------------------------------------
// Section-level stability report (CI output)
// ---------------------------------------------------------------------------

/** Section markers in layout order — the report walks the prompt by these. */
const SECTION_MARKERS: readonly string[] = [
  "─── system ───",
  "─── tools ───",
  "─── skills ───",
  "─── memory ───",
  "─── conversation ───",
  "─── todo.md ───",
];

/** One row of a {@link SectionStabilityReport}. */
export interface SectionStabilityRow {
  /** Section display name derived from its marker. */
  section: string;
  /** True when this section's bytes are identical in both prompts. */
  stable: boolean;
  /** Characters the two prompts share inside this section (0 when unstable at start). */
  commonChars: number;
  /** Section length in the next prompt. */
  nextChars: number;
}

/** Result of {@link sectionStabilityReport}. */
export interface SectionStabilityReport {
  /** Rows in layout order. */
  rows: SectionStabilityRow[];
  /** Overall prefix stability (see {@link prefixStabilityIndex}). */
  index: PrefixStabilityIndex;
  /** True when every row before `conversation` is stable (the CI contract). */
  layoutContractHolds: boolean;
}

/**
 * Produce a per-section stability report between two prompts — the
 * human-readable output of the CI diff-the-prompt-prefix test (Spec §4.3).
 *
 * The prompt is split at the fixed section banners; each section's bytes
 * are compared between the two turns. `layoutContractHolds` asserts the
 * real contract: every section BEFORE the conversation banner is stable —
 * per-turn changes must touch only the tail.
 *
 * @param prevPrompt - previous turn's prompt text.
 * @param nextPrompt - next turn's prompt text.
 * @returns the report (see {@link SectionStabilityReport}).
 * @throws {ValidationError} when either prompt is not a string.
 */
export function sectionStabilityReport(
  prevPrompt: string,
  nextPrompt: string,
): SectionStabilityReport {
  const index = prefixStabilityIndex(prevPrompt, nextPrompt);
  const splitAtMarkers = (text: string): Array<{ marker: string; body: string }> => {
    const positions = SECTION_MARKERS.flatMap((marker) => {
      const at = text.indexOf(marker);
      return at >= 0 ? [{ marker, at }] : [];
    }).sort((a, b) => a.at - b.at);
    return positions.map((pos, i) => {
      const start = pos.at + pos.marker.length;
      const end = i + 1 < positions.length ? (positions[i + 1]!.at) : text.length;
      return { marker: pos.marker, body: text.slice(start, end) };
    });
  };
  const prevSections = splitAtMarkers(prevPrompt);
  const nextSections = splitAtMarkers(nextPrompt);
  const rows: SectionStabilityRow[] = nextSections.map((section, i) => {
    const prevBody = prevSections[i]?.body;
    const stable = prevBody !== undefined && prevBody === section.body;
    const common = stable
      ? section.body.length
      : prevBody !== undefined
        ? commonPrefixChars(prevBody, section.body)
        : 0;
    return {
      section: section.marker.replace(/─/g, "").trim(),
      stable,
      commonChars: common,
      nextChars: section.body.length,
    };
  });
  const conversationAt = rows.findIndex((row) => row.section === "conversation");
  const layoutContractHolds =
    conversationAt === -1
      ? rows.every((row) => row.stable)
      : rows.slice(0, conversationAt).every((row) => row.stable);
  return { rows, index, layoutContractHolds };
}
