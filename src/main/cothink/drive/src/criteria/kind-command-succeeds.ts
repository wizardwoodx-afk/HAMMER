/**
 * ----------------------------------------------------------------------------
 *
 * Acceptance criterion kind that passes when one named command has run in the
 * session and exited with the expected code. The exit code is the verdict;
 * the prose around it proves nothing.
 *
 */

import type { CriterionContext, CriterionKindValue, CriterionResult, DriveCriterionKind } from '../types';

// ---------------------------------------------------------------------------
// Prose.
// ---------------------------------------------------------------------------

/** Display name for this criterion kind. */
export const commandSucceedsName: string = "Command Succeeds";

/** What this kind verifies, in one sentence. */
export const commandSucceedsPurpose: string = "Passes when the named command has run in the session and exited with the expected code.";

/** Operator note. */
export const commandSucceedsNote: string = "The exit code is the verdict. Output proves nothing here; the output-contains kind reads output.";

/** Where verification looks first, in prose. */
export const commandSucceedsVerifyOrder: string = "Session last-command first: match the command line, then compare the exit code. Nothing else is consulted.";

/** How this kind usually mis-fires, in prose. */
export const commandSucceedsFailureMode: string = "Argument drift breaks exact matches: a run of \"npm test -- --filter auth\" fails a criterion written for \"npm test\" under exact mode. Use prefix mode when flags legitimately vary between attempts.";

/** How the loop should escalate against this kind, in prose. */
export const commandSucceedsStallBehavior: string = "A repeated nonzero exit is a real failure, not noise. Change the command or fix the cause; never re-run the same line and hope.";

/** Id note for criteria built from this kind. */
export const commandSucceedsIdNote: string = "Criteria built from this kind get ids like c-command-succeeds-3, one sequence per session.";

/** The criterion string form the builder parses for this kind. */
export const commandSucceedsCriterionForm: string = "command-succeeds :: <description> :: command=\"<line>\"; exitCode=\"<int>\"; match=\"<exact|prefix|contains>\"";

/** Match mode note: when each mode earns its keep. */
export const commandSucceedsMatchModesNote: string = "Exact is the default because a criterion should name the run it will accept; prefix earns its keep when the loop legitimately appends flags, and contains only for tools that rewrap their invocation line.";

/** Transcript note: what this kind does and does not read from a run. */
export const commandSucceedsTranscriptNote: string = "The transcript record carries the command line, the exit code, and the output lines; this kind reads the first two and leaves the third to output-contains and count-reaches.";

// ---------------------------------------------------------------------------
// Param catalog.
// ---------------------------------------------------------------------------

/** One param this kind reads, with its build-time meaning. */
export interface CommandSucceedsParamEntry {
  readonly key: string;
  readonly required: boolean;
  readonly meaning: string;
  readonly defaultValue: string;
}

/** Params this kind reads. Params outside this catalog are rejected at build time. */
export const commandSucceedsParamEntries: readonly CommandSucceedsParamEntry[] = [
  {
    key: "command",
    required: true,
    meaning: "The command line the step must run, compared after whitespace normalization.",
    defaultValue: "",
  },
  {
    key: "exitCode",
    required: false,
    meaning: "The exit code that counts as success, as a decimal integer. 0 means the run ended cleanly.",
    defaultValue: "0",
  },
  {
    key: "match",
    required: false,
    meaning: "How the recorded run is matched against the command param: exact, prefix, or contains.",
    defaultValue: "exact",
  },
];

// ---------------------------------------------------------------------------
// Match modes.
// ---------------------------------------------------------------------------

/** One way a recorded run may match the expected command. */
export interface CommandSucceedsMatchModeEntry {
  readonly mode: string;
  readonly meaning: string;
}

/** Match modes this kind understands, in the order they are documented. */
export const commandSucceedsMatchModes: readonly CommandSucceedsMatchModeEntry[] = [
  { mode: "exact", meaning: "Normalized command lines are equal, character for character." },
  { mode: "prefix", meaning: "The recorded run starts with the expected command; trailing flags are allowed." },
  { mode: "contains", meaning: "The recorded run includes the expected command anywhere in the line." },
];

/** The match mode used when the param is absent. */
export const commandSucceedsDefaultMatchMode: string = "exact";

/** Mode strings this kind accepts. */
export const commandSucceedsKnownMatchModes: readonly string[] =
  commandSucceedsMatchModes.map((entry) => entry.mode);

/** Defaults applied when a param is absent. */
export const commandSucceedsDefaults = {
  exitCode: "0",
  match: commandSucceedsDefaultMatchMode,
} as const;

/** Detail lines are clipped to this many characters. */
export const commandSucceedsMaxDetailLength: number = 280;

// ---------------------------------------------------------------------------
// Exit code catalog.
// ---------------------------------------------------------------------------

/** One documented exit code and how this kind reads it. */
export interface CommandSucceedsExitCodeEntry {
  readonly code: number;
  readonly reading: string;
  readonly note: string;
}

/** Common exit codes, so stall reports can name the cause instead of the number. */
export const commandSucceedsExitCodeMeanings: readonly CommandSucceedsExitCodeEntry[] = [
  { code: 0, reading: "clean exit", note: "The run ended as the tool intended. The only code this kind accepts by default." },
  { code: 1, reading: "general failure", note: "An ordinary failure: a failed test, a missing file, a bad flag. Read the tail of the output." },
  { code: 2, reading: "usage failure", note: "Misuse of the command itself: wrong arguments or a parse error. Fix the command, not the code." },
  { code: 126, reading: "not executable", note: "The command was found but could not be run. Check permissions before looping." },
  { code: 127, reading: "command not found", note: "Nothing ran. The name is misspelled or the tool is not installed in the session." },
  { code: 130, reading: "interrupted", note: "The run stopped on an interrupt. Usually a person or a watchdog, not the work." },
  { code: 137, reading: "killed", note: "The process was killed, often by a memory or time limit. The work did not finish." },
  { code: 143, reading: "terminated", note: "A polite kill arrived. Treat it like an interrupt and re-run under the same criterion." },
];

/** Human reading for one exit code, from the catalog. */
export function commandSucceedsExitCodeReading(code: number): string {
  const entry = commandSucceedsExitCodeMeanings.find((candidate) => candidate.code === code);
  return entry ? entry.reading : "nonzero exit";
}

/** Operator guidance for one exit code, from the catalog. */
export function commandSucceedsExitCodeNote(code: number): string {
  const entry = commandSucceedsExitCodeMeanings.find((candidate) => candidate.code === code);
  return entry ? entry.note : "An undocumented code; read the run output before deciding the next move.";
}

/** Reading and guidance for one exit code, joined for stall reports. */
export function commandSucceedsExplainExit(code: number): string {
  return commandSucceedsExitCodeReading(code) + " — " + commandSucceedsExitCodeNote(code);
}

// ---------------------------------------------------------------------------
// Exit code families.
// ---------------------------------------------------------------------------

/** One family of exit codes, for stall triage at a glance. */
export interface CommandSucceedsExitFamilyEntry {
  readonly family: string;
  readonly codes: readonly number[];
  readonly reading: string;
}

/** Code families, in triage order. Undocumented codes read as failure. */
export const commandSucceedsExitCodeFamilies: readonly CommandSucceedsExitFamilyEntry[] = [
  { family: "success", codes: [0], reading: "The run did what it set out to do." },
  { family: "work-failure", codes: [1], reading: "The tool ran and the work failed; the output names the cause." },
  { family: "usage", codes: [2, 126, 127], reading: "The command itself is wrong, missing, or unrunnable; fix the line." },
  { family: "environment", codes: [137, 143], reading: "The run was stopped from outside; check limits and interrupts." },
];

/** The family one exit code belongs to, for triage. */
export function commandSucceedsExitCodeFamily(code: number): string {
  const family = commandSucceedsExitCodeFamilies.find((entry) => entry.codes.includes(code));
  return family ? family.family : "work-failure";
}

// ---------------------------------------------------------------------------
// Run rendering.
// ---------------------------------------------------------------------------

/** One recorded run, in the shape the transcript keeps. */
export interface CommandSucceedsRunRecord {
  readonly command: string;
  readonly exitCode: number;
  readonly out: readonly string[];
}

/** Render a run record for a stall report: command, exit, output size. */
export function commandSucceedsDescribeRun(run: CommandSucceedsRunRecord): string {
  return quote(commandSucceedsNormalizeCommand(run.command)) + " exited " + String(run.exitCode) +
    " with " + String(run.out.length) + " lines of output (" + commandSucceedsExitCodeReading(run.exitCode) + ")";
}

// ---------------------------------------------------------------------------
// Pure helpers.
// ---------------------------------------------------------------------------

/** Quote a value for a detail line. */
function quote(value: string): string {
  return '"' + value + '"';
}

/** Collapse whitespace runs so a criterion and a transcript compare fairly. */
export function commandSucceedsNormalizeCommand(raw: string): string {
  return raw.trim().replace(/\s+/g, " ");
}

/** Parse an exit code param. Returns null when the value is not an integer. */
export function commandSucceedsParseExitCode(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^[+-]?\d+$/.test(trimmed)) return null;
  const parsed = Number.parseInt(trimmed, 10);
  return Number.isNaN(parsed) ? null : parsed;
}

/** Parse the match mode param. Returns null when the value is not a known mode. */
export function commandSucceedsParseMatchMode(raw: string | undefined): string | null {
  const candidate = (raw ?? commandSucceedsDefaults.match).trim().toLowerCase();
  return commandSucceedsKnownMatchModes.includes(candidate) ? candidate : null;
}

/** Test one recorded run against the expected command under a match mode. */
export function commandSucceedsMatchesMode(expected: string, ran: string, mode: string): boolean {
  if (mode === "prefix") return ran.startsWith(expected);
  if (mode === "contains") return ran.includes(expected);
  return ran === expected;
}

/** The verb a detail line uses for a match mode. */
function commandSucceedsMatchVerb(mode: string): string {
  if (mode === "prefix") return "start with";
  if (mode === "contains") return "include";
  return "equal";
}

/** Clip a detail line to the house detail budget. */
export function commandSucceedsClipDetail(detail: string): string {
  return detail.length <= commandSucceedsMaxDetailLength
    ? detail
    : detail.slice(0, commandSucceedsMaxDetailLength - 1) + "…";
}

// ---------------------------------------------------------------------------
// Verifier.
// ---------------------------------------------------------------------------

/** Unsatisfied result with the detail budget applied. */
function commandSucceedsUnsatisfied(detail: string): CriterionResult {
  return { satisfied: false, detail: commandSucceedsClipDetail(detail) };
}

/** Compile params into a verifier. Pure: same params, same verdicts, forever. */
export function commandSucceedsVerifier(params: Readonly<Record<string, string>>): (ctx: CriterionContext) => CriterionResult {
  const expectedCommand = commandSucceedsNormalizeCommand(params.command ?? "");
  const expectedExit = commandSucceedsParseExitCode(params.exitCode ?? commandSucceedsDefaults.exitCode);
  const mode = commandSucceedsParseMatchMode(params.match);

  return (ctx: CriterionContext): CriterionResult => {
    if (expectedCommand.length === 0) {
      return commandSucceedsUnsatisfied("param \"command\" is missing or empty; there is nothing to match a run against.");
    }
    if (expectedExit === null) {
      return commandSucceedsUnsatisfied("param \"exitCode\" is " + quote(params.exitCode ?? "") + ", which is not an integer; use codes like 0 or 1.");
    }
    if (mode === null) {
      return commandSucceedsUnsatisfied("param \"match\" is " + quote(params.match ?? "") + "; known modes are " + commandSucceedsKnownMatchModes.join(", ") + ".");
    }
    const run = ctx.lastCommand;
    if (!run) {
      return commandSucceedsUnsatisfied("no command has run in this session yet; run " + quote(expectedCommand) + ", then re-verify.");
    }
    const ran = commandSucceedsNormalizeCommand(run.command);
    if (!commandSucceedsMatchesMode(expectedCommand, ran, mode)) {
      return commandSucceedsUnsatisfied(
        "last run was " + quote(ran) + ", which does not " + commandSucceedsMatchVerb(mode) + " " + quote(expectedCommand) +
        " under " + mode + " mode."
      );
    }
    if (run.exitCode !== expectedExit) {
      return commandSucceedsUnsatisfied(
        quote(expectedCommand) + " ran but exited " + String(run.exitCode) +
        " (" + commandSucceedsExitCodeReading(run.exitCode) + "); expected " + String(expectedExit) + "."
      );
    }
    return {
      satisfied: true,
      detail: quote(ran) + " exited " + String(run.exitCode) + " as required (" + mode + " match) — satisfied.",
    };
  };
}

// ---------------------------------------------------------------------------
// Describe.
// ---------------------------------------------------------------------------

/** Render the params as one human line, for receipts and the console. */
export function commandSucceedsDescribe(params: Readonly<Record<string, string>>): string {
  const expectedCommand = commandSucceedsNormalizeCommand(params.command ?? "");
  const expectedExit = commandSucceedsParseExitCode(params.exitCode ?? commandSucceedsDefaults.exitCode);
  const mode = commandSucceedsParseMatchMode(params.match) ?? commandSucceedsDefaultMatchMode;
  if (expectedCommand.length === 0) {
    return "command-succeeds criterion with no command param; it can never pass.";
  }
  const exitText = expectedExit === null ? "an unreadable exit code" : "exit " + String(expectedExit);
  return "succeeds when " + quote(expectedCommand) + " runs with " + exitText + " (" + mode + " match)";
}

// ---------------------------------------------------------------------------
// Param warnings.
// ---------------------------------------------------------------------------

/** Build-time advisories for suspicious but legal params. Deterministic. */
export function commandSucceedsParamWarnings(params: Readonly<Record<string, string>>): readonly string[] {
  const warnings: string[] = [];
  const command = commandSucceedsNormalizeCommand(params.command ?? "");
  const expectedExit = commandSucceedsParseExitCode(params.exitCode ?? commandSucceedsDefaults.exitCode);
  const mode = commandSucceedsParseMatchMode(params.match);
  if (command.length > 0 && command.includes("&&")) {
    warnings.push("the command chains runs with &&; the transcript records one line, so partial failure is hard to attribute.");
  }
  if (expectedExit !== null && expectedExit !== 0) {
    warnings.push("exitCode " + String(expectedExit) + " treats a failure code as success; that is legal but rare, and worth a note in the description.");
  }
  if (mode === "contains" && command.length > 0 && command.length < 4) {
    warnings.push("a very short command under contains mode matches almost any transcript line.");
  }
  return warnings;
}

// ---------------------------------------------------------------------------
// Worked examples.
// ---------------------------------------------------------------------------

/** One worked example: the goal, the criterion string, and why it verifies. */
export interface CommandSucceedsExample {
  readonly goal: string;
  readonly criterion: string;
  readonly why: string;
}

/** Worked examples used by the console, the goal packs, and the drill harness. */
export const commandSucceedsExamples: readonly CommandSucceedsExample[] = [
  {
    goal: "Run the project test suite until it passes.",
    criterion: "command-succeeds :: the full test suite exits clean :: command=\"npm test\"; exitCode=\"0\"",
    why: "A green suite is defined by its exit code; the words in the output prove nothing.",
  },
  {
    goal: "Provision the local report directory before writing summaries into it.",
    criterion: "command-succeeds :: the setup script reports success :: command=\"./scripts/setup-report-dir.sh\"; exitCode=\"0\"",
    why: "A failed setup would poison every later file check, so the setup run is its own criterion.",
  },
  {
    goal: "Build the app with whatever profile flags the current step appends.",
    criterion: "command-succeeds :: the production build compiles :: command=\"npm run build\"; match=\"prefix\"; exitCode=\"0\"",
    why: "Prefix mode lets the loop append flags between attempts without breaking the criterion.",
  },
  {
    goal: "Treat a lint pass as done only when it reports no fixable findings.",
    criterion: "command-succeeds :: the lint pass ends clean :: command=\"npx lint --max-warnings 0\"; exitCode=\"0\"",
    why: "The flag turns warnings into a nonzero exit, so the code alone carries the whole verdict.",
  },
];

// ---------------------------------------------------------------------------
// Stall hints.
// ---------------------------------------------------------------------------

/** What to try when this kind keeps failing, in escalation order. */
export const commandSucceedsStallHints: readonly string[] = [
  "Read the captured output once before re-running anything; the failure is usually named in the last lines.",
  "If the run never matched, compare the criterion command with the transcript character by character; typos and aliased shells are common.",
  "Exit 2 means fix the command usage; exit 127 means the tool is missing from the session. Do not loop on either.",
  "Change one thing per attempt, then re-verify; two changes make the winning fix unidentifiable.",
  "After three real failures, stop and ask the user; a failing suite is a decision, not a stall.",
];

/** Kinds that pair well with this one on the same step. */
export const commandSucceedsCompanions: readonly string[] = [
  "output-contains",
  "count-reaches",
];

// ---------------------------------------------------------------------------
// Verify notes.
// ---------------------------------------------------------------------------

/** Invariants this verifier keeps. Each one is checked by the drill harness. */
export const commandSucceedsVerifyNotes: readonly string[] = [
  "Pure and deterministic: the verdict depends only on the compiled params and the ctx last-command record.",
  "No host APIs: the transcript is read from ctx, never from a live shell.",
  "Empty or invalid params verify unsatisfied with a named issue; nothing throws.",
  "Detail lines stay inside the house detail budget and never promise the next attempt.",
  "Ids are stable: the id scheme never mixes session sequences between kinds.",
  "Match modes are resolved at compile time, so a verifier never re-reads the param map at verify time.",
];

// ---------------------------------------------------------------------------
// Kind spec.
// ---------------------------------------------------------------------------

/** The drive criterion kind for command success. */
export const commandSucceedsKind: DriveCriterionKind = {
  id: "command-succeeds" as CriterionKindValue,
  name: commandSucceedsName,
  purpose: commandSucceedsPurpose,
  note: commandSucceedsNote,
  paramSpec: commandSucceedsParamEntries.map((entry) => ({
    key: entry.key,
    required: entry.required,
    meaning: entry.meaning,
  })),
  compile: commandSucceedsVerifier,
  example: {
    goal: commandSucceedsExamples[0].goal,
    criterion: commandSucceedsExamples[0].criterion,
  },
};

// ---------------------------------------------------------------------------
// Diagnostics.
// ---------------------------------------------------------------------------

/** Deterministic diagnostics snapshot for the registry and the console. */
export function commandSucceedsDiagnostics(): {
  kind: string;
  name: string;
  params: number;
  requiredParams: number;
  matchModes: number;
  exitCodeNotes: number;
  examples: number;
  ready: boolean;
} {
  return {
    kind: "command-succeeds",
    name: commandSucceedsName,
    params: commandSucceedsParamEntries.length,
    requiredParams: commandSucceedsParamEntries.filter((entry) => entry.required).length,
    matchModes: commandSucceedsMatchModes.length,
    exitCodeNotes: commandSucceedsExitCodeMeanings.length,
    examples: commandSucceedsExamples.length,
    ready: commandSucceedsParamEntries.some((entry) => entry.key === "command" && entry.required)
      && commandSucceedsKnownMatchModes.includes(commandSucceedsDefaults.match)
      && commandSucceedsExamples.length > 0,
  };
}
