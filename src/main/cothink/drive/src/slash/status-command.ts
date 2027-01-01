/**
 * ----------------------------------------------------------------------------
 *
 * /goal status: the read-only window into a run. No session action, no state
 * change; the reply is the session report lines, shaped by the requested
 * focus.
 *
 */

import type { DriveSlashCommand } from '../types';

// ---------------------------------------------------------------------------
// Prose constants.
// ---------------------------------------------------------------------------

/** Display name of this command family. */
export const statusCommandName: string = "Status Command";

/** What this command exists to do, in one real sentence. */
export const statusCommandPurpose: string =
  "The status command reads the active drive session and replies with the session report lines: goal, state, criteria, steps, stall, and the next action, with nothing else attached.";

/** Why status never touches the session. */
export const statusReadonlyNote: string =
  "Status is read-only by law. It opens no session, advances no tick, clears no stall, and touches no criterion; a status check leaves the session exactly as it found it.";

/** What the reply is. */
export const statusReplyNote: string =
  "The reply is the session report lines, nothing more. One line per fact, in report order, no preamble and no summary paragraph on top — the session already narrated its milestones; status restates the record.";

/** What happens with no active session. */
export const statusIdleNote: string =
  "With no active session, the reply is one line saying so, plus the last closed session's final line if one exists. There is nothing to decorate and no error to raise.";

/** Why focus words exist. */
export const statusFocusNote: string =
  "A focus word narrows the report to the lines the user asked about. Default focus is full: the whole report, in order. Focus never reorders facts; it only drops lines.";

/** What status refuses to do. */
export const statusForecastNote: string =
  "Status reports the record, not the future. It will not estimate a finish time, promise a criterion will pass, or guess at a cause; causes come from the loop's stall report, estimates are the user's call to request.";

/** The honesty clause. */
export const statusHonestyNote: string =
  "Every status line comes from the session record: counts are counts, states are states, and unverified criteria read as unverified. A status check that flatters is a bug.";

// ---------------------------------------------------------------------------
// Focus words: how the user narrows the report.
// ---------------------------------------------------------------------------

/** One focus word with the lines it keeps. */
export interface StatusFocus {
  readonly word: string;
  readonly keeps: readonly string[];
  readonly note: string;
}

/** The focus words the parse accepts, in catalog order. */
export const statusFocusWords: readonly StatusFocus[] = [
  {
    word: "full",
    keeps: ["goal", "state", "criteria-summary", "criteria-detail", "steps-done", "active-step", "stall", "checkpoint", "next-action"],
    note: "The default when no focus word is given; the whole report in order.",
  },
  {
    word: "brief",
    keeps: ["goal", "state", "next-action"],
    note: "Three lines for a drive-by glance between tasks.",
  },
  {
    word: "criteria",
    keeps: ["goal", "criteria-summary", "criteria-detail"],
    note: "What counts as done and what has been verified so far.",
  },
  {
    word: "steps",
    keeps: ["goal", "steps-done", "active-step"],
    note: "The plan and where execution stands inside it.",
  },
  {
    word: "stalls",
    keeps: ["stall", "active-step"],
    note: "Where the loop is stuck and what has been tried so far.",
  },
  {
    word: "next",
    keeps: ["state", "next-action"],
    note: "Only the state and the immediate next move.",
  },
];

/** One shared focus map, built once at module load. */
const STATUS_FOCUS: ReadonlyMap<string, StatusFocus> = new Map<string, StatusFocus>(
  statusFocusWords.map((focus) => [focus.word, focus]),
);

// ---------------------------------------------------------------------------
// Report lines: the shapes the reply follows, in order.
// ---------------------------------------------------------------------------

/** One session report line with its slot list and note. */
export interface StatusReportLine {
  readonly id: string;
  readonly line: string;
  readonly slots: readonly string[];
  readonly note: string;
}

/** The session report lines, in reply order. */
export const statusReportLines: readonly StatusReportLine[] = [
  {
    id: "goal",
    line: "Goal: {goal}",
    slots: ["goal"],
    note: "The stated outcome, verbatim from the opening line, never paraphrased.",
  },
  {
    id: "state",
    line: "State: {status} — {stateDetail}",
    slots: ["status", "stateDetail"],
    note: "The DriveStatus value plus one clause on what that means right now.",
  },
  {
    id: "criteria-summary",
    line: "Criteria: {verifiedCount} of {criteriaCount} verified.",
    slots: ["verifiedCount", "criteriaCount"],
    note: "Counts only; the detail lines carry the specifics.",
  },
  {
    id: "criteria-detail",
    line: "{criterionId}: {description} — {lastDetail}",
    slots: ["criterionId", "description", "lastDetail"],
    note: "One line per criterion, in session order, with the last check's detail.",
  },
  {
    id: "steps-done",
    line: "Steps: {doneCount} of {stepCount} done.",
    slots: ["doneCount", "stepCount"],
    note: "Counts completed steps against the current plan.",
  },
  {
    id: "active-step",
    line: "Working on: {activeStepTitle} (attempt {attemptCount}).",
    slots: ["activeStepTitle", "attemptCount"],
    note: "The step in flight and its attempt number, so a stall is visible at a glance.",
  },
  {
    id: "stall",
    line: "Stall: {stallLevel}, {attempts} attempts, last tactic: {lastTactic}.",
    slots: ["stallLevel", "attempts", "lastTactic"],
    note: "Only present when the stall level is not none; absent means the loop is moving.",
  },
  {
    id: "checkpoint",
    line: "Last checkpoint: {checkpointNote} at {checkpointAt}.",
    slots: ["checkpointNote", "checkpointAt"],
    note: "The most recent checkpoint note; helps a resumed user re-orient.",
  },
  {
    id: "next-action",
    line: "Next: {nextAction}",
    slots: ["nextAction"],
    note: "One concrete move; on an ask, this is the question only the user can answer.",
  },
  {
    id: "idle",
    line: "No active session. {lastClosedLine}",
    slots: ["lastClosedLine"],
    note: "The no-session reply: one line, plus the last closed session's final line when one exists.",
  },
];

// ---------------------------------------------------------------------------
// Parse helpers (pure).
// ---------------------------------------------------------------------------

/** Strip trailing sentence punctuation from a normalized line. Pure. */
function statusStripTrailingSentenceMarks(value: string): string {
  let out = value;
  for (;;) {
    const last = out.charAt(out.length - 1);
    if (out.length > 0 && (last === "." || last === "?")) {
      out = out.slice(0, -1);
      continue;
    }
    break;
  }
  return out;
}

/** Normalize a line for matching: trim, lowercase, strip edge punctuation, collapse spaces. Pure. */
function statusNormalized(line: string): string {
  return statusStripTrailingSentenceMarks(line.trim().toLowerCase()).replace(/\s+/g, " ");
}

/** Resolve the focus word from one status argument line. Pure. */
export function statusFocusOf(line: string): { readonly found: boolean; readonly word: string; readonly unknown: string } {
  const normalized = statusNormalized(line);
  if (normalized.length === 0) {
    return { found: true, word: "full", unknown: "" };
  }
  const direct = STATUS_FOCUS.get(normalized);
  if (direct !== undefined) {
    return { found: true, word: normalized, unknown: "" };
  }
  const first = normalized.split(" ")[0] ?? normalized;
  const head = STATUS_FOCUS.get(first);
  if (head !== undefined) {
    return { found: true, word: first, unknown: "" };
  }
  return { found: false, word: "", unknown: normalized };
}

/** The issue for a line whose focus word is not in the catalog. Pure. */
export function statusIssueFor(line: string): string | null {
  const focus = statusFocusOf(line);
  if (focus.found) {
    return null;
  }
  return `Unknown focus '${focus.unknown}'. Status takes full, brief, criteria, steps, stalls, or next — or nothing, which means full.`;
}

/** Parse one status argument line. Pure. Same input, same verdict, every time. */
export function parseStatusLine(line: string): { readonly ok: boolean; readonly goal?: string; readonly issue?: string } {
  const normalized = statusNormalized(line);
  const issue = statusIssueFor(normalized);
  if (issue !== null) {
    return { ok: false, issue };
  }
  const focus = statusFocusOf(normalized);
  return { ok: true, goal: focus.word };
}

// ---------------------------------------------------------------------------
// The command.
// ---------------------------------------------------------------------------

/** The /goal status slash command. */
export const statusCommand: DriveSlashCommand = {
  command: "/goal status",
  aliases: ["/status"],
  mode: "goal-drive",
  summary:
    "Read the active drive session and reply with the session report lines: goal, state, criteria, steps, stall, and the next action, with no session action taken.",
  grammar: [
    "/goal status [focus] — focus is one of full, brief, criteria, steps, stalls, next.",
    "No focus word means full: the whole report in order.",
    "The reply is the report lines and nothing else; no preamble, no summary paragraph on top.",
    "With no active session the reply is one idle line plus the last closed session's final line.",
  ],
  opensSession: false,
  note:
    "Status is read-only by law: it opens no session, advances no tick, and clears no stall. Every line comes from the session record, unverified criteria read as unverified, and the reply forecasts nothing.",
  parse: parseStatusLine,
};

// ---------------------------------------------------------------------------
// Focus-by-line matrix: which focus keeps which lines, as data.
// ---------------------------------------------------------------------------

/** One matrix row: a focus word and the report line ids it keeps. */
export interface StatusFocusRow {
  readonly focus: string;
  readonly keeps: readonly string[];
}

/** The focus matrix, derived from the focus catalog, in catalog order. Pure. */
export function statusFocusMatrix(): readonly StatusFocusRow[] {
  return statusFocusWords.map((focus) => ({ focus: focus.word, keeps: focus.keeps }));
}

/** Resolve the report line ids a focus keeps. Pure. */
export function statusLinesForFocus(word: string): readonly string[] {
  const focus = STATUS_FOCUS.get(word.trim().toLowerCase());
  if (focus !== undefined) {
    return focus.keeps;
  }
  const full = STATUS_FOCUS.get("full");
  return full === undefined ? [] : full.keeps;
}

/** Fetch one report line shape by id. Pure. */
export function statusLineById(id: string): StatusReportLine | undefined {
  return statusReportLines.find((row) => row.id === id);
}

// ---------------------------------------------------------------------------
// Narration rules: how the report lines are phrased, as data.
// ---------------------------------------------------------------------------

/** One narration rule the report lines follow. */
export interface StatusNarrationRule {
  readonly rule: string;
  readonly detail: string;
  readonly example: string;
}

/** The narration rules, in the order they shape the reply. */
export const statusNarrationRules: readonly StatusNarrationRule[] = [
  {
    rule: "record over mood",
    detail: "Every line reads from the session record; if the record says two of five, the reply says two of five, never 'most'.",
    example: "Criteria: 2 of 5 verified.",
  },
  {
    rule: "unverified stays unverified",
    detail: "A criterion the loop has not checked reads as unverified, with no softer word; optimism is not a status.",
    example: "criteria-3: the changelog carries the version line — unverified",
  },
  {
    rule: "counts get numbers",
    detail: "Counts are digits, not adverbs; 'several', 'a few', and 'mostly' do not appear in a status line.",
    example: "Steps: 3 of 6 done.",
  },
  {
    rule: "stalls say the level and the last tactic",
    detail: "A stall line names the escalation level, the attempt count, and the last tactic tried, so the user can judge in one line.",
    example: "Stall: escalating, 3 attempts, last tactic: shrink-the-step.",
  },
  {
    rule: "the next action is one move",
    detail: "The next-action line carries one concrete move; on an ask, the move is the question only the user can answer.",
    example: "Next: ask which of the two vendors is the target for the migration.",
  },
  {
    rule: "no forecast lines",
    detail: "The report carries no finish-time estimates and no promises about criteria; forecasts are the user's call to request, not the status's to volunteer.",
    example: "n/a — if it is not in the record, it is not in the reply",
  },
];

// ---------------------------------------------------------------------------
// Worked examples, annotated.
// ---------------------------------------------------------------------------

/** One worked status parse with its expected result and the note. */
export interface StatusParseExample {
  readonly input: string;
  readonly ok: boolean;
  readonly goal: string;
  readonly issue: string;
  readonly why: string;
}

/** Worked parseStatusLine examples, positive and negative, each annotated. */
export const statusParseExamples: readonly StatusParseExample[] = [
  {
    input: "",
    ok: true,
    goal: "full",
    issue: "",
    why: "No focus word means full: the whole report in order, no session action.",
  },
  {
    input: "brief",
    ok: true,
    goal: "brief",
    issue: "",
    why: "Focus narrows the reply to goal, state, next — three lines for a drive-by glance.",
  },
  {
    input: "criteria",
    ok: true,
    goal: "criteria",
    issue: "",
    why: "Criteria focus keeps the summary and one line per criterion with its last check detail.",
  },
  {
    input: "steps please",
    ok: true,
    goal: "steps",
    issue: "",
    why: "The first word carries the focus; the rest is politeness the parse ignores.",
  },
  {
    input: "next",
    ok: true,
    goal: "next",
    issue: "",
    why: "Next keeps the state and the one immediate move, nothing else.",
  },
  {
    input: "eta",
    ok: false,
    goal: "",
    issue: "Unknown focus 'eta'. Status takes full, brief, criteria, steps, stalls, or next — or nothing, which means full.",
    why: "Status forecasts nothing; an unknown focus word is refused with the valid list.",
  },
  {
    input: "guess when it finishes",
    ok: false,
    goal: "",
    issue: "Unknown focus 'guess when it finishes'. Status takes full, brief, criteria, steps, stalls, or next — or nothing, which means full.",
    why: "The miss echoes the line so the user sees exactly what was refused.",
  },
  {
    input: "STALLS",
    ok: true,
    goal: "stalls",
    issue: "",
    why: "Normalization lowercases before lookup, so casing never changes the focus.",
  },
  {
    input: "full",
    ok: true,
    goal: "full",
    issue: "",
    why: "Naming the default explicitly is allowed; the reply is identical to no focus word.",
  },
  {
    input: "full please",
    ok: true,
    goal: "full",
    issue: "",
    why: "The first word carries the focus; politeness after it is ignored, not parsed.",
  },
  {
    input: "BRIEF.",
    ok: true,
    goal: "brief",
    issue: "",
    why: "Normalization strips the trailing period and lowercases; the focus lands clean.",
  },
  {
    input: "criteria and steps",
    ok: true,
    goal: "criteria",
    issue: "",
    why: "One focus per call: the first word wins, and the rest of the line is ignored by design.",
  },
  {
    input: "vibes",
    ok: false,
    goal: "",
    issue: "Unknown focus 'vibes'. Status takes full, brief, criteria, steps, stalls, or next — or nothing, which means full.",
    why: "The miss echoes the refused word and lists the valid set, in the same line.",
  },
  {
    input: "estimate the finish time",
    ok: false,
    goal: "",
    issue: "Unknown focus 'estimate the finish time'. Status takes full, brief, criteria, steps, stalls, or next — or nothing, which means full.",
    why: "Status forecasts nothing; the refusal is the rule about forecasts, applied at the parse.",
  },
  {
    input: "next",
    ok: true,
    goal: "next",
    issue: "",
    why: "Next keeps the state line and the one immediate move, nothing else.",
  },
];

// ---------------------------------------------------------------------------
// Lookups and counts (pure).
// ---------------------------------------------------------------------------

/** All focus words, flattened, in catalog order. Pure. */
export function statusFocusList(): readonly string[] {
  return statusFocusWords.map((focus) => focus.word);
}

/** Count of focus words, derived from the catalog. */
export const statusFocusCount: number = statusFocusWords.length;

/** Count of report line shapes, derived from the table. */
export const statusReportLineCount: number = statusReportLines.length;

/** Count of worked examples, derived from the example table. */
export const statusExampleCount: number = statusParseExamples.length;

/** Count of narration rules, derived from the rules table. */
export const statusNarrationRuleCount: number = statusNarrationRules.length;
