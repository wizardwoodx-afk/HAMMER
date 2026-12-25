/**
 * ----------------------------------------------------------------------------
 *
 * Acceptance criterion kind that checks the session fs for one path, with an
 * optional file-or-dir requirement. Existence is read from the session's own
 * fs snapshot, never from the host.
 *
 */

import type { CriterionContext, CriterionKindValue, CriterionResult, DriveCriterionKind } from '../types';

// ---------------------------------------------------------------------------
// Prose.
// ---------------------------------------------------------------------------

/** Display name for this criterion kind. */
export const fileExistsName: string = "File Exists";

/** What this kind verifies, in one sentence. */
export const fileExistsPurpose: string = "Passes when the session fs holds one named path, optionally required to be a file or a directory.";

/** Operator note. */
export const fileExistsNote: string = "Existence says the artifact was produced; the file-contains kind says what is inside it.";

/** Where verification looks first, in prose. */
export const fileExistsVerifyOrder: string = "Session fs map first, keyed by the normalized path. Host filesystems are never consulted here.";

/** How this kind usually mis-fires, in prose. */
export const fileExistsFailureMode: string = "Trailing slashes and doubled separators make a written path look missing. The kind normalizes both away before the lookup, so write the plain path in the param.";

/** How the loop should escalate against this kind, in prose. */
export const fileExistsStallBehavior: string = "A missing artifact after several attempts is a step failure, not a retry rhythm. Re-run the producing step with one change, then re-verify.";

/** Id note for criteria built from this kind. */
export const fileExistsIdNote: string = "Criteria built from this kind get ids like c-file-exists-2, one sequence per session.";

/** Seal note: what the sealed mode means to this kind. */
export const fileExistsSealNote: string = "A sealed node exists and is pinned; the criterion reports the seal state in its detail but treats seal and plain alike for existence.";

/** Freshness policy, in prose: what an old hit means. */
export const fileExistsStalenessPolicy: string = "An old artifact still passes this kind; existence is existence. When freshness matters, pair the check with count-reaches over the file or read the producing step's receipt.";

/** The criterion string form the builder parses for this kind. */
export const fileExistsCriterionForm: string = "file-exists :: <description> :: path=\"<path>\"; type=\"<any|file|dir>\"";

// ---------------------------------------------------------------------------
// Param catalog.
// ---------------------------------------------------------------------------

/** One param this kind reads, with its build-time meaning. */
export interface FileExistsParamEntry {
  readonly key: string;
  readonly required: boolean;
  readonly meaning: string;
  readonly defaultValue: string;
}

/** Params this kind reads. Params outside this catalog are rejected at build time. */
export const fileExistsParamEntries: readonly FileExistsParamEntry[] = [
  {
    key: "path",
    required: true,
    meaning: "The path that must exist in the session fs, normalized before lookup.",
    defaultValue: "",
  },
  {
    key: "type",
    required: false,
    meaning: "What the path must be: \"any\", \"file\", or \"dir\". Defaults to any.",
    defaultValue: "any",
  },
];

// ---------------------------------------------------------------------------
// Type forms.
// ---------------------------------------------------------------------------

/** One form the type param may take. */
export interface FileExistsTypeFormEntry {
  readonly form: string;
  readonly meaning: string;
}

/** Type forms this kind understands, in the order they are documented. */
export const fileExistsTypeForms: readonly FileExistsTypeFormEntry[] = [
  { form: "any", meaning: "The path exists; a file and a directory both count." },
  { form: "file", meaning: "The path exists and the fs records it as a file." },
  { form: "dir", meaning: "The path exists and the fs records it as a directory." },
];

/** The type value used when the param is absent. */
export const fileExistsDefaultType: string = "any";

/** Type strings this kind accepts. */
export const fileExistsKnownTypes: readonly string[] =
  fileExistsTypeForms.map((entry) => entry.form);

/** Defaults applied when a param is absent. */
export const fileExistsDefaults = {
  type: fileExistsDefaultType,
} as const;

/** Detail lines are clipped to this many characters. */
export const fileExistsMaxDetailLength: number = 280;

// ---------------------------------------------------------------------------
// Pure helpers.
// ---------------------------------------------------------------------------

/** Quote a value for a detail line. */
function quote(value: string): string {
  return '"' + value + '"';
}

/** Clip a detail line to the house detail budget. */
export function fileExistsClipDetail(detail: string): string {
  return detail.length <= fileExistsMaxDetailLength
    ? detail
    : detail.slice(0, fileExistsMaxDetailLength - 1) + "…";
}

/** Normalize a path param: trim, collapse separators, drop a trailing slash. */
export function fileExistsNormalizePath(raw: string): string {
  let candidate = raw.trim().replace(/\/{2,}/g, "/");
  while (candidate.length > 1 && candidate.endsWith("/")) {
    candidate = candidate.slice(0, -1);
  }
  return candidate;
}

/** Parse the type param. Returns null when the value is not a known form. */
export function fileExistsParseType(raw: string | undefined): string | null {
  const candidate = (raw ?? fileExistsDefaults.type).trim().toLowerCase();
  return fileExistsKnownTypes.includes(candidate) ? candidate : null;
}

/** Test the fs node kind against the required type. */
export function fileExistsKindMatches(nodeKind: "file" | "dir", requiredType: string): boolean {
  if (requiredType === "any") return true;
  return nodeKind === requiredType;
}

/** Age of one fs node, in words, from a now stamp. Deterministic. */
export function fileExistsFormatAge(now: number, updatedAt: number): string {
  const delta = Math.max(0, now - updatedAt);
  if (delta < 5000) return "just now";
  if (delta < 60000) return String(Math.floor(delta / 1000)) + "s ago";
  if (delta < 3600000) return String(Math.floor(delta / 60000)) + "m ago";
  if (delta < 86400000) return String(Math.floor(delta / 3600000)) + "h ago";
  return String(Math.floor(delta / 86400000)) + "d ago";
}

/** Describe one fs node for a detail line: kind, freshness, seal state. */
export function fileExistsDescribeNode(node: { readonly kind: "file" | "dir"; readonly mode: "plain" | "sealed"; readonly updatedAt: number }, now: number): string {
  const seal = node.mode === "sealed" ? ", sealed" : "";
  return node.kind + seal + ", updated " + fileExistsFormatAge(now, node.updatedAt);
}

// ---------------------------------------------------------------------------
// Age bands.
// ---------------------------------------------------------------------------

/** One freshness band for a node, judged against the verify-time now stamp. */
export interface FileExistsAgeBandEntry {
  readonly band: string;
  readonly maxAgeMs: number;
  readonly reading: string;
  readonly note: string;
}

/** Age bands, so receipts can say whether an artifact is fresh or inherited. */
export const fileExistsAgeBands: readonly FileExistsAgeBandEntry[] = [
  { band: "fresh", maxAgeMs: 60000, reading: "written within the last minute", note: "Almost always this step's own output." },
  { band: "young", maxAgeMs: 3600000, reading: "written within the last hour", note: "Plausibly this session's work; check the step receipts if it matters." },
  { band: "aging", maxAgeMs: 86400000, reading: "written within the last day", note: "Could be a previous session; treat as a starting point, not a receipt." },
  { band: "stale", maxAgeMs: Number.MAX_SAFE_INTEGER, reading: "written more than a day ago", note: "Inherited from earlier work; the criterion may be passing on old evidence." },
];

/** The band one node falls in, judged from a now stamp. Deterministic. */
export function fileExistsAgeBand(now: number, updatedAt: number): FileExistsAgeBandEntry {
  const age = Math.max(0, now - updatedAt);
  const band = fileExistsAgeBands.find((entry) => age <= entry.maxAgeMs);
  return band ?? fileExistsAgeBands[fileExistsAgeBands.length - 1];
}

/** Freshness note for a detail line, from the band catalog. */
export function fileExistsFreshnessNote(now: number, updatedAt: number): string {
  return fileExistsAgeBand(now, updatedAt).reading;
}

// ---------------------------------------------------------------------------
// Fs survey and near-miss suggestions.
// ---------------------------------------------------------------------------

/** A pure survey of the session fs, for stall reports and receipts. */
export interface FileExistsFsSurvey {
  readonly nodes: number;
  readonly files: number;
  readonly dirs: number;
  readonly sealed: number;
}

/** Survey the session fs. Pure; reads ctx.fs only. */
export function fileExistsSurveyFs(fs: Readonly<Record<string, { readonly kind: "file" | "dir"; readonly mode: "plain" | "sealed" }>>): FileExistsFsSurvey {
  let files = 0;
  let dirs = 0;
  let sealed = 0;
  for (const key of Object.keys(fs)) {
    const node = fs[key];
    if (node.kind === "file") files++;
    if (node.kind === "dir") dirs++;
    if (node.mode === "sealed") sealed++;
  }
  return { nodes: Object.keys(fs).length, files, dirs, sealed };
}

/** One near-miss candidate path, scored for the suggestion list. */
interface FileExistsSuggestionCandidate {
  readonly path: string;
  readonly score: number;
}

/** Up to five existing paths that share a parent or a basename start, for near-miss reports. Pure. */
export function fileExistsPathSuggestions(fs: Readonly<Record<string, { readonly kind: "file" | "dir" }>>, path: string): readonly string[] {
  const normalized = fileExistsNormalizePath(path);
  const slash = normalized.lastIndexOf("/");
  const parent = slash > 0 ? normalized.slice(0, slash) : "";
  const base = slash >= 0 ? normalized.slice(slash + 1) : normalized;
  const scored: FileExistsSuggestionCandidate[] = [];
  for (const candidate of Object.keys(fs)) {
    if (candidate === normalized) continue;
    const candidateSlash = candidate.lastIndexOf("/");
    const candidateParent = candidateSlash > 0 ? candidate.slice(0, candidateSlash) : "";
    const candidateBase = candidateSlash >= 0 ? candidate.slice(candidateSlash + 1) : candidate;
    let score = 0;
    if (parent.length > 0 && candidateParent === parent) score += 2;
    const stem = base.slice(0, Math.max(1, Math.floor(base.length / 2)));
    if (stem.length > 0 && candidateBase.startsWith(stem)) score += 1;
    if (score > 0) scored.push({ path: candidate, score });
  }
  scored.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
  return scored.slice(0, 5).map((entry) => entry.path);
}

// ---------------------------------------------------------------------------
// Verifier.
// ---------------------------------------------------------------------------

/** Unsatisfied result with the detail budget applied. */
function fileExistsUnsatisfied(detail: string): CriterionResult {
  return { satisfied: false, detail: fileExistsClipDetail(detail) };
}

/** Compile params into a verifier. Pure: same params, same verdicts, forever. */
export function fileExistsVerifier(params: Readonly<Record<string, string>>): (ctx: CriterionContext) => CriterionResult {
  const path = fileExistsNormalizePath(params.path ?? "");
  const requiredType = fileExistsParseType(params.type);

  return (ctx: CriterionContext): CriterionResult => {
    if (path.length === 0 || path === "/") {
      return fileExistsUnsatisfied("param \"path\" is missing, empty, or only a separator; there is nothing to look up.");
    }
    if (requiredType === null) {
      return fileExistsUnsatisfied("param \"type\" is " + quote(params.type ?? "") + "; known forms are " + fileExistsKnownTypes.join(", ") + ".");
    }
    const node = ctx.fs[path];
    if (!node) {
      const suggestions = fileExistsPathSuggestions(ctx.fs, path);
      const hint = suggestions.length > 0 ? " Nearest existing paths: " + suggestions.join(", ") + "." : "";
      return fileExistsUnsatisfied(quote(path) + " is not in the session fs; produce it, then re-verify." + hint);
    }
    if (!fileExistsKindMatches(node.kind, requiredType)) {
      return fileExistsUnsatisfied(
        quote(path) + " exists but is a " + node.kind + ", " + fileExistsFreshnessNote(ctx.now, node.updatedAt) +
        "; this criterion wants a " + requiredType + "."
      );
    }
    return {
      satisfied: true,
      detail: quote(path) + " exists as a " + fileExistsDescribeNode(node, ctx.now) + " — satisfied.",
    };
  };
}

// ---------------------------------------------------------------------------
// Describe.
// ---------------------------------------------------------------------------

/** Render the params as one human line, for receipts and the console. */
export function fileExistsDescribe(params: Readonly<Record<string, string>>): string {
  const path = fileExistsNormalizePath(params.path ?? "");
  const requiredType = fileExistsParseType(params.type);
  if (path.length === 0 || path === "/") {
    return "file-exists criterion with no usable path param; it can never pass.";
  }
  if (requiredType === null) {
    return "file-exists criterion with an unreadable type param; it can never pass.";
  }
  const typeText = requiredType === "any" ? "as any fs node" : "as a " + requiredType;
  return "succeeds when " + quote(path) + " is in the session fs " + typeText;
}

// ---------------------------------------------------------------------------
// Param warnings.
// ---------------------------------------------------------------------------

/** Build-time advisories for suspicious but legal params. Deterministic. */
export function fileExistsParamWarnings(params: Readonly<Record<string, string>>): readonly string[] {
  const warnings: string[] = [];
  const raw = params.path ?? "";
  const path = fileExistsNormalizePath(raw);
  const requiredType = fileExistsParseType(params.type);
  if (raw.length > 0 && raw !== path) {
    warnings.push("the path param needed normalization; the criterion compares the normalized form " + quote(path) + ".");
  }
  if (path.startsWith("/") && path.length > 1) {
    warnings.push("absolute paths depend on the session root; prefer a path relative to the working directory when one exists.");
  }
  if (requiredType === "dir" && path.length > 0 && /\.[a-z0-9]{1,5}$/i.test(path)) {
    warnings.push("the path ends like a file name but the type param says dir; one of the two is probably wrong.");
  }
  if (path.length > 1 && (path.endsWith("/") || raw.endsWith("/"))) {
    warnings.push("a trailing slash is normalized away; write the plain path so the criterion reads the way the fs stores it.");
  }
  return warnings;
}

// ---------------------------------------------------------------------------
// Worked examples.
// ---------------------------------------------------------------------------

/** One worked example: the goal, the criterion string, and why it verifies. */
export interface FileExistsExample {
  readonly goal: string;
  readonly criterion: string;
  readonly why: string;
}

/** Worked examples used by the console, the goal packs, and the drill harness. */
export const fileExistsExamples: readonly FileExistsExample[] = [
  {
    goal: "Produce the weekly summary report before any polish pass runs.",
    criterion: "file-exists :: the summary report is written :: path=\"reports/week-42-summary.md\"; type=\"file\"",
    why: "The report is the step's whole product; if the file is absent, nothing downstream matters.",
  },
  {
    goal: "Make sure the export directory exists before bulk writes target it.",
    criterion: "file-exists :: the export directory is in place :: path=\"exports/invoices\"; type=\"dir\"",
    why: "A missing directory fails every later write at once; one early check names the real cause.",
  },
  {
    goal: "Confirm the packaged artifact landed wherever the build script chose.",
    criterion: "file-exists :: the packaged artifact is present :: path=\"dist/cothink-engine.tar\"",
    why: "Type defaults to any, which fits when the producer, not the criterion, picks the node kind.",
  },
  {
    goal: "Check the sealed ledger survived the day-deletable cleanup untouched.",
    criterion: "file-exists :: the approval ledger is still in place :: path=\"state/approvals.json\"; type=\"file\"",
    why: "Cleanup deletes freely; existence of a sealed node is the cheapest guard that the day stayed honest.",
  },
];

// ---------------------------------------------------------------------------
// Stall hints.
// ---------------------------------------------------------------------------

/** What to try when this kind keeps failing, in escalation order. */
export const fileExistsStallHints: readonly string[] = [
  "Re-read the producing step's receipt; it usually names the path it actually wrote, which may differ in case or extension.",
  "List the parent directory in the session fs once; a sibling path with a near-identical name is the classic miss.",
  "If the type param disagrees with what the step produces, fix the param — the artifact is often fine.",
  "If the producing step failed, treat this criterion as blocked by that step, not as its own stall.",
  "After two path corrections with no hit, ask the user where the artifact should land.",
];

/** Kinds that pair well with this one on the same step. */
export const fileExistsCompanions: readonly string[] = [
  "file-contains",
  "count-reaches",
];

// ---------------------------------------------------------------------------
// Verify notes.
// ---------------------------------------------------------------------------

/** Invariants this verifier keeps. Each one is checked by the drill harness. */
export const fileExistsVerifyNotes: readonly string[] = [
  "Pure and deterministic: the verdict depends only on the compiled params, the ctx fs map, and the ctx now stamp.",
  "No host APIs: existence is read from the session fs snapshot, never from the machine's live disk.",
  "Path normalization is applied identically at build and verify time, so params and lookups agree.",
  "Empty or invalid params verify unsatisfied with a named issue; nothing throws.",
  "Detail lines carry the node kind, seal state, and a relative age, so receipts read like facts.",
  "Missing paths name their nearest existing neighbors, so the next attempt starts from evidence.",
  "Age bands are computed from the ctx now stamp, so freshness reads the same on every machine.",
];

// ---------------------------------------------------------------------------
// Kind spec.
// ---------------------------------------------------------------------------

/** The drive criterion kind for fs presence. */
export const fileExistsKind: DriveCriterionKind = {
  id: "file-exists" as CriterionKindValue,
  name: fileExistsName,
  purpose: fileExistsPurpose,
  note: fileExistsNote,
  paramSpec: fileExistsParamEntries.map((entry) => ({
    key: entry.key,
    required: entry.required,
    meaning: entry.meaning,
  })),
  compile: fileExistsVerifier,
  example: {
    goal: fileExistsExamples[0].goal,
    criterion: fileExistsExamples[0].criterion,
  },
};

// ---------------------------------------------------------------------------
// Diagnostics.
// ---------------------------------------------------------------------------

/** Deterministic diagnostics snapshot for the registry and the console. */
export function fileExistsDiagnostics(): {
  kind: string;
  name: string;
  params: number;
  requiredParams: number;
  typeForms: number;
  ageBands: number;
  examples: number;
  ready: boolean;
} {
  return {
    kind: "file-exists",
    name: fileExistsName,
    params: fileExistsParamEntries.length,
    requiredParams: fileExistsParamEntries.filter((entry) => entry.required).length,
    typeForms: fileExistsTypeForms.length,
    ageBands: fileExistsAgeBands.length,
    examples: fileExistsExamples.length,
    ready: fileExistsParamEntries.some((entry) => entry.key === "path" && entry.required)
      && fileExistsKnownTypes.includes(fileExistsDefaults.type)
      && fileExistsAgeBands.length === 4
      && fileExistsExamples.length >= 3,
  };
}
