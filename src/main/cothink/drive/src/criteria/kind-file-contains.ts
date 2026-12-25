/**
 * ----------------------------------------------------------------------------
 *
 * Acceptance criterion kind that reads one file out of the session fs and
 * looks for a fragment inside it. What the artifact says, not whether the
 * artifact exists — that is the file-exists kind's job.
 *
 */

import type { CriterionContext, CriterionKindValue, CriterionResult, DriveCriterionKind } from '../types';

// ---------------------------------------------------------------------------
// Prose.
// ---------------------------------------------------------------------------

/** Display name for this criterion kind. */
export const fileContainsName: string = "File Contains";

/** What this kind verifies, in one sentence. */
export const fileContainsPurpose: string = "Passes when one file in the session fs contains a fragment on at least one of its lines.";

/** Operator note. */
export const fileContainsNote: string = "A plain substring test on file lines, case-sensitive, one line deep. Bigger matching jobs belong to text-matches.";

/** Where verification looks first, in prose. */
export const fileContainsVerifyOrder: string = "Session fs first: resolve the path, require a file node, then search its content line by line from the top.";

/** How this kind usually mis-fires, in prose. */
export const fileContainsFailureMode: string = "Markdown emphasis, smart quotes, and invisible whitespace around a phrase defeat exact matching. Copy the fragment out of the actual file rather than retyping it.";

/** How the loop should escalate against this kind, in prose. */
export const fileContainsStallBehavior: string = "If the fragment is missing, either the write step failed or the fragment is wrong. Inspect the file once before the second attempt; a third attempt without a change is a loop.";

/** Id note for criteria built from this kind. */
export const fileContainsIdNote: string = "Criteria built from this kind get ids like c-file-contains-4, one sequence per session.";

/** The criterion string form the builder parses for this kind. */
export const fileContainsCriterionForm: string = "file-contains :: <description> :: path=\"<path>\"; text=\"<fragment>\"";

/** Single-line note: why this kind matches within one line only. */
export const fileContainsSingleLineNote: string = "One line is the unit of proof here: a fragment spanning lines is either two facts or a table, and each deserves its own criterion so a receipt can name what held.";

/** Encoding note: why near-misses happen and what to copy. */
export const fileContainsEncodingNote: string = "Fragments are compared byte for byte as UTF-16 code units; smart quotes, em dashes, and non-breaking spaces each break an exact match, so copy the fragment from the file itself.";

// ---------------------------------------------------------------------------
// Param catalog.
// ---------------------------------------------------------------------------

/** One param this kind reads, with its build-time meaning. */
export interface FileContainsParamEntry {
  readonly key: string;
  readonly required: boolean;
  readonly meaning: string;
  readonly defaultValue: string;
}

/** Params this kind reads. Params outside this catalog are rejected at build time. */
export const fileContainsParamEntries: readonly FileContainsParamEntry[] = [
  {
    key: "path",
    required: true,
    meaning: "The file to read from the session fs, normalized before lookup.",
    defaultValue: "",
  },
  {
    key: "text",
    required: true,
    meaning: "The fragment to find, as a single-line substring compared case-sensitively.",
    defaultValue: "",
  },
];

// ---------------------------------------------------------------------------
// Bounds.
// ---------------------------------------------------------------------------

/** The most file content one verify pass reads, from the top of the file. */
export const fileContainsMaxScanChars: number = 40000;

/** The most hit lines one satisfied detail may enumerate before it says "and N more". */
export const fileContainsMaxReportedHits: number = 200;

/** Detail lines are clipped to this many characters. */
export const fileContainsMaxDetailLength: number = 280;

/** Defaults applied when a param is absent; this kind has none to apply. */
export const fileContainsDefaults = {
  type: "file",
} as const;

// ---------------------------------------------------------------------------
// Pure helpers.
// ---------------------------------------------------------------------------

/** Quote a value for a detail line. */
function quote(value: string): string {
  return '"' + value + '"';
}

/** Clip a detail line to the house detail budget. */
export function fileContainsClipDetail(detail: string): string {
  return detail.length <= fileContainsMaxDetailLength
    ? detail
    : detail.slice(0, fileContainsMaxDetailLength - 1) + "…";
}

/** Normalize a path param: trim, collapse separators, drop a trailing slash. */
export function fileContainsNormalizePath(raw: string): string {
  let candidate = raw.trim().replace(/\/{2,}/g, "/");
  while (candidate.length > 1 && candidate.endsWith("/")) {
    candidate = candidate.slice(0, -1);
  }
  return candidate;
}

/** True when the text param spans lines, which this kind refuses to match. */
export function fileContainsIsMultiline(text: string): boolean {
  return text.includes("\n") || text.includes("\r");
}

/** Split file content into lines, keeping 1-based numbering simple. */
export function fileContainsSplitLines(content: string): readonly string[] {
  return content.split("\n");
}

/** Count the lines that carry any content after trimming. */
export function fileContainsCountNonEmptyLines(lines: readonly string[]): number {
  let count = 0;
  for (const line of lines) {
    if (line.trim().length > 0) count++;
  }
  return count;
}

/** Find the first 1-based line holding the fragment, or null when none does. */
export function fileContainsFindLineWith(lines: readonly string[], text: string): number | null {
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index] ?? "";
    if (line.includes(text)) return index + 1;
  }
  return null;
}

/** Every 1-based line holding the fragment, capped, in order. */
export function fileContainsAllLinesWith(lines: readonly string[], text: string): readonly number[] {
  const hits: number[] = [];
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index] ?? "";
    if (line.includes(text) && hits.length < fileContainsMaxReportedHits) {
      hits.push(index + 1);
    }
  }
  return hits;
}

/** Content stats for a detail line: characters, lines, non-empty lines. */
export interface FileContainsContentStats {
  readonly chars: number;
  readonly lines: number;
  readonly nonEmptyLines: number;
}

/** Compute the stats for one file's content. Pure. */
export function fileContainsContentStats(content: string): FileContainsContentStats {
  const lines = fileContainsSplitLines(content);
  return {
    chars: content.length,
    lines: lines.length,
    nonEmptyLines: fileContainsCountNonEmptyLines(lines),
  };
}

/** True when a fragment carries typography that defeats exact matching. */
export function fileContainsHasQuoteDrift(text: string): boolean {
  return /[\u2018\u2019\u201C\u201D\u2013\u2014\u00A0]/.test(text);
}

/** Lines that would match with the case folded, for near-miss stall reports. */
export function fileContainsCasefoldLinesWith(lines: readonly string[], text: string): readonly number[] {
  const needle = text.toLowerCase();
  if (needle.length === 0) return [];
  const hits: number[] = [];
  for (let index = 0; index < lines.length; index++) {
    const line = (lines[index] ?? "").toLowerCase();
    if (line.includes(needle) && hits.length < fileContainsMaxReportedHits) {
      hits.push(index + 1);
    }
  }
  return hits;
}

/** A hit line with its neighbors, for receipts that show context. */
export interface FileContainsHitWindow {
  readonly hitLine: number;
  readonly before: readonly string[];
  readonly hit: string;
  readonly after: readonly string[];
}

/** Build the context window around one hit line, 1-based, pure. */
export function fileContainsHitWindow(lines: readonly string[], hitLine: number, radius: number): FileContainsHitWindow | null {
  if (hitLine < 1 || hitLine > lines.length) return null;
  const safeRadius = Math.max(0, Math.trunc(radius));
  const before: string[] = [];
  const after: string[] = [];
  for (let index = Math.max(0, hitLine - 1 - safeRadius); index < hitLine - 1; index++) {
    before.push(lines[index] ?? "");
  }
  for (let index = hitLine; index < Math.min(lines.length, hitLine - 1 + safeRadius + 1); index++) {
    after.push(lines[index] ?? "");
  }
  return { hitLine, before, hit: lines[hitLine - 1] ?? "", after };
}

/** Render a hit window as receipt lines, clipped, with the hit marked. */
export function fileContainsExcerpt(window: FileContainsHitWindow): readonly string[] {
  const lines: string[] = [];
  for (const line of window.before) lines.push("  " + line);
  lines.push("> " + window.hit);
  for (const line of window.after) lines.push("  " + line);
  return lines.slice(0, 7);
}

/** Clip file content to the scan budget, reporting whether clipping happened. */
export function fileContainsBoundContent(content: string): { readonly text: string; readonly clipped: boolean } {
  if (content.length <= fileContainsMaxScanChars) {
    return { text: content, clipped: false };
  }
  return { text: content.slice(0, fileContainsMaxScanChars), clipped: true };
}

// ---------------------------------------------------------------------------
// Verifier.
// ---------------------------------------------------------------------------

/** Unsatisfied result with the detail budget applied. */
function fileContainsUnsatisfied(detail: string): CriterionResult {
  return { satisfied: false, detail: fileContainsClipDetail(detail) };
}

/** Compile params into a verifier. Pure: same params, same verdicts, forever. */
export function fileContainsVerifier(params: Readonly<Record<string, string>>): (ctx: CriterionContext) => CriterionResult {
  const path = fileContainsNormalizePath(params.path ?? "");
  const text = params.text ?? "";

  return (ctx: CriterionContext): CriterionResult => {
    if (path.length === 0 || path === "/") {
      return fileContainsUnsatisfied("param \"path\" is missing, empty, or only a separator; there is no file to read.");
    }
    if (text.trim().length === 0) {
      return fileContainsUnsatisfied("param \"text\" is missing or empty; there is nothing to look for.");
    }
    if (fileContainsIsMultiline(text)) {
      return fileContainsUnsatisfied("param \"text\" spans lines; match the one line that matters, or split the check in two.");
    }
    const node = ctx.fs[path];
    if (!node) {
      return fileContainsUnsatisfied(quote(path) + " is not in the session fs; produce it, then re-verify.");
    }
    if (node.kind === "dir") {
      return fileContainsUnsatisfied(quote(path) + " is a directory; file-contains reads file contents only.");
    }
    const content = node.content;
    if (typeof content !== "string") {
      return fileContainsUnsatisfied(quote(path) + " records no content; write the file with contents, then re-verify.");
    }
    if (content.length === 0) {
      return fileContainsUnsatisfied(quote(path) + " is empty, so " + quote(text) + " cannot appear.");
    }
    const bounded = fileContainsBoundContent(content);
    const lines = fileContainsSplitLines(bounded.text);
    const hitLine = fileContainsFindLineWith(lines, text);
    if (hitLine !== null) {
      const repeats = fileContainsAllLinesWith(lines, text);
      const repeatNote = repeats.length > 1 ? " (and " + String(repeats.length - 1) + " more)" : "";
      return {
        satisfied: true,
        detail: quote(text) + " appears in " + quote(path) + " on line " + String(hitLine) + repeatNote + " — satisfied.",
      };
    }
    const nonEmpty = fileContainsCountNonEmptyLines(lines);
    const clippedNote = bounded.clipped
      ? " (scanned the first " + String(fileContainsMaxScanChars) + " characters)"
      : "";
    return fileContainsUnsatisfied(
      "no line of " + quote(path) + " (" + String(nonEmpty) + " non-empty lines" + clippedNote + ") contains " + quote(text) + "."
    );
  };
}

// ---------------------------------------------------------------------------
// Describe.
// ---------------------------------------------------------------------------

/** Render the params as one human line, for receipts and the console. */
export function fileContainsDescribe(params: Readonly<Record<string, string>>): string {
  const path = fileContainsNormalizePath(params.path ?? "");
  const text = params.text ?? "";
  if (path.length === 0 || path === "/") {
    return "file-contains criterion with no usable path param; it can never pass.";
  }
  if (text.trim().length === 0) {
    return "file-contains criterion with no text param; it can never pass.";
  }
  return "succeeds when " + quote(path) + " carries " + quote(text) + " on some line";
}

// ---------------------------------------------------------------------------
// Param warnings.
// ---------------------------------------------------------------------------

/** Build-time advisories for suspicious but legal params. Deterministic. */
export function fileContainsParamWarnings(params: Readonly<Record<string, string>>): readonly string[] {
  const warnings: string[] = [];
  const path = fileContainsNormalizePath(params.path ?? "");
  const text = params.text ?? "";
  if (text.length > 0 && text !== text.trim()) {
    warnings.push("the text param carries leading or trailing whitespace; matching is exact, so the padding must exist in the file too.");
  }
  if (fileContainsHasQuoteDrift(text)) {
    warnings.push("the fragment carries smart quotes, dashes, or a non-breaking space; copy the exact bytes out of the file or the match will drift.");
  }
  if (text.length > 0 && text.length < 3) {
    warnings.push("a very short fragment matches unrelated lines; prefer the smallest stable phrase that proves the point.");
  }
  if (path.length > 0 && fileContainsFindLineWith(fileContainsSplitLines(path), "/") !== null) {
    warnings.push("the path itself contains separators, which is normal; this note guards against a text fragment pasted into the wrong param.");
  }
  return warnings;
}

// ---------------------------------------------------------------------------
// Worked examples.
// ---------------------------------------------------------------------------

/** One worked example: the goal, the criterion string, and why it verifies. */
export interface FileContainsExample {
  readonly goal: string;
  readonly criterion: string;
  readonly why: string;
}

/** Worked examples used by the console, the goal packs, and the drill harness. */
export const fileContainsExamples: readonly FileContainsExample[] = [
  {
    goal: "Land the release notes with the changelog section actually written.",
    criterion: "file-contains :: the release notes carry the changelog heading :: path=\"docs/release-notes.md\"; text=\"## Changes in 9.0\"",
    why: "The heading is the section's anchor; its presence means the section was drafted, not just reserved.",
  },
  {
    goal: "Confirm the generated config kept the port override the user asked for.",
    criterion: "file-contains :: the config keeps the requested port :: path=\"config/runtime.json\"; text=\"port: 9471\"",
    why: "Generators silently fall back to defaults; the override line is the only honest receipt.",
  },
  {
    goal: "Check the export carried the disclaimer footer through every rewrite.",
    criterion: "file-contains :: the export keeps its footer :: path=\"exports/summary.md\"; text=\"Prepared locally by Home\"",
    why: "Rewrite passes drop footlines quietly; one substring check catches the drift.",
  },
  {
    goal: "Confirm the migration plan still names its rollback section before the cutover step runs.",
    criterion: "file-contains :: the plan keeps its rollback section :: path=\"plans/migration.md\"; text=\"## Rollback\"",
    why: "Cutover without a rollback section is the failure this line of the plan exists to prevent.",
  },
];

// ---------------------------------------------------------------------------
// Stall hints.
// ---------------------------------------------------------------------------

/** What to try when this kind keeps failing, in escalation order. */
export const fileContainsStallHints: readonly string[] = [
  "Read the target file once around where the fragment should sit; near misses name the fix.",
  "Compare the fragment against the file byte for byte; smart quotes and emphasis marks are the usual gap.",
  "If the file is a directory or has no content, the producing step failed — chase that step, not this criterion.",
  "If the fragment moved lines between attempts, switch to text-matches with source \"file\" and scope \"any\".",
  "After two fragment corrections, ask the user whether the file or the criterion is the one to change.",
];

/** Kinds that pair well with this one on the same step. */
export const fileContainsCompanions: readonly string[] = [
  "file-exists",
  "text-matches",
];

// ---------------------------------------------------------------------------
// Verify notes.
// ---------------------------------------------------------------------------

/** Invariants this verifier keeps. Each one is checked by the drill harness. */
export const fileContainsVerifyNotes: readonly string[] = [
  "Pure and deterministic: the verdict depends only on the compiled params, the ctx fs map, and the ctx now stamp.",
  "No host APIs: file content comes from the session fs snapshot, never from the machine's live disk.",
  "Scanning is capped at the first 40000 characters, so a runaway file cannot stretch a verify pass.",
  "Empty or invalid params verify unsatisfied with a named issue; nothing throws.",
  "Detail lines name the hit line number or the non-empty line count, clipped to the house detail budget.",
  "Hit windows are built from the same line list the verifier judged, so excerpts cannot disagree with verdicts.",
  "Near-miss listings fold case only for reports; the verdict itself never folds.",
];

// ---------------------------------------------------------------------------
// Kind spec.
// ---------------------------------------------------------------------------

/** The drive criterion kind for file fragments. */
export const fileContainsKind: DriveCriterionKind = {
  id: "file-contains" as CriterionKindValue,
  name: fileContainsName,
  purpose: fileContainsPurpose,
  note: fileContainsNote,
  paramSpec: fileContainsParamEntries.map((entry) => ({
    key: entry.key,
    required: entry.required,
    meaning: entry.meaning,
  })),
  compile: fileContainsVerifier,
  example: {
    goal: fileContainsExamples[0].goal,
    criterion: fileContainsExamples[0].criterion,
  },
};

// ---------------------------------------------------------------------------
// Diagnostics.
// ---------------------------------------------------------------------------

/** Deterministic diagnostics snapshot for the registry and the console. */
export function fileContainsDiagnostics(): {
  kind: string;
  name: string;
  params: number;
  requiredParams: number;
  maxScanChars: number;
  examples: number;
  ready: boolean;
} {
  return {
    kind: "file-contains",
    name: fileContainsName,
    params: fileContainsParamEntries.length,
    requiredParams: fileContainsParamEntries.filter((entry) => entry.required).length,
    maxScanChars: fileContainsMaxScanChars,
    examples: fileContainsExamples.length,
    ready: fileContainsParamEntries.some((entry) => entry.key === "path" && entry.required)
      && fileContainsParamEntries.some((entry) => entry.key === "text" && entry.required)
      && fileContainsExamples.length > 0,
  };
}
