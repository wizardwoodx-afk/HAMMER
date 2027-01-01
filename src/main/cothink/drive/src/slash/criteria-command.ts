/**
 * ----------------------------------------------------------------------------
 *
 * /goal criteria: the user hands over acceptance criteria in plain "when"
 * lines, and the parse turns each line into a kind hint with params —
 * hints, not verdicts; the criteria family compiles the final checks.
 *
 */

import type { CriterionKindValue, DriveSlashCommand } from '../types';

// ---------------------------------------------------------------------------
// Prose constants.
// ---------------------------------------------------------------------------

/** Display name of this command family. */
export const criteriaCommandName: string = "Criteria Command";

/** What this command exists to do, in one real sentence. */
export const criteriaCommandPurpose: string =
  "The criteria command takes acceptance criteria as plain 'when' lines and turns each one into a kind hint with params, so a session can be verified before or while it runs.";

/** Why every criterion starts with 'when'. */
export const criteriaWhenNote: string =
  "Every criterion is a 'when' line because a criterion is a condition, not a wish. 'When the report file exists' can be checked to a yes or a no; 'a good report' cannot.";

/** Why the parse produces hints. */
export const criteriaHintNote: string =
  "The parse produces kind hints, not compiled checks. It maps each line to one of the eight criterion kinds and extracts the obvious params; the criteria family owns the final compile, so this command never invents a verifier of its own.";

/** How multiple criteria are separated. */
export const criteriaSeparatorNote: string =
  "Criteria separate on semicolons, newlines, or a comma immediately followed by the next 'when'. A plain comma inside one line stays where it is: 'when the build is green, tag the release' is one condition, not two.";

/** What the must marker does. */
export const criteriaMustNote: string =
  "A criterion marked '(must)' rides with critical true. Critical failures stop the loop instead of ticking a box; unmarked criteria default to non-critical and the report says so.";

/** Why the command opens no session. */
export const criteriaSessionNote: string =
  "The command opens no session and changes no goal. Criteria attach to whatever session is active, or wait as a staged list when none is; a criteria line never silently starts a run.";

/** What the parse refuses to guess. */
export const criteriaGuessNote: string =
  "Lines that start with 'when' but match no cue fall through to a custom check, never to a guessed kind. A wrong kind compiles a wrong verifier, and a wrong verifier lies to the report.";

// ---------------------------------------------------------------------------
// Param key contract: the keys this parse fills, by kind.
// ---------------------------------------------------------------------------

/** One param key row: the key, whether it is required, and what it means. */
export interface CriteriaParamKeyRow {
  readonly kind: CriterionKindValue;
  readonly key: string;
  readonly required: boolean;
  readonly meaning: string;
}

/** The param key contract this parse fills, in kind order. */
export const criteriaParamKeys: readonly CriteriaParamKeyRow[] = [
  { kind: "file-exists", key: "path", required: true, meaning: "Path the check looks for in the filesystem view." },
  { kind: "file-contains", key: "path", required: true, meaning: "File to open for the needle." },
  { kind: "file-contains", key: "needle", required: true, meaning: "Text that must appear in the file." },
  { kind: "command-succeeds", key: "command", required: true, meaning: "Command whose exit code the check reads." },
  { kind: "command-succeeds", key: "expectExit", required: false, meaning: "Expected exit code; defaults to 0." },
  { kind: "output-contains", key: "command", required: false, meaning: "Command that produced the output, when the line names one." },
  { kind: "output-contains", key: "needle", required: true, meaning: "Text that must appear in the last command output." },
  { kind: "url-loads", key: "url", required: true, meaning: "URL the check fetches through the lens gate." },
  { kind: "text-matches", key: "pattern", required: true, meaning: "Pattern the checked text must match." },
  { kind: "count-reaches", key: "target", required: true, meaning: "Number the count must reach." },
  { kind: "custom-check", key: "check", required: true, meaning: "The check description, kept verbatim for the custom compiler." },
];

// ---------------------------------------------------------------------------
// Cue table: the phrases that hint each kind, in match order.
// ---------------------------------------------------------------------------

/** One cue: the phrase shapes that hint a kind and the example line. */
export interface CriterionCue {
  readonly id: string;
  readonly kind: CriterionKindValue;
  readonly shapes: readonly string[];
  readonly example: string;
  readonly note: string;
}

/** The cue table, in the order the matcher tries them. */
export const criterionCues: readonly CriterionCue[] = [
  {
    id: "file-exists",
    kind: "file-exists",
    shapes: ["when <path> exists", "when <path> is created", "when <path> is present"],
    example: "when the report file exists",
    note: "Ends with the existence phrase; everything before it is the path.",
  },
  {
    id: "file-contains",
    kind: "file-contains",
    shapes: ["when <path> contains <text>"],
    example: "when the readme contains the install command",
    note: "The word 'contains' splits path from needle; quotes around the needle are stripped.",
  },
  {
    id: "command-succeeds",
    kind: "command-succeeds",
    shapes: ["when <command> exits 0", "when <command> exits zero", "when <command> exits with 0", "when <command> succeeds", "when <command> passes"],
    example: "when npm test exits 0",
    note: "Exit phrases imply expectExit 0; 'succeeds' and 'passes' mean the same check with less syntax.",
  },
  {
    id: "output-contains",
    kind: "output-contains",
    shapes: ["when <command> outputs <text>", "when <command> prints <text>", "when the output contains <text>"],
    example: "when the build outputs 0 errors",
    note: "A named command rides along as an optional param; the bare output shape leaves it out.",
  },
  {
    id: "url-loads",
    kind: "url-loads",
    shapes: ["when <url> loads", "when <url> responds", "when <url> returns 200"],
    example: "when the docs page loads",
    note: "Loading goes through the lens gate at verify time; the parse only records the url.",
  },
  {
    id: "text-matches",
    kind: "text-matches",
    shapes: ["when <thing> matches <pattern>"],
    example: "when the changelog matches ^2\\.\\d+\\.\\d+$",
    note: "Tried after contains and outputs, so 'matches' is free of those collisions.",
  },
  {
    id: "count-reaches",
    kind: "count-reaches",
    shapes: ["when <subject> reaches <n>", "when there are <n> <subject>"],
    example: "when migrated files reaches 42",
    note: "The trailing number after the cue is the target; the subject stays in the description.",
  },
  {
    id: "custom-check",
    kind: "custom-check",
    shapes: ["when <anything else>"],
    example: "when the diagram reads left to right",
    note: "The honest fallback: a check no cue recognized stays custom instead of being forced into a kind.",
  },
];

// ---------------------------------------------------------------------------
// The hint shape.
// ---------------------------------------------------------------------------

/** One parsed criterion line: the hint this command hands to the criteria family. */
export interface CriterionLineHint {
  readonly raw: string;
  readonly kind: CriterionKindValue;
  readonly description: string;
  readonly params: Readonly<Record<string, string>>;
  readonly critical: boolean;
}

/** One chunk parse result: either a hint or the issue that explains the miss. */
export interface CriterionChunkResult {
  readonly hint: CriterionLineHint | null;
  readonly issue: string;
}

// ---------------------------------------------------------------------------
// Parse helpers (pure).
// ---------------------------------------------------------------------------

/** Strip symmetric quotes around a value. Pure. */
function criteriaStripQuotes(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length >= 2) {
    const head = trimmed.charAt(0);
    const tail = trimmed.charAt(trimmed.length - 1);
    if ((head === "'" && tail === "'") || (head === '"' && tail === '"')) {
      return trimmed.slice(1, -1).trim();
    }
  }
  return trimmed;
}

/** Split one criteria argument line into raw chunks. Pure. Deterministic separators. */
export function criteriaChunks(line: string): readonly string[] {
  const normalized = line.replace(/\r/g, "");
  return normalized
    .split(/;\s*|\n+|,\s*(?=when\s)/i)
    .map((chunk) => chunk.trim())
    .filter((chunk) => chunk.length > 0);
}

/** Drop the must marker and report whether it was present. Pure. */
function criteriaMustOf(chunk: string): { readonly body: string; readonly critical: boolean } {
  const marker = chunk.toLowerCase().indexOf("(must)");
  if (marker === -1) {
    return { body: chunk.trim(), critical: false };
  }
  const body = (chunk.slice(0, marker) + chunk.slice(marker + "(must)".length)).trim().replace(/\s+/g, " ");
  return { body, critical: true };
}

/** Match one chunk against the file-existence cue shapes. Pure. */
function criteriaMatchFileExists(body: string, lowered: string): CriterionLineHint | null {
  const endings = [" exists", " is created", " is present"];
  for (const ending of endings) {
    if (lowered.endsWith(ending)) {
      const path = criteriaStripQuotes(body.slice(0, body.length - ending.length));
      if (path.length === 0) {
        return null;
      }
      return {
        raw: body,
        kind: "file-exists",
        description: body,
        params: { path },
        critical: false,
      };
    }
  }
  return null;
}

/** Match one chunk against the contains cues (file and output). Pure. */
function criteriaMatchContains(body: string, lowered: string): CriterionLineHint | null {
  const outputShape = lowered.indexOf("output contains ");
  if (outputShape !== -1) {
    const needle = criteriaStripQuotes(body.slice(outputShape + "output contains ".length));
    return needle.length === 0
      ? null
      : { raw: body, kind: "output-contains", description: body, params: { needle }, critical: false };
  }
  const word = lowered.includes(" contains ") ? " contains " : "";
  if (word.length === 0) {
    return null;
  }
  const split = lowered.indexOf(word);
  const left = body.slice(0, split).trim();
  const needle = criteriaStripQuotes(body.slice(split + word.length));
  if (left.length === 0 || needle.length === 0) {
    return null;
  }
  if (left === "the output") {
    return { raw: body, kind: "output-contains", description: body, params: { needle }, critical: false };
  }
  return {
    raw: body,
    kind: "file-contains",
    description: body,
    params: { path: left, needle },
    critical: false,
  };
}

/** Match one chunk against the command-success cue shapes. Pure. */
function criteriaMatchCommandOk(body: string, lowered: string): CriterionLineHint | null {
  const endings = [" exits 0", " exits zero", " exits with 0", " succeeds", " passes"];
  for (const ending of endings) {
    if (lowered.endsWith(ending)) {
      const command = body.slice(0, body.length - ending.length).trim();
      if (command.length === 0) {
        return null;
      }
      return {
        raw: body,
        kind: "command-succeeds",
        description: body,
        params: { command, expectExit: "0" },
        critical: false,
      };
    }
  }
  return null;
}

/** Match one chunk against the output-prints cue shapes. Pure. */
function criteriaMatchOutputPrints(body: string, lowered: string): CriterionLineHint | null {
  const words = [" outputs ", " prints "];
  for (const word of words) {
    const split = lowered.indexOf(word);
    if (split !== -1) {
      const command = body.slice(0, split).trim();
      const needle = criteriaStripQuotes(body.slice(split + word.length));
      if (command.length === 0 || needle.length === 0) {
        return null;
      }
      return {
        raw: body,
        kind: "output-contains",
        description: body,
        params: { command, needle },
        critical: false,
      };
    }
  }
  return null;
}

/** Match one chunk against the url cue shapes. Pure. */
function criteriaMatchUrl(body: string, lowered: string): CriterionLineHint | null {
  const endings = [" loads", " responds", " returns 200"];
  for (const ending of endings) {
    if (lowered.endsWith(ending)) {
      const url = body.slice(0, body.length - ending.length).trim();
      if (url.length === 0) {
        return null;
      }
      return {
        raw: body,
        kind: "url-loads",
        description: body,
        params: { url },
        critical: false,
      };
    }
  }
  return null;
}

/** Match one chunk against the text-matches cue shape. Pure. */
function criteriaMatchTextMatches(body: string, lowered: string): CriterionLineHint | null {
  const word = " matches ";
  const split = lowered.indexOf(word);
  if (split === -1) {
    return null;
  }
  const pattern = criteriaStripQuotes(body.slice(split + word.length));
  if (pattern.length === 0) {
    return null;
  }
  return {
    raw: body,
    kind: "text-matches",
    description: body,
    params: { pattern },
    critical: false,
  };
}

/** Match one chunk against the count cue shapes. Pure. */
function criteriaMatchCount(body: string, lowered: string): CriterionLineHint | null {
  const reaches = lowered.indexOf(" reaches ");
  if (reaches !== -1) {
    const tail = lowered.slice(reaches + " reaches ".length);
    const numberMatch = tail.match(/(\d+)\s*$/);
    if (numberMatch === null) {
      return null;
    }
    return {
      raw: body,
      kind: "count-reaches",
      description: body,
      params: { target: numberMatch[1] ?? "0" },
      critical: false,
    };
  }
  const thereAre = lowered.match(/^when there are (\d+)\s+/);
  if (thereAre !== null) {
    return {
      raw: body,
      kind: "count-reaches",
      description: body,
      params: { target: thereAre[1] ?? "0" },
      critical: false,
    };
  }
  return null;
}

/** Parse one criterion chunk into a hint. Pure. Same chunk, same hint, every time. */
export function parseCriterionChunk(chunk: string): CriterionChunkResult {
  const trimmed = chunk.trim();
  const must = criteriaMustOf(trimmed);
  const body = must.body;
  const lowered = body.toLowerCase();
  if (!lowered.startsWith("when ")) {
    return {
      hint: null,
      issue: `Say each criterion as a 'when' line: 'when the report file exists', 'when npm test exits 0', 'when the docs page loads'. '${trimmed}' does not start with when.`,
    };
  }
  const inner = body.slice("when ".length);
  const innerLowered = lowered.slice("when ".length);
  const exists = criteriaMatchFileExists(inner, innerLowered);
  if (exists !== null) {
    return { hint: applyCritical(withFullLine(exists, body), must.critical), issue: "" };
  }
  const contains = criteriaMatchContains(inner, innerLowered);
  if (contains !== null) {
    return { hint: applyCritical(withFullLine(contains, body), must.critical), issue: "" };
  }
  const commandOk = criteriaMatchCommandOk(inner, innerLowered);
  if (commandOk !== null) {
    return { hint: applyCritical(withFullLine(commandOk, body), must.critical), issue: "" };
  }
  const outputPrints = criteriaMatchOutputPrints(inner, innerLowered);
  if (outputPrints !== null) {
    return { hint: applyCritical(withFullLine(outputPrints, body), must.critical), issue: "" };
  }
  const url = criteriaMatchUrl(inner, innerLowered);
  if (url !== null) {
    return { hint: applyCritical(withFullLine(url, body), must.critical), issue: "" };
  }
  const textMatches = criteriaMatchTextMatches(inner, innerLowered);
  if (textMatches !== null) {
    return { hint: applyCritical(withFullLine(textMatches, body), must.critical), issue: "" };
  }
  const count = criteriaMatchCount(inner, innerLowered);
  if (count !== null) {
    return { hint: applyCritical(withFullLine(count, body), must.critical), issue: "" };
  }
  return {
    hint: {
      raw: body,
      kind: "custom-check",
      description: body,
      params: { check: inner },
      critical: must.critical,
    },
    issue: "",
  };
}

/** Copy a hint with its critical flag applied. Pure. */
function applyCritical(hint: CriterionLineHint, critical: boolean): CriterionLineHint {
  return critical ? { ...hint, critical: true } : hint;
}

/** Copy a hint so its raw and description carry the full 'when' line the user said. Pure. */
function withFullLine(hint: CriterionLineHint, body: string): CriterionLineHint {
  return { ...hint, raw: body, description: body };
}

/** Parse a whole criteria line into hints and issues. Pure. */
export function parseCriterionLines(line: string): {
  readonly hints: readonly CriterionLineHint[];
  readonly issues: readonly string[];
} {
  const hints: CriterionLineHint[] = [];
  const issues: string[] = [];
  for (const chunk of criteriaChunks(line)) {
    const result = parseCriterionChunk(chunk);
    if (result.hint !== null) {
      hints.push(result.hint);
    } else {
      issues.push(result.issue);
    }
  }
  return { hints, issues };
}

/** Parse one /goal criteria argument line. Pure. Same input, same verdict, every time. */
export function parseCriteriaLine(line: string): { readonly ok: boolean; readonly goal?: string; readonly issue?: string } {
  const trimmed = line.trim();
  if (trimmed.length === 0) {
    return {
      ok: false,
      issue: "List the criteria as 'when' lines: 'when the report file exists; when npm test exits 0; when the docs page loads'. What counts as done?",
    };
  }
  const parsed = parseCriterionLines(trimmed);
  if (parsed.hints.length === 0) {
    return { ok: false, issue: parsed.issues[0] ?? "No criteria parsed. Say each one as a 'when' line." };
  }
  if (parsed.issues.length > 0) {
    return { ok: false, issue: parsed.issues[0] };
  }
  return { ok: true, goal: parsed.hints.map((hint) => hint.description).join("; ") };
}

// ---------------------------------------------------------------------------
// The command.
// ---------------------------------------------------------------------------

/** The /goal criteria slash command. */
export const criteriaCommand: DriveSlashCommand = {
  command: "/goal criteria",
  aliases: ["/criteria"],
  mode: "goal-drive",
  summary:
    "Hand over acceptance criteria as plain 'when' lines; each line becomes a kind hint with params that the criteria family compiles into checks the loop verifies.",
  grammar: [
    "/goal criteria <list> — one or more 'when' lines, separated by semicolons, newlines, or ', when'.",
    "Known shapes: 'when <file> exists', 'when <command> exits 0', 'when <url> loads', plus contains, outputs, matches, and reaches shapes.",
    "Anything after 'when' that no cue recognizes stays a custom check; the parse never guesses a kind.",
    "Mark a line '(must)' to make its failure stop the loop.",
  ],
  opensSession: false,
  note:
    "The command opens no session and changes no goal. Criteria attach to the active session or wait staged until one opens; the parse produces hints, and the criteria family owns the compiled verifiers.",
  parse: parseCriteriaLine,
};

// ---------------------------------------------------------------------------
// Worked examples, annotated.
// ---------------------------------------------------------------------------

/** One worked criteria parse with its expected hints and the note. */
export interface CriteriaParseExample {
  readonly input: string;
  readonly ok: boolean;
  readonly kinds: readonly string[];
  readonly issue: string;
  readonly why: string;
}

/** Worked parseCriteriaLine examples, positive and negative, each annotated. */
export const criteriaParseExamples: readonly CriteriaParseExample[] = [
  {
    input: "when the report file exists",
    ok: true,
    kinds: ["file-exists"],
    issue: "",
    why: "The existence ending maps to file-exists with path 'the report file'.",
  },
  {
    input: "when npm test exits 0",
    ok: true,
    kinds: ["command-succeeds"],
    issue: "",
    why: "Exit phrase implies expectExit 0 and command 'npm test'.",
  },
  {
    input: "when the docs page loads",
    ok: true,
    kinds: ["url-loads"],
    issue: "",
    why: "The loads ending maps to url-loads; the fetch goes through the lens gate at verify time.",
  },
  {
    input: "when the readme contains 'npm install'; when migrated files reaches 42",
    ok: true,
    kinds: ["file-contains", "count-reaches"],
    issue: "",
    why: "Two chunks split on the semicolon; quotes around the needle are stripped.",
  },
  {
    input: "when the changelog matches ^2\\.\\d+\\.\\d+$ (must)",
    ok: true,
    kinds: ["text-matches"],
    issue: "",
    why: "The must marker sets critical true and is removed from the description.",
  },
  {
    input: "when the build outputs 0 errors, when the summary is present",
    ok: true,
    kinds: ["output-contains", "file-exists"],
    issue: "",
    why: "The ', when' boundary splits the list; a plain comma inside one line would not.",
  },
  {
    input: "when the diagram reads left to right",
    ok: true,
    kinds: ["custom-check"],
    issue: "",
    why: "No cue fits, so the honest fallback is a custom check kept verbatim.",
  },
  {
    input: "report exists",
    ok: false,
    kinds: [],
    issue: "Say each criterion as a 'when' line: 'when the report file exists', 'when npm test exits 0', 'when the docs page loads'. 'report exists' does not start with when.",
    why: "A criterion is a condition; the line must open with when to be one.",
  },
  {
    input: "",
    ok: false,
    kinds: [],
    issue: "List the criteria as 'when' lines: 'when the report file exists; when npm test exits 0; when the docs page loads'. What counts as done?",
    why: "Empty rest asks for the list instead of staging an empty set.",
  },
  {
    input: "when the report file exists; the build is green",
    ok: false,
    kinds: [],
    issue: "Say each criterion as a 'when' line: 'when the report file exists', 'when npm test exits 0', 'when the docs page loads'. 'the build is green' does not start with when.",
    why: "One bad chunk fails the whole parse, and the first failing chunk is the one named.",
  },
];

// ---------------------------------------------------------------------------
// Lookups and counts (pure).
// ---------------------------------------------------------------------------

/** Fetch one cue by id. Pure. */
export function criterionCueById(id: string): CriterionCue | undefined {
  return criterionCues.find((cue) => cue.id === id);
}

/** The kinds the cue table can hint, in match order, deduplicated. Pure. */
export function criteriaHintableKinds(): readonly CriterionKindValue[] {
  const out: CriterionKindValue[] = [];
  for (const cue of criterionCues) {
    if (!out.includes(cue.kind)) {
      out.push(cue.kind);
    }
  }
  return out;
}

/** All param keys this parse fills for one kind, in table order. Pure. */
export function criteriaKeysForKind(kind: CriterionKindValue): readonly CriteriaParamKeyRow[] {
  return criteriaParamKeys.filter((row) => row.kind === kind);
}

/** Count of cues, derived from the table. */
export const criteriaCueCount: number = criterionCues.length;

/** Count of param key rows, derived from the contract table. */
export const criteriaParamKeyCount: number = criteriaParamKeys.length;

/** Count of worked examples, derived from the example table. */
export const criteriaExampleCount: number = criteriaParseExamples.length;
