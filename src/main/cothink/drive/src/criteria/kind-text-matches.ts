/**
 * ----------------------------------------------------------------------------
 *
 * Acceptance criterion kind that judges a whole corpus — the last command's
 * output or one session file — against a fragment, with any/all scope and an
 * optional case fold. One fragment against many lines.
 *
 */

import type { CriterionContext, CriterionKindValue, CriterionResult, DriveCriterionKind } from '../types';

// ---------------------------------------------------------------------------
// Prose.
// ---------------------------------------------------------------------------

/** Display name for this criterion kind. */
export const textMatchesName: string = "Text Matches";

/** What this kind verifies, in one sentence. */
export const textMatchesPurpose: string = "Passes when a fragment appears across a whole corpus — last command output or one session file — under any or all scope.";

/** Operator note. */
export const textMatchesNote: string = "Scope is the point: any proves presence once, all proves a uniform shape across every line. Pick the one that would actually convince you.";

/** Where verification looks first, in prose. */
export const textMatchesVerifyOrder: string = "Resolve the source corpus first — session transcript or session file — then apply the case fold, then judge scope line by line.";

/** How this kind usually mis-fires, in prose. */
export const textMatchesFailureMode: string = "Scope all is the usual mistake: one stray banner line breaks an otherwise uniform log. Reserve scope all for corpora the step fully controls.";

/** How the loop should escalate against this kind, in prose. */
export const textMatchesStallBehavior: string = "A persistent partial match means the corpus is bigger than the fragment's reach. Narrow the source, or state the count instead and move to count-reaches.";

/** Id note for criteria built from this kind. */
export const textMatchesIdNote: string = "Criteria built from this kind get ids like c-text-matches-7, one sequence per session.";

/** The criterion string form the builder parses for this kind. */
export const textMatchesCriterionForm: string = "text-matches :: <description> :: text=\"<fragment>\"; source=\"<last-command|file>\"; path=\"<path>\"; scope=\"<any|all>\"; casefold=\"<true|false>\"";

/** Fold note: what casefold does and does not forgive. */
export const textMatchesFoldNote: string = "Casefold lowercases both sides before matching; it forgives letter case and nothing else, so punctuation and spacing still have to agree.";

// ---------------------------------------------------------------------------
// Param catalog.
// ---------------------------------------------------------------------------

/** One param this kind reads, with its build-time meaning. */
export interface TextMatchesParamEntry {
  readonly key: string;
  readonly required: boolean;
  readonly meaning: string;
  readonly defaultValue: string;
}

/** Params this kind reads. Params outside this catalog are rejected at build time. */
export const textMatchesParamEntries: readonly TextMatchesParamEntry[] = [
  {
    key: "text",
    required: true,
    meaning: "The fragment to find, as a single-line substring.",
    defaultValue: "",
  },
  {
    key: "source",
    required: true,
    meaning: "Where the corpus comes from: \"last-command\" output or one \"file\" in the session fs.",
    defaultValue: "",
  },
  {
    key: "path",
    required: false,
    meaning: "The file path to read when source is \"file\"; required in that case, ignored otherwise.",
    defaultValue: "",
  },
  {
    key: "scope",
    required: false,
    meaning: "How much of the corpus must carry the fragment: \"any\" line, or \"all\" non-empty lines.",
    defaultValue: "any",
  },
  {
    key: "casefold",
    required: false,
    meaning: "Whether matching ignores letter case: \"true\" or \"false\".",
    defaultValue: "false",
  },
];

// ---------------------------------------------------------------------------
// Sources, scopes, folds.
// ---------------------------------------------------------------------------

/** One corpus source this kind reads. */
export interface TextMatchesSourceEntry {
  readonly source: string;
  readonly meaning: string;
}

/** Corpus sources this kind understands, in the order they are documented. */
export const textMatchesSources: readonly TextMatchesSourceEntry[] = [
  { source: "last-command", meaning: "The transcript lines the last run produced. Empty when nothing has run yet." },
  { source: "file", meaning: "The content of one file in the session fs, named by the path param." },
];

/** One scope this kind judges. */
export interface TextMatchesScopeEntry {
  readonly scope: string;
  readonly meaning: string;
}

/** Scopes this kind understands, in the order they are documented. */
export const textMatchesScopes: readonly TextMatchesScopeEntry[] = [
  { scope: "any", meaning: "At least one non-empty line carries the fragment." },
  { scope: "all", meaning: "Every non-empty line carries the fragment; zero lines fail." },
];

/** Known source strings, in catalog order. */
export const textMatchesKnownSources: readonly string[] =
  textMatchesSources.map((entry) => entry.source);

/** Known scope strings, in catalog order. */
export const textMatchesKnownScopes: readonly string[] =
  textMatchesScopes.map((entry) => entry.scope);

/** Defaults applied when a param is absent. */
export const textMatchesDefaults = {
  scope: "any",
  casefold: "false",
} as const;

/** Detail lines are clipped to this many characters. */
export const textMatchesMaxDetailLength: number = 280;

/** The most corpus lines one verify pass reads, from the top. */
export const textMatchesMaxScanLines: number = 800;

// ---------------------------------------------------------------------------
// Pure helpers.
// ---------------------------------------------------------------------------

/** Quote a value for a detail line. */
function quote(value: string): string {
  return '"' + value + '"';
}

/** Clip a detail line to the house detail budget. */
export function textMatchesClipDetail(detail: string): string {
  return detail.length <= textMatchesMaxDetailLength
    ? detail
    : detail.slice(0, textMatchesMaxDetailLength - 1) + "…";
}

/** Parse the source param. Returns null when the value is not a known source. */
export function textMatchesParseSource(raw: string | undefined): string | null {
  const candidate = (raw ?? "").trim().toLowerCase();
  return textMatchesKnownSources.includes(candidate) ? candidate : null;
}

/** Parse the scope param. Returns null when the value is not a known scope. */
export function textMatchesParseScope(raw: string | undefined): string | null {
  const candidate = (raw ?? textMatchesDefaults.scope).trim().toLowerCase();
  return textMatchesKnownScopes.includes(candidate) ? candidate : null;
}

/** Parse the casefold param. Returns null when the value is not a known boolean word. */
export function textMatchesParseCasefold(raw: string | undefined): boolean | null {
  const candidate = (raw ?? textMatchesDefaults.casefold).trim().toLowerCase();
  if (candidate === "true" || candidate === "yes" || candidate === "1") return true;
  if (candidate === "false" || candidate === "no" || candidate === "0") return false;
  return null;
}

/** Apply the case fold to one piece of text, or leave it alone. */
export function textMatchesApplyFold(text: string, casefold: boolean): string {
  return casefold ? text.toLowerCase() : text;
}

/** True when the text param spans lines, which this kind refuses to match. */
export function textMatchesIsMultiline(text: string): boolean {
  return text.includes("\n") || text.includes("\r");
}

/** Resolved corpus: either a bounded line list or a named issue. */
export type TextMatchesCorpus = { readonly ok: true; readonly lines: readonly string[]; readonly clipped: boolean };

/** Resolve the source param into corpus lines. Pure; reads ctx only. */
export function textMatchesResolveCorpus(ctx: CriterionContext, source: string, path: string): TextMatchesCorpus | { readonly ok: false; readonly issue: string } {
  if (source === "last-command") {
    const run = ctx.lastCommand;
    if (!run) return { ok: false, issue: "no command has run in this session yet, so there is no transcript corpus." };
    const lines = run.out.slice(0, textMatchesMaxScanLines);
    return { ok: true, lines, clipped: run.out.length > textMatchesMaxScanLines };
  }
  if (path.length === 0) {
    return { ok: false, issue: "param \"path\" is required when source is \"file\"; name the file to read." };
  }
  const node = ctx.fs[path];
  if (!node) return { ok: false, issue: quote(path) + " is not in the session fs; produce it, then re-verify." };
  if (node.kind === "dir") return { ok: false, issue: quote(path) + " is a directory; the corpus must be one file." };
  const content = node.content;
  if (typeof content !== "string") return { ok: false, issue: quote(path) + " records no content to read." };
  const allLines = content.split("\n");
  const lines = allLines.slice(0, textMatchesMaxScanLines);
  return { ok: true, lines, clipped: allLines.length > textMatchesMaxScanLines };
}

/** Judge one corpus under a scope. Counts are over non-empty lines only. */
export function textMatchesJudge(lines: readonly string[], text: string, scope: string): { readonly hit: boolean; readonly hitLines: number; readonly firstHitLine: number; readonly nonEmpty: number } {
  let nonEmpty = 0;
  let hitLines = 0;
  let firstHitLine = 0;
  for (let index = 0; index < lines.length; index++) {
    const line = (lines[index] ?? "").trim();
    if (line.length === 0) continue;
    nonEmpty++;
    if (line.includes(text)) {
      hitLines++;
      if (firstHitLine === 0) firstHitLine = index + 1;
    }
  }
  const hit = scope === "all" ? nonEmpty > 0 && hitLines === nonEmpty : hitLines > 0;
  return { hit, hitLines, firstHitLine, nonEmpty };
}

/** Corpus stats for detail lines: total lines, non-empty, blank. */
export interface TextMatchesCorpusStats {
  readonly totalLines: number;
  readonly nonEmptyLines: number;
  readonly blankLines: number;
}

/** Compute the stats for one corpus. Pure. */
export function textMatchesCorpusStats(lines: readonly string[]): TextMatchesCorpusStats {
  let blank = 0;
  for (const line of lines) {
    if (line.trim().length === 0) blank++;
  }
  return { totalLines: lines.length, nonEmptyLines: lines.length - blank, blankLines: blank };
}

// ---------------------------------------------------------------------------
// Verifier.
// ---------------------------------------------------------------------------

/** Unsatisfied result with the detail budget applied. */
function textMatchesUnsatisfied(detail: string): CriterionResult {
  return { satisfied: false, detail: textMatchesClipDetail(detail) };
}

/** Compile params into a verifier. Pure: same params, same verdicts, forever. */
export function textMatchesVerifier(params: Readonly<Record<string, string>>): (ctx: CriterionContext) => CriterionResult {
  const text = params.text ?? "";
  const source = textMatchesParseSource(params.source);
  const path = (params.path ?? "").trim();
  const scope = textMatchesParseScope(params.scope);
  const casefold = textMatchesParseCasefold(params.casefold);

  return (ctx: CriterionContext): CriterionResult => {
    if (text.trim().length === 0) {
      return textMatchesUnsatisfied("param \"text\" is missing or empty; there is nothing to look for.");
    }
    if (textMatchesIsMultiline(text)) {
      return textMatchesUnsatisfied("param \"text\" spans lines; match the one line that matters, or split the check in two.");
    }
    if (source === null) {
      return textMatchesUnsatisfied("param \"source\" is " + quote(params.source ?? "") + "; known sources are " + textMatchesKnownSources.join(", ") + ".");
    }
    if (scope === null) {
      return textMatchesUnsatisfied("param \"scope\" is " + quote(params.scope ?? "") + "; known scopes are " + textMatchesKnownScopes.join(", ") + ".");
    }
    if (casefold === null) {
      return textMatchesUnsatisfied("param \"casefold\" is " + quote(params.casefold ?? "") + "; use true or false.");
    }
    const corpus = textMatchesResolveCorpus(ctx, source, path);
    if (!corpus.ok) {
      return textMatchesUnsatisfied(corpus.issue);
    }
    const needle = textMatchesApplyFold(text, casefold);
    const judged = textMatchesJudge(corpus.lines, needle, scope);
    if (judged.nonEmpty === 0) {
      return textMatchesUnsatisfied("the corpus carries no non-empty lines, so " + quote(text) + " cannot be judged against it.");
    }
    const foldNote = casefold ? ", casefold on" : ", casefold off";
    if (judged.hit) {
      const shape = scope === "all"
        ? "all " + String(judged.nonEmpty) + " lines"
        : quote(text) + " appears on " + String(judged.hitLines) + " of " + String(judged.nonEmpty) + " lines";
      return {
        satisfied: true,
        detail: scope === "all"
          ? shape + " carry " + quote(text) + foldNote + " — satisfied."
          : shape + foldNote + " — satisfied.",
      };
    }
    const missNote = scope === "all"
      ? String(judged.hitLines) + " of " + String(judged.nonEmpty) + " lines carry " + quote(text) + "; scope all wants every line."
      : "no line of " + String(judged.nonEmpty) + " carries " + quote(text) + ".";
    const stats = textMatchesCorpusStats(corpus.lines);
    const sizeNote = " (" + String(stats.totalLines) + " lines, " + String(stats.blankLines) + " blank)";
    const clippedNote = corpus.clipped ? " (scanned the first " + String(textMatchesMaxScanLines) + " lines)" : "";
    return textMatchesUnsatisfied(missNote + sizeNote + clippedNote);
  };
}

// ---------------------------------------------------------------------------
// Describe.
// ---------------------------------------------------------------------------

/** Render the params as one human line, for receipts and the console. */
export function textMatchesDescribe(params: Readonly<Record<string, string>>): string {
  const text = params.text ?? "";
  const source = textMatchesParseSource(params.source);
  const scope = textMatchesParseScope(params.scope);
  const casefold = textMatchesParseCasefold(params.casefold);
  if (text.trim().length === 0) {
    return "text-matches criterion with no text param; it can never pass.";
  }
  if (source === null || scope === null || casefold === null) {
    return "text-matches criterion with an unreadable source, scope, or casefold param; it can never pass.";
  }
  const corpusText = source === "last-command" ? "the last run's output" : "the file named in the path param";
  return "succeeds when " + quote(text) + " appears in " + corpusText + " under scope " + scope +
    (casefold ? ", ignoring case" : ", case-sensitive");
}

// ---------------------------------------------------------------------------
// Param warnings.
// ---------------------------------------------------------------------------

/** Build-time advisories for suspicious but legal params. Deterministic. */
export function textMatchesParamWarnings(params: Readonly<Record<string, string>>): readonly string[] {
  const warnings: string[] = [];
  const source = textMatchesParseSource(params.source);
  const path = (params.path ?? "").trim();
  const scope = textMatchesParseScope(params.scope);
  if (source === "file" && path.length === 0) {
    warnings.push("source is \"file\" with no path param; the verifier will fail on a named missing param rather than a fuzzy guess.");
  }
  if (source === "last-command" && path.length > 0) {
    warnings.push("the path param is set but source is \"last-command\"; the path is ignored under this source.");
  }
  if (scope === "all") {
    warnings.push("scope all fails on any stray line; reserve it for corpora the step fully controls.");
  }
  return warnings;
}

// ---------------------------------------------------------------------------
// Worked examples.
// ---------------------------------------------------------------------------

/** One worked example: the goal, the criterion string, and why it verifies. */
export interface TextMatchesExample {
  readonly goal: string;
  readonly criterion: string;
  readonly why: string;
}

/** Worked examples used by the console, the goal packs, and the drill harness. */
export const textMatchesExamples: readonly TextMatchesExample[] = [
  {
    goal: "Confirm the doctor run covered the network checks somewhere in its report.",
    criterion: "text-matches :: the doctor report mentions the network pass :: text=\"network: pass\"; source=\"last-command\"; scope=\"any\"",
    why: "One mention anywhere in the transcript is enough to prove the section ran.",
  },
  {
    goal: "Check that every line of a filtered log kept the required prefix.",
    criterion: "text-matches :: every log line keeps the request prefix :: text=\"req:\"; source=\"file\"; path=\"logs/filtered.log\"; scope=\"all\"",
    why: "The filter step owns the file's shape, so all scope is a fair judge of uniformity.",
  },
  {
    goal: "Find the user's chosen project name in a page dump without fussing over case.",
    criterion: "text-matches :: the dump names the project :: text=\"harbor-light\"; source=\"file\"; path=\"dumps/page.txt\"; casefold=\"true\"",
    why: "The name appears in titles and body text with shifting case, and the fold forgives that.",
  },
  {
    goal: "Prove the migration log reached its final verification lines.",
    criterion: "text-matches :: the log names its verification pass :: text=\"verification: pass\"; source=\"last-command\"; scope=\"any\"",
    why: "A migration that died early never prints the verification line, so one hit proves the run went the distance.",
  },
];

// ---------------------------------------------------------------------------
// Stall hints.
// ---------------------------------------------------------------------------

/** What to try when this kind keeps failing, in escalation order. */
export const textMatchesStallHints: readonly string[] = [
  "Print the corpus head once; a wrong source or path shows up in the first lines.",
  "If scope all fails by a few lines, list the outliers; either the filter step leaked or the scope is too strict.",
  "If the fragment's case drifts, turn casefold on before rewriting the fragment.",
  "If the corpus is huge and clipped, narrow the source first; scanning more lines is the last resort.",
  "If the real subject is how many lines match, switch to count-reaches and state the number.",
];

/** Kinds that pair well with this one on the same step. */
export const textMatchesCompanions: readonly string[] = [
  "count-reaches",
  "file-exists",
];

// ---------------------------------------------------------------------------
// Verify notes.
// ---------------------------------------------------------------------------

/** Invariants this verifier keeps. Each one is checked by the drill harness. */
export const textMatchesVerifyNotes: readonly string[] = [
  "Pure and deterministic: the verdict depends only on the compiled params and the ctx transcript or fs corpus.",
  "Two sources, one rule: transcript lines and file lines pass through the same scope judge.",
  "Corpus scanning is capped, so a runaway log cannot stretch a verify pass.",
  "Empty or invalid params verify unsatisfied with a named issue; nothing throws.",
  "Detail lines carry hit counts and the fold state, clipped to the house detail budget.",
];

// ---------------------------------------------------------------------------
// Kind spec.
// ---------------------------------------------------------------------------

/** The drive criterion kind for corpus-wide fragment checks. */
export const textMatchesKind: DriveCriterionKind = {
  id: "text-matches" as CriterionKindValue,
  name: textMatchesName,
  purpose: textMatchesPurpose,
  note: textMatchesNote,
  paramSpec: textMatchesParamEntries.map((entry) => ({
    key: entry.key,
    required: entry.required,
    meaning: entry.meaning,
  })),
  compile: textMatchesVerifier,
  example: {
    goal: textMatchesExamples[0].goal,
    criterion: textMatchesExamples[0].criterion,
  },
};

// ---------------------------------------------------------------------------
// Diagnostics.
// ---------------------------------------------------------------------------

/** Deterministic diagnostics snapshot for the registry and the console. */
export function textMatchesDiagnostics(): {
  kind: string;
  name: string;
  params: number;
  requiredParams: number;
  sources: number;
  scopes: number;
  maxScanLines: number;
  examples: number;
  ready: boolean;
} {
  return {
    kind: "text-matches",
    name: textMatchesName,
    params: textMatchesParamEntries.length,
    requiredParams: textMatchesParamEntries.filter((entry) => entry.required).length,
    sources: textMatchesSources.length,
    scopes: textMatchesScopes.length,
    maxScanLines: textMatchesMaxScanLines,
    examples: textMatchesExamples.length,
    ready: textMatchesKnownSources.includes("last-command") && textMatchesKnownSources.includes("file")
      && textMatchesKnownScopes.includes(textMatchesDefaults.scope)
      && textMatchesParseCasefold(textMatchesDefaults.casefold) === false
      && textMatchesExamples.length > 0,
  };
}
