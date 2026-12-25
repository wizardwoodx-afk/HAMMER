/**
 * ----------------------------------------------------------------------------
 *
 * The one front door for building acceptance criteria: a kind id, a
 * description, and a param map go in; a DriveCriterion with a compiled
 * verifier comes out. Validation fails closed, ids stay deterministic.
 *
 */

import { commandSucceedsKind } from './kind-command-succeeds';
import { outputContainsKind } from './kind-output-contains';
import { fileExistsKind } from './kind-file-exists';
import { fileContainsKind } from './kind-file-contains';
import { urlLoadsKind } from './kind-url-loads';
import { textMatchesKind } from './kind-text-matches';
import { countReachesKind } from './kind-count-reaches';
import { customCheckKind } from './kind-custom-check';
import type { CriterionContext, CriterionKindValue, DriveCriterion, DriveCriterionKind, DriveGoalPack } from '../types';

// ---------------------------------------------------------------------------
// Prose.
// ---------------------------------------------------------------------------

/** Display name for this builder. */
export const buildCriterionName: string = "Criterion Builder";

/** What this module does, in one sentence. */
export const buildCriterionPurpose: string = "Turns one kind id, a description, and a param map into a DriveCriterion whose verifier is compiled by that kind.";

/** Operator note. */
export const buildCriterionNote: string = "Validation fails closed: any missing required param, unknown param, or empty description yields a criterion that verifies unsatisfied and names every issue.";

/** The id scheme, in prose. */
export const buildCriterionIdScheme: string = "Ids read c-<kind>-<seq>, with the sequence passed in by the caller, so the same build inputs always produce the same id.";

/** The criterion string grammar, in prose. */
export const buildCriterionGrammar: string = "A criterion string reads <kind> :: <description> :: key=\"value\"; key=\"value\". Values may not carry double quotes or semicolons; parseCriterionString and formatCriterionString are inverse views of it.";

/** The validation policy, in prose. */
export const buildCriterionValidationPolicy: string = "Required params are checked against the kind's paramSpec; unknown params are rejected rather than silently ignored; malformed values surface later as named issues in verify details.";

/** The one-entrance policy, in prose: why callers go through buildCriterion. */
export const buildCriterionOneEntranceNote: string = "Every criterion a session carries comes through this builder, so ids, issue folding, and fail-closed behavior stay identical whether the source is a slash command, a goal pack, or the console.";

// ---------------------------------------------------------------------------
// Kind table.
// ---------------------------------------------------------------------------

/** Every criterion kind id, in catalog order. */
export const CRITERIA_KIND_IDS: readonly CriterionKindValue[] = [
  "command-succeeds",
  "output-contains",
  "file-exists",
  "file-contains",
  "url-loads",
  "text-matches",
  "count-reaches",
  "custom-check",
];

/** The compiled kinds this builder draws verifiers from, in catalog order. */
export const criteriaKindTable: readonly DriveCriterionKind[] = [
  commandSucceedsKind,
  outputContainsKind,
  fileExistsKind,
  fileContainsKind,
  urlLoadsKind,
  textMatchesKind,
  countReachesKind,
  customCheckKind,
];

/** Internal lookup: kind id to compiled kind. Exhaustive over the catalog. */
const CRITERIA_KIND_TABLE: Readonly<Record<CriterionKindValue, DriveCriterionKind>> = {
  "command-succeeds": commandSucceedsKind,
  "output-contains": outputContainsKind,
  "file-exists": fileExistsKind,
  "file-contains": fileContainsKind,
  "url-loads": urlLoadsKind,
  "text-matches": textMatchesKind,
  "count-reaches": countReachesKind,
  "custom-check": customCheckKind,
};

/** True when a string is a known kind id. */
export function criterionKindIdIsValid(kind: string): kind is CriterionKindValue {
  return (CRITERIA_KIND_IDS as readonly string[]).includes(kind.trim().toLowerCase());
}

/** Look up one compiled kind by id string, tolerant of case and padding. */
export function criteriaKindFor(kind: string): DriveCriterionKind | undefined {
  const id = kind.trim().toLowerCase();
  if (!criterionKindIdIsValid(id)) return undefined;
  return CRITERIA_KIND_TABLE[id];
}

// ---------------------------------------------------------------------------
// Ids and options.
// ---------------------------------------------------------------------------

/** Options one build accepts; everything is optional and defaults are fixed. */
export interface BuildCriterionOpts {
  /** Sequence number for the id; defaults to 1 and is clamped into range. */
  readonly seq?: number;
  /** Whether the criterion blocks DONE; defaults to true. */
  readonly critical?: boolean;
}

/** Deterministic id: c-<kind>-<seq>, with the sequence clamped to 1 or more. */
export function criterionId(kind: CriterionKindValue, seq: number): string {
  const safeSeq = Number.isFinite(seq) ? Math.max(1, Math.trunc(seq)) : 1;
  return "c-" + kind + "-" + String(safeSeq);
}

/** Quote a value for an issue line. */
function quote(value: string): string {
  return '"' + value + '"';
}

/** Clip a detail line to the house detail budget. */
function clipDetail(detail: string): string {
  const budget = 280;
  return detail.length <= budget ? detail : detail.slice(0, budget - 1) + "…";
}

// ---------------------------------------------------------------------------
// Validation.
// ---------------------------------------------------------------------------

/** Every build-time issue for one criterion's inputs, in a stable order. */
export function criterionParamIssues(spec: DriveCriterionKind, params: Readonly<Record<string, string>>, description: string): readonly string[] {
  const issues: string[] = [];
  if (description.trim().length === 0) {
    issues.push("the description is empty; a criterion must say what it proves.");
  }
  const knownKeys = new Set(spec.paramSpec.map((entry) => entry.key));
  for (const entry of spec.paramSpec) {
    if (!entry.required) continue;
    const value = params[entry.key];
    if (typeof value !== "string" || value.trim().length === 0) {
      issues.push("missing required param " + quote(entry.key) + " — " + entry.meaning);
    }
  }
  for (const key of Object.keys(params)) {
    if (!knownKeys.has(key)) {
      issues.push("unknown param " + quote(key) + " for kind " + quote(spec.id) + "; it is rejected rather than silently ignored.");
    }
  }
  return issues;
}

// ---------------------------------------------------------------------------
// Build.
// ---------------------------------------------------------------------------

/** Build one criterion. Pure: same inputs, same id, same verifier, same issues. */
export function buildCriterion(kind: CriterionKindValue, description: string, params: Readonly<Record<string, string>>, opts?: BuildCriterionOpts): DriveCriterion {
  const seqOption = opts?.seq;
  const seq = typeof seqOption === "number" && Number.isFinite(seqOption) ? Math.max(1, Math.trunc(seqOption)) : 1;
  const critical = opts?.critical ?? true;
  const spec = criteriaKindFor(kind);
  const id = criterionId(kind, seq);
  if (!spec) {
    const detail = clipDetail("unknown criterion kind " + quote(kind) + "; nothing verifies, and the loop will hold this criterion open forever.");
    return {
      id,
      kind,
      description,
      params,
      critical,
      satisfied: false,
      lastDetail: detail,
      verify: () => ({ satisfied: false, detail }),
    };
  }
  const issues = criterionParamIssues(spec, params, description);
  if (issues.length > 0) {
    const detail = clipDetail("params rejected at build time for " + quote(kind) + " — " + issues.join(" "));
    return {
      id,
      kind,
      description,
      params,
      critical,
      satisfied: false,
      lastDetail: detail,
      verify: () => ({ satisfied: false, detail }),
    };
  }
  return {
    id,
    kind,
    description,
    params,
    critical,
    satisfied: false,
    lastDetail: "not yet verified",
    verify: spec.compile(params),
  };
}

/** Build a run of criteria from goal-pack templates, numbering ids in order. */
export function buildCriteriaFromTemplates(templates: DriveGoalPack["criteriaTemplates"], firstSeq: number): readonly DriveCriterion[] {
  const built: DriveCriterion[] = [];
  for (let index = 0; index < templates.length; index++) {
    const template = templates[index];
    built.push(buildCriterion(template.kind, template.description, template.params, { seq: firstSeq + index }));
  }
  return built;
}

/** Build one criterion straight from its criterion string form. Pure. */
export function buildCriterionFromParsedLine(line: string, opts?: BuildCriterionOpts): DriveCriterion {
  const parsed = parseCriterionString(line);
  if (!parsed.ok) {
    const detail = clipDetail("criterion string rejected at build time — " + parsed.issue);
    return {
      id: "c-unparsed-" + String(opts?.seq !== undefined && Number.isFinite(opts.seq) ? Math.max(1, Math.trunc(opts.seq)) : 1),
      kind: "custom-check" as CriterionKindValue,
      description: line,
      params: {},
      critical: opts?.critical ?? true,
      satisfied: false,
      lastDetail: detail,
      verify: () => ({ satisfied: false, detail }),
    };
  }
  return buildCriterion(parsed.kind, parsed.description, parsed.params, opts);
}

// ---------------------------------------------------------------------------
// Criterion strings.
// ---------------------------------------------------------------------------

/** One parsed criterion string, or the issue that stopped the parse. */
export type ParsedCriterionString =
  | { readonly ok: true; readonly kind: CriterionKindValue; readonly description: string; readonly params: Readonly<Record<string, string>> }
  | { readonly ok: false; readonly issue: string };

/** Strip one pair of surrounding double quotes from a raw param value. */
function unquote(raw: string): string {
  if (raw.length >= 2 && raw.startsWith("\"") && raw.endsWith("\"")) {
    return raw.slice(1, -1);
  }
  return raw;
}

/** Parse a criterion string into build inputs. Pure and strict. */
export function parseCriterionString(line: string): ParsedCriterionString {
  const marker = " :: ";
  const first = line.indexOf(marker);
  if (first < 0) {
    return { ok: false, issue: "no \" :: \" separator found; the form is <kind> :: <description> :: <params>." };
  }
  const second = line.indexOf(marker, first + marker.length);
  if (second < 0) {
    return { ok: false, issue: "only one \" :: \" separator found; the form is <kind> :: <description> :: <params>." };
  }
  const kindRaw = line.slice(0, first).trim().toLowerCase();
  if (!criterionKindIdIsValid(kindRaw)) {
    return { ok: false, issue: "unknown kind " + quote(kindRaw) + "; known kinds are " + CRITERIA_KIND_IDS.join(", ") + "." };
  }
  const description = line.slice(first + marker.length, second).trim();
  if (description.length === 0) {
    return { ok: false, issue: "the description segment is empty." };
  }
  const paramsRaw = line.slice(second + marker.length).trim();
  if (paramsRaw.length === 0) {
    return { ok: false, issue: "the params segment is empty; name at least the required params." };
  }
  const params: Record<string, string> = {};
  for (const part of paramsRaw.split(";")) {
    const piece = part.trim();
    if (piece.length === 0) {
      return { ok: false, issue: "an empty param segment sits between semicolons." };
    }
    const eq = piece.indexOf("=");
    if (eq <= 0) {
      return { ok: false, issue: "param " + quote(piece) + " carries no \"=\"; the form is key=\"value\"." };
    }
    const key = piece.slice(0, eq).trim();
    if (key.length === 0) {
      return { ok: false, issue: "a param carries an empty key." };
    }
    if (Object.prototype.hasOwnProperty.call(params, key)) {
      return { ok: false, issue: "param " + quote(key) + " appears twice; one value per key." };
    }
    params[key] = unquote(piece.slice(eq + 1).trim());
  }
  return { ok: true, kind: kindRaw, description, params };
}

/** Render one criterion back into its criterion string form. */
export function formatCriterionString(criterion: DriveCriterion): string {
  const entries = Object.keys(criterion.params).map((key) => key + "=\"" + criterion.params[key] + "\"");
  return criterion.kind + " :: " + criterion.description + " :: " + entries.join("; ");
}

// ---------------------------------------------------------------------------
// Verify plumbing.
// ---------------------------------------------------------------------------

/** Run one criterion's verifier and return the updated criterion. Pure. */
export function applyVerification(criterion: DriveCriterion, ctx: CriterionContext): DriveCriterion {
  const result = criterion.verify(ctx);
  if (result.satisfied === criterion.satisfied && result.detail === criterion.lastDetail) {
    return criterion;
  }
  return { ...criterion, satisfied: result.satisfied, lastDetail: result.detail };
}

/** One-line rendering of a criterion, for receipts and the console. */
export function criterionSummary(criterion: DriveCriterion): string {
  const state = criterion.satisfied ? "satisfied" : "open";
  const weight = criterion.critical ? "critical" : "advisory";
  return "[" + criterion.id + "] " + criterion.kind + " — " + criterion.description +
    " (" + weight + ", " + state + ") — " + criterion.lastDetail;
}

/** Progress across one set of criteria, for DONE checks and reports. */
export interface CriteriaProgress {
  readonly total: number;
  readonly satisfied: number;
  readonly open: number;
  readonly criticalOpen: number;
  readonly allSatisfied: boolean;
}

/** Compute progress over a criterion list. Pure. */
export function criteriaProgress(criteria: readonly DriveCriterion[]): CriteriaProgress {
  let satisfied = 0;
  let criticalOpen = 0;
  for (const criterion of criteria) {
    if (criterion.satisfied) {
      satisfied++;
    } else if (criterion.critical) {
      criticalOpen++;
    }
  }
  return {
    total: criteria.length,
    satisfied,
    open: criteria.length - satisfied,
    criticalOpen,
    allSatisfied: criteria.length > 0 && satisfied === criteria.length,
  };
}

/** The first unsatisfied critical criterion, or undefined when none blocks. */
export function firstOpenCritical(criteria: readonly DriveCriterion[]): DriveCriterion | undefined {
  return criteria.find((criterion) => criterion.critical && !criterion.satisfied);
}

// ---------------------------------------------------------------------------
// Filtered views.
// ---------------------------------------------------------------------------

/** The criteria that block DONE, in order. */
export function criticalCriteria(criteria: readonly DriveCriterion[]): readonly DriveCriterion[] {
  return criteria.filter((criterion) => criterion.critical);
}

/** The criteria that report without blocking, in order. */
export function advisoryCriteria(criteria: readonly DriveCriterion[]): readonly DriveCriterion[] {
  return criteria.filter((criterion) => !criterion.critical);
}

/** The criteria of one kind, in order; the kind id is matched exactly. */
export function criteriaForKind(criteria: readonly DriveCriterion[], kind: CriterionKindValue): readonly DriveCriterion[] {
  return criteria.filter((criterion) => criterion.kind === kind);
}

// ---------------------------------------------------------------------------
// Operator notes and verify notes.
// ---------------------------------------------------------------------------

/** What the builder promises the integrator, in escalation order. */
export const buildCriterionNotes: readonly string[] = [
  "The kind table is compiled from the eight kind modules; nothing here guesses a verifier by name at runtime.",
  "A rejected build still yields a usable criterion object, so callers never branch on a null and forget it.",
  "Sequences come from the caller, so a session can renumber criteria after an edit without hidden state.",
  "Advisory criteria exist: critical false means the criterion reports but does not block DONE.",
  "The builder never verifies on build; satisfied starts false and lastDetail says not yet verified.",
];

/** Invariants this module keeps. Each one is checked by the drill harness. */
export const buildCriterionVerifyNotes: readonly string[] = [
  "Pure and deterministic: ids, issues, and verifiers depend only on the arguments.",
  "No host APIs and no time reads: buildCriterion takes no now and needs none.",
  "Fail closed: unknown kinds and rejected params verify unsatisfied forever, never throw.",
  "Criterion strings round-trip through parseCriterionString and formatCriterionString within the grammar's limits.",
  "The kind table stays exhaustive over CriterionKindValue, so a new kind cannot be added silently.",
];

// ---------------------------------------------------------------------------
// Worked examples.
// ---------------------------------------------------------------------------

/** One worked example: the goal, the build inputs, and what they produce. */
export interface CriterionBuildExample {
  readonly goal: string;
  readonly kind: CriterionKindValue;
  readonly description: string;
  readonly params: Readonly<Record<string, string>>;
  readonly expectedId: string;
  readonly why: string;
}

/** Worked examples used by the console, the goal packs, and the drill harness. */
export const criterionBuildExamples: readonly CriterionBuildExample[] = [
  {
    goal: "Ship the report pipeline once the suite is green.",
    kind: "command-succeeds",
    description: "the full suite exits clean",
    params: { command: "npm test" },
    expectedId: "c-command-succeeds-1",
    why: "Sequence 1 and the default exit code of 0 make the build inputs fully deterministic.",
  },
  {
    goal: "Land the weekly summary before any polish pass.",
    kind: "file-exists",
    description: "the summary report is written",
    params: { path: "reports/week-42-summary.md", type: "file" },
    expectedId: "c-file-exists-2",
    why: "The sequence continues within the session, and the type param pins the node kind.",
  },
  {
    goal: "Hold the purchase until the user agrees to the price.",
    kind: "custom-check",
    description: "the user approves the order total",
    params: { "fn-id": "user-approval", note: "order total 14.90 per month" },
    expectedId: "c-custom-check-3",
    why: "The builder records the handoff honestly; the loop holds it open until the wired fn answers.",
  },
  {
    goal: "Judge the log corpus once the doctor run has spoken.",
    kind: "text-matches",
    description: "the doctor report mentions the network pass",
    params: { text: "network: pass", source: "last-command", scope: "any" },
    expectedId: "c-text-matches-4",
    why: "The source param names the corpus; the builder compiles the scope judge from it.",
  },
];

// ---------------------------------------------------------------------------
// Diagnostics.
// ---------------------------------------------------------------------------

/** Deterministic diagnostics snapshot for the registry and the console. */
export function criterionBuildDiagnostics(): {
  builder: string;
  kinds: number;
  kindIds: number;
  grammarRoundTrip: boolean;
  examples: number;
  ready: boolean;
} {
  const sample = "command-succeeds :: demo build :: command=\"npm test\"; exitCode=\"0\"";
  const parsed = parseCriterionString(sample);
  const grammarRoundTrip = parsed.ok
    && parsed.kind === "command-succeeds"
    && parsed.params["command"] === "npm test"
    && parsed.params["exitCode"] === "0";
  return {
    builder: buildCriterionName,
    kinds: criteriaKindTable.length,
    kindIds: CRITERIA_KIND_IDS.length,
    grammarRoundTrip,
    examples: criterionBuildExamples.length,
    ready: criteriaKindTable.length === CRITERIA_KIND_IDS.length
      && grammarRoundTrip
      && criteriaKindTable.every((spec) => spec.paramSpec.length > 0 && spec.example.goal.length > 0),
  };
}
