/**
 * ----------------------------------------------------------------------------
 *
 * Acceptance criterion kind that scans the last command's captured output for
 * a fragment, anywhere in the transcript or on one named line. Words on the
 * record, not promises about them.
 *
 */

import type { CriterionContext, CriterionKindValue, CriterionResult, DriveCriterionKind } from '../types';

// ---------------------------------------------------------------------------
// Prose.
// ---------------------------------------------------------------------------

/** Display name for this criterion kind. */
export const outputContainsName: string = "Output Contains";

/** What this kind verifies, in one sentence. */
export const outputContainsPurpose: string = "Passes when the last command's captured output contains a fragment, either on any line or on one named line.";

/** Operator note. */
export const outputContainsNote: string = "Matching is a plain substring test on whole lines; there is no pattern language here on purpose.";

/** Where verification looks first, in prose. */
export const outputContainsVerifyOrder: string = "Session last-command output only. The exit code is ignored here; the command-succeeds kind owns it.";

/** How this kind usually mis-fires, in prose. */
export const outputContainsFailureMode: string = "A fragment that spells itself differently per run — timings, paths, counters — never matches. Match the stable part of the line, or move the check to count-reaches when a number is the real subject.";

/** How the loop should escalate against this kind, in prose. */
export const outputContainsStallBehavior: string = "Repeated misses mean the wrong fragment or the wrong command. Re-read the actual output once, adjust the fragment, and re-verify; do not widen the match blindly.";

/** Id note for criteria built from this kind. */
export const outputContainsIdNote: string = "Criteria built from this kind get ids like c-output-contains-5, one sequence per session.";

/** The criterion string form the builder parses for this kind. */
export const outputContainsCriterionForm: string = "output-contains :: <description> :: text=\"<fragment>\"; where=\"<any|line-N>\"";

/** Case note: why this kind never folds case. */
export const outputContainsCaseNote: string = "Matching is case-sensitive on purpose: tools shout headers in caps and flags in lower, and a folded match would blur the difference between an error and a banner.";

// ---------------------------------------------------------------------------
// Param catalog.
// ---------------------------------------------------------------------------

/** One param this kind reads, with its build-time meaning. */
export interface OutputContainsParamEntry {
  readonly key: string;
  readonly required: boolean;
  readonly meaning: string;
  readonly defaultValue: string;
}

/** Params this kind reads. Params outside this catalog are rejected at build time. */
export const outputContainsParamEntries: readonly OutputContainsParamEntry[] = [
  {
    key: "text",
    required: true,
    meaning: "The fragment to find, as a single-line substring compared case-sensitively.",
    defaultValue: "",
  },
  {
    key: "where",
    required: false,
    meaning: "Where the fragment must appear: \"any\" line, or \"line-N\" (1-based) for one named line.",
    defaultValue: "any",
  },
];

// ---------------------------------------------------------------------------
// Where forms.
// ---------------------------------------------------------------------------

/** One form the where param may take. */
export interface OutputContainsWhereFormEntry {
  readonly form: string;
  readonly meaning: string;
}

/** Where forms this kind understands, in the order they are documented. */
export const outputContainsWhereForms: readonly OutputContainsWhereFormEntry[] = [
  { form: "any", meaning: "The fragment appears on at least one line of the captured output." },
  { form: "line-N", meaning: "The fragment appears on line N of the captured output, counted from 1." },
];

/** The where value used when the param is absent. */
export const outputContainsDefaultWhere: string = "any";

/** The highest line index a line-N form may name, so a typo cannot scan forever. */
export const outputContainsMaxLineIndex: number = 10000;

/** The most output lines one verify pass scans, in order, from the top. */
export const outputContainsMaxScanLines: number = 500;

/** Size note: what the line cap means for long runs. */
export const outputContainsSizeNote: string = "Long runs are read from the top up to the scan cap; tools that matter print their verdicts early, and a run that buries them past line " + String(outputContainsMaxScanLines) + " should be re-run with a filter.";

/** Defaults applied when a param is absent. */
export const outputContainsDefaults = {
  where: outputContainsDefaultWhere,
} as const;

/** Detail lines are clipped to this many characters. */
export const outputContainsMaxDetailLength: number = 280;

// ---------------------------------------------------------------------------
// Pure helpers.
// ---------------------------------------------------------------------------

/** Quote a value for a detail line. */
function quote(value: string): string {
  return '"' + value + '"';
}

/** Clip a detail line to the house detail budget. */
export function outputContainsClipDetail(detail: string): string {
  return detail.length <= outputContainsMaxDetailLength
    ? detail
    : detail.slice(0, outputContainsMaxDetailLength - 1) + "…";
}

/** Parsed where param: any line, or one named line. */
export type OutputContainsWhere = { readonly mode: "any" } | { readonly mode: "line"; readonly line: number };

/** Parse the where param. Returns null when the value is not a known form. */
export function outputContainsParseWhere(raw: string | undefined): OutputContainsWhere | null {
  const candidate = (raw ?? outputContainsDefaults.where).trim().toLowerCase();
  if (candidate === "any") return { mode: "any" };
  const match = /^line-(\d+)$/.exec(candidate);
  if (!match) return null;
  const line = Number.parseInt(match[1], 10);
  if (Number.isNaN(line) || line < 1 || line > outputContainsMaxLineIndex) return null;
  return { mode: "line", line };
}

/** Render a parsed where param back into its param string form. */
export function outputContainsFormatWhere(where: OutputContainsWhere): string {
  return where.mode === "any" ? "any" : "line-" + String(where.line);
}

/** Count the lines a run produced. Empty runs count as zero lines. */
export function outputContainsCountLines(out: readonly string[]): number {
  return out.length;
}

/** Read one 1-based line from a run's output, or null when the run is shorter. */
export function outputContainsLineAt(out: readonly string[], line: number): string | null {
  if (line < 1 || line > out.length) return null;
  const candidate = out[line - 1];
  return typeof candidate === "string" ? candidate : null;
}

/** The substring test this kind applies to every candidate line. */
export function outputContainsFragment(line: string, text: string): boolean {
  return line.includes(text);
}

/** True when the text param spans lines, which this kind refuses to match. */
export function outputContainsIsMultiline(text: string): boolean {
  return text.includes("\n") || text.includes("\r");
}

/** Every 1-based line holding the fragment, capped, in scan order. */
export function outputContainsAllLinesWith(out: readonly string[], text: string): readonly number[] {
  const hits: number[] = [];
  const limit = Math.min(out.length, outputContainsMaxScanLines);
  for (let index = 0; index < limit; index++) {
    const line = out[index] ?? "";
    if (line.includes(text) && hits.length < outputContainsMaxScanLines) {
      hits.push(index + 1);
    }
  }
  return hits;
}

/** Output stats for a detail line: lines, non-empty lines, blank lines. */
export interface OutputContainsOutputStats {
  readonly lines: number;
  readonly nonEmptyLines: number;
  readonly blankLines: number;
}

/** Compute the stats for one run's output. Pure. */
export function outputContainsOutputStats(out: readonly string[]): OutputContainsOutputStats {
  let blank = 0;
  for (const line of out) {
    if (line.trim().length === 0) blank++;
  }
  return { lines: out.length, nonEmptyLines: out.length - blank, blankLines: blank };
}

/** The shape of a fragment, for build-time advisories. */
export type OutputContainsFragmentShape = "literal" | "numeric" | "short" | "empty";

/** Classify a fragment's shape. Pure. */
export function outputContainsFragmentShape(text: string): OutputContainsFragmentShape {
  const trimmed = text.trim();
  if (trimmed.length === 0) return "empty";
  if (trimmed.length < 3) return "short";
  if (/\d{2,}/.test(trimmed)) return "numeric";
  return "literal";
}

/** A hit line with its neighbors, for receipts that show context. */
export interface OutputContainsHitWindow {
  readonly hitLine: number;
  readonly before: readonly string[];
  readonly hit: string;
  readonly after: readonly string[];
}

/** Build the context window around one hit line, 1-based, pure. */
export function outputContainsHitWindow(out: readonly string[], hitLine: number, radius: number): OutputContainsHitWindow | null {
  if (hitLine < 1 || hitLine > out.length) return null;
  const safeRadius = Math.max(0, Math.trunc(radius));
  const before: string[] = [];
  const after: string[] = [];
  for (let index = Math.max(0, hitLine - 1 - safeRadius); index < hitLine - 1; index++) {
    before.push(out[index] ?? "");
  }
  for (let index = hitLine; index < Math.min(out.length, hitLine - 1 + safeRadius + 1); index++) {
    after.push(out[index] ?? "");
  }
  return { hitLine, before, hit: out[hitLine - 1] ?? "", after };
}

/** Render a hit window as receipt lines, clipped, with the hit marked. */
export function outputContainsExcerpt(window: OutputContainsHitWindow): readonly string[] {
  const lines: string[] = [];
  for (const line of window.before) lines.push("  " + line);
  lines.push("> " + window.hit);
  for (const line of window.after) lines.push("  " + line);
  return lines.slice(0, 7);
}

// ---------------------------------------------------------------------------
// Verifier.
// ---------------------------------------------------------------------------

/** Unsatisfied result with the detail budget applied. */
function outputContainsUnsatisfied(detail: string): CriterionResult {
  return { satisfied: false, detail: outputContainsClipDetail(detail) };
}

/** Compile params into a verifier. Pure: same params, same verdicts, forever. */
export function outputContainsVerifier(params: Readonly<Record<string, string>>): (ctx: CriterionContext) => CriterionResult {
  const text = (params.text ?? "").trim();
  const where = outputContainsParseWhere(params.where);

  return (ctx: CriterionContext): CriterionResult => {
    if (text.length === 0) {
      return outputContainsUnsatisfied("param \"text\" is missing or empty; there is nothing to look for.");
    }
    if (outputContainsIsMultiline(params.text ?? "")) {
      return outputContainsUnsatisfied("param \"text\" spans lines; match the one line that matters, or split the check in two.");
    }
    if (where === null) {
      return outputContainsUnsatisfied("param \"where\" is " + quote(params.where ?? "") + "; known forms are " + outputContainsWhereForms.map((entry) => entry.form).join(", ") + ".");
    }
    const run = ctx.lastCommand;
    if (!run) {
      return outputContainsUnsatisfied("no command has run in this session yet; the output this kind reads comes from the transcript.");
    }
    const total = outputContainsCountLines(run.out);
    if (total === 0) {
      return outputContainsUnsatisfied(quote(run.command) + " produced no output, so " + quote(text) + " cannot appear.");
    }
    if (where.mode === "line") {
      if (where.line > total) {
        return outputContainsUnsatisfied("line " + String(where.line) + " was requested, but the run produced " + String(total) + " lines.");
      }
      const lineText = outputContainsLineAt(run.out, where.line) ?? "";
      if (!outputContainsFragment(lineText, text)) {
        return outputContainsUnsatisfied("line " + String(where.line) + " reads " + quote(outputContainsClipDetail(lineText)) + ", which does not contain " + quote(text) + ".");
      }
      return {
        satisfied: true,
        detail: quote(text) + " appears on line " + String(where.line) + " of " + String(total) + " — satisfied.",
      };
    }
    const scanLimit = Math.min(total, outputContainsMaxScanLines);
    const hits = outputContainsAllLinesWith(run.out, text);
    if (hits.length > 0) {
      const repeatNote = hits.length > 1 ? " (first of " + String(hits.length) + ")" : "";
      return {
        satisfied: true,
        detail: quote(text) + " appears on line " + String(hits[0]) + " of " + String(total) + repeatNote + " — satisfied.",
      };
    }
    const clipped = total > scanLimit ? " (scanned the first " + String(scanLimit) + ")" : "";
    const stats = outputContainsOutputStats(run.out);
    return outputContainsUnsatisfied(
      "no line of " + quote(run.command) + "'s output" + clipped + " contains " + quote(text) +
      " (" + String(stats.nonEmptyLines) + " non-empty of " + String(stats.lines) + " lines)."
    );
  };
}

// ---------------------------------------------------------------------------
// Describe.
// ---------------------------------------------------------------------------

/** Render the params as one human line, for receipts and the console. */
export function outputContainsDescribe(params: Readonly<Record<string, string>>): string {
  const text = (params.text ?? "").trim();
  const where = outputContainsParseWhere(params.where);
  if (text.length === 0) {
    return "output-contains criterion with no text param; it can never pass.";
  }
  if (where === null) {
    return "output-contains criterion with an unreadable where param; it can never pass.";
  }
  const whereText = where.mode === "any" ? "somewhere in the output" : "on line " + String(where.line);
  return "succeeds when the last run's output shows " + quote(text) + " " + whereText;
}

// ---------------------------------------------------------------------------
// Param warnings.
// ---------------------------------------------------------------------------

/** Build-time advisories for suspicious but legal params. Deterministic. */
export function outputContainsParamWarnings(params: Readonly<Record<string, string>>): readonly string[] {
  const warnings: string[] = [];
  const text = (params.text ?? "").trim();
  const where = outputContainsParseWhere(params.where);
  const shape = outputContainsFragmentShape(text);
  if (shape === "short") {
    warnings.push("a very short fragment matches unrelated lines; prefer the smallest stable phrase that proves the point.");
  }
  if (shape === "numeric") {
    warnings.push("the fragment embeds multi-digit numbers that may change between runs; consider count-reaches instead.");
  }
  if (where !== null && where.mode === "line" && where.line > outputContainsMaxScanLines) {
    warnings.push("the named line sits past the scan cap; keep named lines inside the first " + String(outputContainsMaxScanLines) + ".");
  }
  return warnings;
}

// ---------------------------------------------------------------------------
// Worked examples.
// ---------------------------------------------------------------------------

/** One worked example: the goal, the criterion string, and why it verifies. */
export interface OutputContainsExample {
  readonly goal: string;
  readonly criterion: string;
  readonly why: string;
}

/** Worked examples used by the console, the goal packs, and the drill harness. */
export const outputContainsExamples: readonly OutputContainsExample[] = [
  {
    goal: "Confirm the production build finished rather than merely exited.",
    criterion: "output-contains :: the build banner names its target :: text=\"Build complete for target web\"",
    why: "Exit codes say a run ended; the banner says the run built the thing the goal named.",
  },
  {
    goal: "Check that a generated manifest names the requested version on its header line.",
    criterion: "output-contains :: the manifest header carries the version :: text=\"version 2.4.0\"; where=\"line-1\"",
    why: "Pinning the line stops a version string buried in a changelog line from passing the check.",
  },
  {
    goal: "Confirm the doctor run reached the final summary section.",
    criterion: "output-contains :: the doctor report reaches its summary :: text=\"All checks reported.\"",
    why: "A truncated run exits zero but never prints the summary, and this fragment only exists at the end.",
  },
  {
    goal: "Verify the publish step named the registry it pushed to.",
    criterion: "output-contains :: the publish run names its registry :: text=\"published to registry local\"",
    why: "Publishing to the wrong registry is the classic silent failure; the transcript is the receipt.",
  },
];

// ---------------------------------------------------------------------------
// Stall hints.
// ---------------------------------------------------------------------------

/** What to try when this kind keeps failing, in escalation order. */
export const outputContainsStallHints: readonly string[] = [
  "Print the actual output once and look for a near miss; casing and punctuation are the usual gap.",
  "If the run produced fewer lines than the named where line, the command ended early — investigate the cause, not the criterion.",
  "If the fragment names a number, switch the check to count-reaches so the number itself is judged.",
  "If the fragment only appears in a tool's verbose mode, add the flag in the command instead of loosening the fragment.",
  "After two fragment rewrites, ask the user whether the check is aiming at the right line of evidence.",
];

/** Kinds that pair well with this one on the same step. */
export const outputContainsCompanions: readonly string[] = [
  "command-succeeds",
  "count-reaches",
];

// ---------------------------------------------------------------------------
// Verify notes.
// ---------------------------------------------------------------------------

/** Invariants this verifier keeps. Each one is checked by the drill harness. */
export const outputContainsVerifyNotes: readonly string[] = [
  "Pure and deterministic: the verdict depends only on the compiled params and the ctx last-command output.",
  "No pattern language: a substring test on whole lines, so the same input always yields the same verdict.",
  "Scanning is capped, so a runaway transcript cannot stretch a verify pass.",
  "Empty or invalid params verify unsatisfied with a named issue; nothing throws.",
  "Detail lines quote the miss or the hit line, clipped to the house detail budget.",
  "Hit windows are built from the same output the verifier scanned, so excerpts cannot disagree with verdicts.",
];

// ---------------------------------------------------------------------------
// Kind spec.
// ---------------------------------------------------------------------------

/** The drive criterion kind for output fragments. */
export const outputContainsKind: DriveCriterionKind = {
  id: "output-contains" as CriterionKindValue,
  name: outputContainsName,
  purpose: outputContainsPurpose,
  note: outputContainsNote,
  paramSpec: outputContainsParamEntries.map((entry) => ({
    key: entry.key,
    required: entry.required,
    meaning: entry.meaning,
  })),
  compile: outputContainsVerifier,
  example: {
    goal: outputContainsExamples[0].goal,
    criterion: outputContainsExamples[0].criterion,
  },
};

// ---------------------------------------------------------------------------
// Diagnostics.
// ---------------------------------------------------------------------------

/** Deterministic diagnostics snapshot for the registry and the console. */
export function outputContainsDiagnostics(): {
  kind: string;
  name: string;
  params: number;
  requiredParams: number;
  whereForms: number;
  maxScanLines: number;
  maxLineIndex: number;
  examples: number;
  ready: boolean;
} {
  return {
    kind: "output-contains",
    name: outputContainsName,
    params: outputContainsParamEntries.length,
    requiredParams: outputContainsParamEntries.filter((entry) => entry.required).length,
    whereForms: outputContainsWhereForms.length,
    maxScanLines: outputContainsMaxScanLines,
    maxLineIndex: outputContainsMaxLineIndex,
    examples: outputContainsExamples.length,
    ready: outputContainsParamEntries.some((entry) => entry.key === "text" && entry.required)
      && outputContainsParseWhere(outputContainsDefaults.where) !== null
      && outputContainsExamples.length > 0,
  };
}
