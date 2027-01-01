/**
 * ----------------------------------------------------------------------------
 *
 * Acceptance criterion kind that pulls one number out of the session — command
 * output, file counts, or numbers inside a file — and judges it against a
 * target. Numbers make honest milestones.
 *
 */

import type { CriterionContext, CriterionKindValue, CriterionResult, DriveCriterionKind } from '../types';

// ---------------------------------------------------------------------------
// Prose.
// ---------------------------------------------------------------------------

/** Display name for this criterion kind. */
export const countReachesName: string = "Count Reaches";

/** What this kind verifies, in one sentence. */
export const countReachesPurpose: string = "Passes when one number pulled from the session — extracted counts, file lines, or numbers inside a file — reaches the target in the wanted direction.";

/** Operator note. */
export const countReachesNote: string = "The extraction rule is fixed: among all numbers found, the largest one is judged. Write the metric note so receipts say what that number means.";

/** Where verification looks first, in prose. */
export const countReachesVerifyOrder: string = "Resolve the source, extract the numbers, take the largest, then compare against the target in the wanted direction.";

/** How this kind usually mis-fires, in prose. */
export const countReachesFailureMode: string = "A file or transcript full of incidental numbers — ids, timestamps, percentages — poisons the largest-number rule. Feed this kind a source whose only numbers are the metric.";

/** How the loop should escalate against this kind, in prose. */
export const countReachesStallBehavior: string = "Counts move slowly and honestly. If the number stalls, change the method that produces it, not the target; lowering a target to pass is a false finish.";

/** Id note for criteria built from this kind. */
export const countReachesIdNote: string = "Criteria built from this kind get ids like c-count-reaches-8, one sequence per session.";

/** The criterion string form the builder parses for this kind. */
export const countReachesCriterionForm: string = "count-reaches :: <description> :: baseline=\"<num>\"; target=\"<num>\"; source=\"<last-command-numbers|file-numbers|file-lines>\"; path=\"<path>\"; direction=\"<at-least|at-most>\"; metricNote=\"<phrase>\"";

// ---------------------------------------------------------------------------
// Param catalog.
// ---------------------------------------------------------------------------

/** One param this kind reads, with its build-time meaning. */
export interface CountReachesParamEntry {
  readonly key: string;
  readonly required: boolean;
  readonly meaning: string;
  readonly defaultValue: string;
}

/** Params this kind reads. Params outside this catalog are rejected at build time. */
export const countReachesParamEntries: readonly CountReachesParamEntry[] = [
  {
    key: "baseline",
    required: true,
    meaning: "The count when the criterion was written, recorded for receipts and progress lines.",
    defaultValue: "",
  },
  {
    key: "target",
    required: true,
    meaning: "The number that satisfies the criterion, reached or stayed-under per direction.",
    defaultValue: "",
  },
  {
    key: "source",
    required: true,
    meaning: "Where the number comes from: \"last-command-numbers\", \"file-numbers\", or \"file-lines\".",
    defaultValue: "",
  },
  {
    key: "path",
    required: false,
    meaning: "The file path to read when source starts with \"file\"; required in that case, ignored otherwise.",
    defaultValue: "",
  },
  {
    key: "direction",
    required: false,
    meaning: "Which side of the target counts: \"at-least\" for growing metrics, \"at-most\" for shrinking ones.",
    defaultValue: "at-least",
  },
  {
    key: "metricNote",
    required: false,
    meaning: "One phrase naming what the number counts, carried into receipts and stall reports.",
    defaultValue: "",
  },
];

// ---------------------------------------------------------------------------
// Sources and directions.
// ---------------------------------------------------------------------------

/** One extraction source this kind reads. */
export interface CountReachesSourceEntry {
  readonly source: string;
  readonly meaning: string;
  readonly rule: string;
}

/** Extraction sources this kind understands, with their fixed rules. */
export const countReachesSources: readonly CountReachesSourceEntry[] = [
  {
    source: "last-command-numbers",
    meaning: "Numbers found in the last run's output lines.",
    rule: "Extract every integer or decimal, then judge the largest of them.",
  },
  {
    source: "file-numbers",
    meaning: "Numbers found inside one session file named by the path param.",
    rule: "Extract every integer or decimal from the content, then judge the largest.",
  },
  {
    source: "file-lines",
    meaning: "The non-empty line count of one session file named by the path param.",
    rule: "Count the lines that carry content after trimming; no number extraction.",
  },
];

/** Known source strings, in catalog order. */
export const countReachesKnownSources: readonly string[] =
  countReachesSources.map((entry) => entry.source);

/** One comparison direction this kind judges. */
export interface CountReachesDirectionEntry {
  readonly direction: string;
  readonly meaning: string;
}

/** Directions this kind understands, in the order they are documented. */
export const countReachesDirections: readonly CountReachesDirectionEntry[] = [
  { direction: "at-least", meaning: "The value must reach the target from below; growing metrics." },
  { direction: "at-most", meaning: "The value must sit at or under the target; shrinking metrics." },
];

/** Known direction strings, in catalog order. */
export const countReachesKnownDirections: readonly string[] =
  countReachesDirections.map((entry) => entry.direction);

/** Defaults applied when a param is absent. */
export const countReachesDefaults = {
  direction: "at-least",
} as const;

/** Detail lines are clipped to this many characters. */
export const countReachesMaxDetailLength: number = 280;

/** The most numbers one verify pass extracts, so a noisy corpus cannot stall it. */
export const countReachesMaxNumbers: number = 500;

/** Comparison tolerance for decimal targets. */
export const countReachesEpsilon: number = 1e-9;

// ---------------------------------------------------------------------------
// Pure helpers.
// ---------------------------------------------------------------------------

/** Quote a value for a detail line. */
function quote(value: string): string {
  return '"' + value + '"';
}

/** Clip a detail line to the house detail budget. */
export function countReachesClipDetail(detail: string): string {
  return detail.length <= countReachesMaxDetailLength
    ? detail
    : detail.slice(0, countReachesMaxDetailLength - 1) + "…";
}

/** Parse a threshold param. Returns null when the value is not a plain number. */
export function countReachesParseThreshold(raw: string | undefined): number | null {
  const trimmed = (raw ?? "").trim();
  if (trimmed.length === 0) return null;
  if (!/^[+-]?\d+(\.\d+)?$/.test(trimmed)) return null;
  const parsed = Number.parseFloat(trimmed);
  return Number.isNaN(parsed) ? null : parsed;
}

/** Parse the source param. Returns null when the value is not a known source. */
export function countReachesParseSource(raw: string | undefined): string | null {
  const candidate = (raw ?? "").trim().toLowerCase();
  return countReachesKnownSources.includes(candidate) ? candidate : null;
}

/** Parse the direction param. Returns null when the value is not a known direction. */
export function countReachesParseDirection(raw: string | undefined): string | null {
  const candidate = (raw ?? countReachesDefaults.direction).trim().toLowerCase();
  return countReachesKnownDirections.includes(candidate) ? candidate : null;
}

/** Extract integers and decimals from text, capped, in order of appearance. */
export function countReachesExtractNumbers(text: string): readonly number[] {
  const pattern = /-?\d+(?:\.\d+)?/g;
  const found: number[] = [];
  let match = pattern.exec(text);
  while (match !== null && found.length < countReachesMaxNumbers) {
    const parsed = Number.parseFloat(match[0]);
    if (!Number.isNaN(parsed)) found.push(parsed);
    match = pattern.exec(text);
  }
  return found;
}

/** The value this kind judges: the largest extracted number, or null. */
export function countReachesPickValue(numbers: readonly number[]): number | null {
  if (numbers.length === 0) return null;
  let largest = numbers[0];
  for (const candidate of numbers) {
    if (candidate > largest) largest = candidate;
  }
  return largest;
}

/** The non-empty line count of file content, trimming each line first. */
export function countReachesCountNonEmptyLines(content: string): number {
  let count = 0;
  for (const line of content.split("\n")) {
    if (line.trim().length > 0) count++;
  }
  return count;
}

/** Compare one value against a target under a direction, with tolerance. */
export function countReachesCompare(value: number, target: number, direction: string): boolean {
  if (direction === "at-most") return value <= target + countReachesEpsilon;
  return value >= target - countReachesEpsilon;
}

/** True when the source reads a file and therefore needs the path param. */
export function countReachesSourceNeedsPath(source: string): boolean {
  return source.startsWith("file");
}

// ---------------------------------------------------------------------------
// Verifier.
// ---------------------------------------------------------------------------

/** Unsatisfied result with the detail budget applied. */
function countReachesUnsatisfied(detail: string): CriterionResult {
  return { satisfied: false, detail: countReachesClipDetail(detail) };
}

/** Compile params into a verifier. Pure: same params, same verdicts, forever. */
export function countReachesVerifier(params: Readonly<Record<string, string>>): (ctx: CriterionContext) => CriterionResult {
  const baseline = countReachesParseThreshold(params.baseline);
  const target = countReachesParseThreshold(params.target);
  const source = countReachesParseSource(params.source);
  const path = (params.path ?? "").trim();
  const direction = countReachesParseDirection(params.direction);
  const metricNote = (params.metricNote ?? "").trim();

  return (ctx: CriterionContext): CriterionResult => {
    if (baseline === null) {
      return countReachesUnsatisfied("param \"baseline\" is " + quote(params.baseline ?? "") + "; use a plain number.");
    }
    if (target === null) {
      return countReachesUnsatisfied("param \"target\" is " + quote(params.target ?? "") + "; use a plain number.");
    }
    if (source === null) {
      return countReachesUnsatisfied("param \"source\" is " + quote(params.source ?? "") + "; known sources are " + countReachesKnownSources.join(", ") + ".");
    }
    if (direction === null) {
      return countReachesUnsatisfied("param \"direction\" is " + quote(params.direction ?? "") + "; known directions are " + countReachesKnownDirections.join(", ") + ".");
    }
    if (countReachesSourceNeedsPath(source) && path.length === 0) {
      return countReachesUnsatisfied("param \"path\" is required when source is " + quote(source) + "; name the file to read.");
    }
    const metric = metricNote.length > 0 ? "metric: " + metricNote : "metric unnamed in params";
    let value: number | null = null;
    let sourceLabel = "";
    if (source === "last-command-numbers") {
      const run = ctx.lastCommand;
      if (!run) {
        return countReachesUnsatisfied("no command has run in this session yet, so there is no output to extract " + source.replace("-numbers", " numbers") + " from.");
      }
      value = countReachesPickValue(countReachesExtractNumbers(run.out.join("\n")));
      sourceLabel = "last-command output";
    } else {
      const node = ctx.fs[path];
      if (!node) {
        return countReachesUnsatisfied(quote(path) + " is not in the session fs; produce it, then re-verify.");
      }
      if (node.kind === "dir") {
        return countReachesUnsatisfied(quote(path) + " is a directory; this source reads one file.");
      }
      const content = node.content;
      if (typeof content !== "string") {
        return countReachesUnsatisfied(quote(path) + " records no content to read.");
      }
      if (source === "file-lines") {
        value = countReachesCountNonEmptyLines(content);
        sourceLabel = "non-empty line count of " + quote(path);
      } else {
        value = countReachesPickValue(countReachesExtractNumbers(content));
        sourceLabel = "numbers inside " + quote(path);
      }
    }
    if (value === null) {
      return countReachesUnsatisfied("no numbers were found in " + sourceLabel + "; " + metric + ".");
    }
    if (!countReachesCompare(value, target, direction)) {
      const shape = direction === "at-most"
        ? "count " + String(value) + " still sits above target " + String(target)
        : "count " + String(value) + " has not reached target " + String(target);
      return countReachesUnsatisfied(shape + " (baseline " + String(baseline) + "); " + metric + ".");
    }
    return {
      satisfied: true,
      detail: "count " + String(value) + " meets target " + String(target) + " (" + direction +
        ", baseline " + String(baseline) + ") from " + sourceLabel + " — satisfied; " + metric + ".",
    };
  };
}

// ---------------------------------------------------------------------------
// Describe.
// ---------------------------------------------------------------------------

/** Render the params as one human line, for receipts and the console. */
export function countReachesDescribe(params: Readonly<Record<string, string>>): string {
  const target = countReachesParseThreshold(params.target);
  const baseline = countReachesParseThreshold(params.baseline);
  const source = countReachesParseSource(params.source);
  const direction = countReachesParseDirection(params.direction);
  const metricNote = (params.metricNote ?? "").trim();
  if (target === null || baseline === null || source === null || direction === null) {
    return "count-reaches criterion with an unreadable baseline, target, source, or direction param; it can never pass.";
  }
  const metric = metricNote.length > 0 ? " (" + metricNote + ")" : "";
  return "succeeds when the count from " + source + " goes " + direction + " " + String(target) +
    ", from baseline " + String(baseline) + metric;
}

// ---------------------------------------------------------------------------
// Param warnings.
// ---------------------------------------------------------------------------

/** Build-time advisories for suspicious but legal params. Deterministic. */
export function countReachesParamWarnings(params: Readonly<Record<string, string>>): readonly string[] {
  const warnings: string[] = [];
  const baseline = countReachesParseThreshold(params.baseline);
  const target = countReachesParseThreshold(params.target);
  const source = countReachesParseSource(params.source);
  const direction = countReachesParseDirection(params.direction);
  if (baseline !== null && target !== null && direction === "at-least" && target <= baseline) {
    warnings.push("target " + String(target) + " does not exceed baseline " + String(baseline) + "; an at-least criterion may pass before any work happens.");
  }
  if (baseline !== null && target !== null && direction === "at-most" && target >= baseline) {
    warnings.push("target " + String(target) + " does not sit under baseline " + String(baseline) + "; an at-most criterion may pass before any work happens.");
  }
  if (source !== null && countReachesSourceNeedsPath(source) && (params.path ?? "").trim().length === 0) {
    warnings.push("source " + quote(source) + " needs a path param; the verifier will fail on the missing param.");
  }
  if ((params.metricNote ?? "").trim().length === 0) {
    warnings.push("no metricNote given; receipts will say the metric is unnamed, which reads poorly on a milestone.");
  }
  return warnings;
}

// ---------------------------------------------------------------------------
// Worked examples.
// ---------------------------------------------------------------------------

/** One worked example: the goal, the criterion string, and why it verifies. */
export interface CountReachesExample {
  readonly goal: string;
  readonly criterion: string;
  readonly why: string;
}

/** Worked examples used by the console, the goal packs, and the drill harness. */
export const countReachesExamples: readonly CountReachesExample[] = [
  {
    goal: "Grow the passing test count until the port lands.",
    criterion: "count-reaches :: passing tests reach the port bar :: baseline=\"41\"; target=\"52\"; source=\"last-command-numbers\"; direction=\"at-least\"; metricNote=\"passing tests\"",
    why: "The suite prints one honest number; the largest extracted value is exactly that count.",
  },
  {
    goal: "Drive the TODO count in the plan file down to zero.",
    criterion: "count-reaches :: the plan carries no TODO markers :: baseline=\"17\"; target=\"0\"; source=\"file-numbers\"; path=\"plans/migration.md\"; direction=\"at-most\"; metricNote=\"TODO markers\"",
    why: "Shrinking metrics need at-most direction; at-least would pass on day one.",
  },
  {
    goal: "Write the report until it carries the agreed length.",
    criterion: "count-reaches :: the report carries the agreed bulk :: baseline=\"120\"; target=\"600\"; source=\"file-lines\"; path=\"reports/audit.md\"; direction=\"at-least\"; metricNote=\"non-empty lines\"",
    why: "Length is a line count; the file-lines source measures it without any number hunting.",
  },
];

// ---------------------------------------------------------------------------
// Stall hints.
// ---------------------------------------------------------------------------

/** What to try when this kind keeps failing, in escalation order. */
export const countReachesStallHints: readonly string[] = [
  "Print the source once; stray numbers — ids, timestamps, sizes — can outrun the metric and freeze the verdict.",
  "If the source is a file with incidental numbers, move the metric to a command that prints only the count.",
  "Check the direction first when a criterion passes on arrival; at-least on a shrinking metric is the classic mix-up.",
  "Change the method that produces the count, never the target; a lowered target is a false finish.",
  "After three attempts with no movement, report the number and ask the user whether the target still fits.",
];

/** Kinds that pair well with this one on the same step. */
export const countReachesCompanions: readonly string[] = [
  "command-succeeds",
  "file-exists",
];

// ---------------------------------------------------------------------------
// Verify notes.
// ---------------------------------------------------------------------------

/** Invariants this verifier keeps. Each one is checked by the drill harness. */
export const countReachesVerifyNotes: readonly string[] = [
  "Pure and deterministic: the verdict depends only on the compiled params and the ctx transcript or fs corpus.",
  "Extraction is capped at 500 numbers, so a noisy corpus cannot stretch a verify pass.",
  "Comparison uses a fixed tolerance, so decimal targets behave the same on every platform.",
  "Empty or invalid params verify unsatisfied with a named issue; nothing throws.",
  "Detail lines carry the value, target, baseline, direction, and metric, clipped to the house detail budget.",
];

// ---------------------------------------------------------------------------
// Kind spec.
// ---------------------------------------------------------------------------

/** The drive criterion kind for numeric milestones. */
export const countReachesKind: DriveCriterionKind = {
  id: "count-reaches" as CriterionKindValue,
  name: countReachesName,
  purpose: countReachesPurpose,
  note: countReachesNote,
  paramSpec: countReachesParamEntries.map((entry) => ({
    key: entry.key,
    required: entry.required,
    meaning: entry.meaning,
  })),
  compile: countReachesVerifier,
  example: {
    goal: countReachesExamples[0].goal,
    criterion: countReachesExamples[0].criterion,
  },
};

// ---------------------------------------------------------------------------
// Diagnostics.
// ---------------------------------------------------------------------------

/** Deterministic diagnostics snapshot for the registry and the console. */
export function countReachesDiagnostics(): {
  kind: string;
  name: string;
  params: number;
  requiredParams: number;
  sources: number;
  directions: number;
  maxNumbers: number;
  examples: number;
  ready: boolean;
} {
  return {
    kind: "count-reaches",
    name: countReachesName,
    params: countReachesParamEntries.length,
    requiredParams: countReachesParamEntries.filter((entry) => entry.required).length,
    sources: countReachesSources.length,
    directions: countReachesDirections.length,
    maxNumbers: countReachesMaxNumbers,
    examples: countReachesExamples.length,
    ready: countReachesKnownSources.includes("last-command-numbers")
      && countReachesKnownSources.includes("file-lines")
      && countReachesKnownDirections.includes(countReachesDefaults.direction)
      && countReachesExamples.length > 0,
  };
}
