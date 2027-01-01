/**
 * ----------------------------------------------------------------------------
 *
 * /goal stop and /stop: the one way a run ends by user hand. Cancel is the
 * user's call, the loop never cancels itself, and the session keeps its
 * receipt when it goes.
 *
 */

import type { DriveSlashCommand } from '../types';

// ---------------------------------------------------------------------------
// Prose constants.
// ---------------------------------------------------------------------------

/** Display name of this command family. */
export const stopCommandName: string = "Stop Command";

/** What this command exists to do, in one real sentence. */
export const stopCommandPurpose: string =
  "The stop command is the user's hand on the switch: it cancels the active drive session cleanly, records why, and leaves the receipt where the work stopped.";

/** The cancel law. */
export const stopAutonomyNote: string =
  "Cancel is always the user's call. The loop stops on its own only at DONE, BLOCKED, or HALTED; it never cancels itself for convenience, and no criterion failure, stall, or budget pause ends a session without saying so.";

/** What happens to the receipt on cancel. */
export const stopReceiptNote: string =
  "A cancelled session keeps its receipt. Every completed step, every verified criterion, and the exact step where work stopped stay in the session record, and the final report says where things stood when the user pulled the cord.";

/** Why the reason rides along. */
export const stopReasonNote: string =
  "Anything after the stop word is the reason, kept verbatim in the cancel note. A reason costs the user two words and buys the resume card its first line.";

/** Why pause is not a stop. */
export const stopPauseNote: string =
  "Pause is not here. A budget pause fires inside the loop, announces itself, and resumes on the next tick; typing stop is the only user action that ends a run early. If the user wants a breather, the answer is the pause announcement, not a cancel.";

/** What the parse does with non-stop input. */
export const stopMissNote: string =
  "The parse accepts only stop intent. Status checks, criteria, and new goals belong to their own commands, and the miss message says which one instead of silently doing the wrong thing.";

/** Why a separate /stop alias exists. */
export const stopAliasNote: string =
  "/stop and /cancel exist because urgency has a short form. They resolve to the same command, same grammar, same receipt rules; there is no separate path where a cancel is softer or stronger.";

/** What happens with no active session. */
export const stopIdleNote: string =
  "Stopping with nothing running is not an error. The reply is one line saying no session is active, and the parse result stays ok so the host never has to special-case it.";

// ---------------------------------------------------------------------------
// Stop intent catalog: words and phrases the parser treats as a cancel.
// ---------------------------------------------------------------------------

/** One cataloged stop word with its class and note. */
export interface StopIntentWord {
  readonly word: string;
  readonly class: "bare" | "polite" | "urgent";
  readonly note: string;
}

/** The single-word stop intents, in catalog order. */
export const stopIntentWords: readonly StopIntentWord[] = [
  { word: "stop", class: "bare", note: "The canonical stop; the shortest sentence that ends a run." },
  { word: "cancel", class: "polite", note: "Same effect as stop; preferred when the user names the session." },
  { word: "abort", class: "urgent", note: "Same effect, hotter tone; the receipt rules do not change." },
  { word: "halt", class: "urgent", note: "User-issued halt; distinct from a safety halt, which the engine issues." },
  { word: "quit", class: "bare", note: "Accepted without comment; the reply stays flat and factual." },
  { word: "end", class: "bare", note: "Usually arrives as 'end the run'; matched as a word or in a phrase." },
  { word: "terminate", class: "urgent", note: "Accepted; recorded as a user cancel, never as a halt." },
  { word: "enough", class: "polite", note: "Colloquial stop; caught so a frustrated line still lands cleanly." },
];

/** One cataloged stop phrase with the note on when it appears. */
export interface StopIntentPhrase {
  readonly phrase: string;
  readonly note: string;
}

/** The multiword stop phrases, matched on the normalized line. */
export const stopIntentPhrases: readonly StopIntentPhrase[] = [
  { phrase: "stop the goal", note: "Names the session directly; parsed as stop with no extra words." },
  { phrase: "cancel the goal", note: "Same shape as stop the goal, polite form." },
  { phrase: "stop the run", note: "Run is the house word for an active session." },
  { phrase: "cancel the run", note: "Polite form of stop the run." },
  { phrase: "stop everything", note: "Ends the active session and is journaled like any other cancel." },
  { phrase: "call it off", note: "Colloquial cancel; the reason, if any, rides in the remainder." },
  { phrase: "never mind", note: "A change of heart is a cancel; the receipt still stands." },
  { phrase: "forget it", note: "Colloquial cancel; the session record keeps what was done." },
  { phrase: "stand down", note: "Requests the loop yield the desk; recorded as a user cancel." },
  { phrase: "end the run", note: "Formal stop; treated identically to the bare word." },
  { phrase: "shut it down", note: "Colloquial stop; slang does not change the receipt rules." },
  { phrase: "that will do", note: "Satisfied-stop: the user considers the work finished; the report still marks criteria unverified, because done is what the ledger says." },
];

/** Words that look like stops but are not, with the redirect each earns. */
export interface StopLookalike {
  readonly word: string;
  readonly note: string;
}

/** The lookalike table, checked after the intent catalog. */
export const stopLookalikes: readonly StopLookalike[] = [
  { word: "pause", note: "A pause is the loop's own budget move; say stop to end the run for good." },
  { word: "wait", note: "Waiting is not stopping; the loop keeps the desk and the next tick still lands." },
  { word: "later", note: "'Later' defers nothing by itself; say stop to end the run, or leave it and the loop keeps working." },
  { word: "retry", note: "A retry is a loop move, not a cancel; the step keeps its escalation ladder." },
  { word: "skip", note: "Skipping a step is a plan edit; say which step to skip, or say stop to end the whole run." },
];

// ---------------------------------------------------------------------------
// Parse helpers (pure).
// ---------------------------------------------------------------------------

/** Strip trailing sentence punctuation from a normalized line. Pure. */
function stopStripTrailingSentenceMarks(value: string): string {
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
function stopNormalized(line: string): string {
  return stopStripTrailingSentenceMarks(line.trim().toLowerCase()).replace(/\s+/g, " ");
}

/** The result of matching a line against the stop catalog. */
export interface StopIntentMatch {
  readonly intent: boolean;
  readonly word: string;
  readonly class: "bare" | "polite" | "urgent" | "phrase" | "none";
  readonly reason: string;
}

/** Detect stop intent in one argument line. Pure. Same input, same verdict. */
export function stopIntentOf(line: string): StopIntentMatch {
  const normalized = stopNormalized(line);
  if (normalized.length === 0) {
    return { intent: false, word: "", class: "none", reason: "empty" };
  }
  const first = normalized.split(" ")[0] ?? normalized;
  for (const entry of stopIntentWords) {
    if (first === entry.word) {
      const rest = normalized.slice(entry.word.length).trim();
      return { intent: true, word: entry.word, class: entry.class, reason: rest };
    }
  }
  for (const phrase of stopIntentPhrases) {
    if (normalized.startsWith(phrase.phrase)) {
      const rest = normalized.slice(phrase.phrase.length).trim();
      return { intent: true, word: phrase.phrase, class: "phrase", reason: rest };
    }
  }
  for (const entry of stopIntentWords) {
    if (normalized.includes(entry.word)) {
      return { intent: true, word: entry.word, class: entry.class, reason: normalized };
    }
  }
  return { intent: false, word: "", class: "none", reason: normalized };
}

/** The issue for a line that does not parse as a stop, including lookalikes. Pure. */
export function stopIssueFor(line: string): string | null {
  const normalized = stopNormalized(line);
  for (const lookalike of stopLookalikes) {
    const first = normalized.split(" ")[0] ?? normalized;
    if (first === lookalike.word) {
      return `${lookalike.note} '/goal stop' cancels the run for good; '/goal status' reports on it.`;
    }
  }
  return "That does not read as a stop. '/goal stop' cancels the active run and keeps the receipt; '/goal status' reports on it; a new '/goal' line opens a different session.";
}

/** Parse one stop argument line. Pure. Same input, same verdict, every time. */
export function parseStopLine(line: string): { readonly ok: boolean; readonly goal?: string; readonly issue?: string } {
  const normalized = stopNormalized(line);
  if (normalized.length === 0) {
    return { ok: true, goal: "stop" };
  }
  const intent = stopIntentOf(normalized);
  if (!intent.intent) {
    return { ok: false, issue: stopIssueFor(normalized) ?? "Not a stop." };
  }
  return { ok: true, goal: "stop" };
}

// ---------------------------------------------------------------------------
// The command.
// ---------------------------------------------------------------------------

/** The /goal stop slash command. */
export const stopCommand: DriveSlashCommand = {
  command: "/goal stop",
  aliases: ["/stop", "/cancel"],
  mode: "goal-drive",
  summary:
    "Cancel the active drive session by user hand: the loop stops, the receipt stays, and the report says exactly where the work stood when it ended.",
  grammar: [
    "/goal stop [reason] — the optional reason rides verbatim into the cancel note.",
    "/stop and /cancel resolve here with the same grammar.",
    "The stop word may be bare, polite, or urgent; the receipt rules do not change with the tone.",
    "Anything that is not stop intent gets redirected, not executed.",
  ],
  opensSession: false,
  note:
    "Cancel is the user's call, and the engine never cancels on its own. The session keeps its receipt: completed steps, verified criteria, and the stopping point all survive the cancel, so a resumed goal starts from the record, not from zero.",
  parse: parseStopLine,
};

// ---------------------------------------------------------------------------
// Cancel report lines: what the host replies after a cancel.
// ---------------------------------------------------------------------------

/** One line of the cancel report with its slot and note. */
export interface StopReportLine {
  readonly id: string;
  readonly line: string;
  readonly note: string;
}

/** The cancel report lines, in reply order. */
export const stopReportLines: readonly StopReportLine[] = [
  {
    id: "stopped",
    line: "Stopped. The goal '{goal}' is cancelled at your hand.",
    note: "States the cancel in one line, no apology padding.",
  },
  {
    id: "steps-done",
    line: "{doneCount} of {stepCount} steps were completed.",
    note: "Counts from the session record, not from memory.",
  },
  {
    id: "criteria",
    line: "{verifiedCount} of {criteriaCount} criteria were verified before the stop.",
    note: "Unverified criteria stay unverified; the receipt does not inherit optimism.",
  },
  {
    id: "stopping-point",
    line: "Work stopped at: {activeStep}.",
    note: "Names the exact step in flight when the stop landed.",
  },
  {
    id: "receipt",
    line: "The receipt stays on record; resuming this goal starts from it, not from zero.",
    note: "One sentence on what survives, per the receipt law.",
  },
];

// ---------------------------------------------------------------------------
// Cancel runbook: what the host does, in order, after a stop parse succeeds.
// ---------------------------------------------------------------------------

/** One runbook step with its action and the note. */
export interface StopRunbookRow {
  readonly order: number;
  readonly action: string;
  readonly note: string;
}

/** The cancel runbook, in execution order. */
export const stopRunbook: readonly StopRunbookRow[] = [
  {
    order: 1,
    action: "Record the stop intent and the reason, verbatim, in the cancel note.",
    note: "The reason is the user's words; the note is where the resume card starts later.",
  },
  {
    order: 2,
    action: "Stop the active step where it is; no partial receipt is invented for it.",
    note: "The in-flight step stays active in the record with its attempts and tactics tried; it does not get marked done it did not finish.",
  },
  {
    order: 3,
    action: "Freeze the session record: steps, criteria states, checkpoints, timestamps.",
    note: "Frozen means frozen; nothing re-evaluates after the cancel, so the receipt says what was true at the stop.",
  },
  {
    order: 4,
    action: "Set the session status to cancelled and stamp the close time.",
    note: "Cancelled is a DriveStatus value, distinct from done, blocked, and halted; the report never blurs the four.",
  },
  {
    order: 5,
    action: "Deliver the cancel report lines, in order, from the record.",
    note: "Stopped line, counts, stopping point, receipt note. No apology padding; a cancel is an ordinary, respected outcome.",
  },
  {
    order: 6,
    action: "Journal the cancel like any other session event.",
    note: "The journal entry says a user cancel happened and nothing more; reasons live in the session record, not the journal prose.",
  },
];

// ---------------------------------------------------------------------------
// Resume contract: what a later run reads from a cancelled session.
// ---------------------------------------------------------------------------

/** One resume-read row: the field a later run reads and what it does with it. */
export interface StopResumeRow {
  readonly field: string;
  readonly use: string;
  readonly note: string;
}

/** What a resumed run reads from the cancelled session, in read order. */
export const stopResumeReads: readonly StopResumeRow[] = [
  {
    field: "goal",
    use: "Offered back to the user as the goal to reopen, verbatim.",
    note: "The user confirms or restates; a resume never silently inherits a goal the user cancelled.",
  },
  {
    field: "steps",
    use: "Done steps stay done; the plan resumes after the last verified step.",
    note: "Work already verified is never redone, and work in flight when the cancel landed is re-planned, not assumed.",
  },
  {
    field: "criteria",
    use: "Verified criteria stay verified; unverified ones re-run their checks.",
    note: "The record decided the first time; a resume trusts the ledger, not memory of it.",
  },
  {
    field: "cancel note",
    use: "The reason and stopping point become the first line of the new resume card.",
    note: "'Cancelled at step 3 — wrong direction' tells the next run where to be careful before it starts.",
  },
  {
    field: "checkpoints",
    use: "The last checkpoint's resume card is offered if the user wants the full context.",
    note: "Checkpoints survive the cancel; they were built for interruptions, and a cancel is one.",
  },
];

// ---------------------------------------------------------------------------
// Worked examples, annotated.
// ---------------------------------------------------------------------------

/** One worked stop parse with its expected result and the note. */
export interface StopParseExample {
  readonly input: string;
  readonly ok: boolean;
  readonly goal: string;
  readonly issue: string;
  readonly why: string;
}

/** Worked parseStopLine examples, positive and negative, each annotated. */
export const stopParseExamples: readonly StopParseExample[] = [
  {
    input: "",
    ok: true,
    goal: "stop",
    issue: "",
    why: "A bare stop with no reason is a valid cancel; the cancel note records it as a bare stop.",
  },
  {
    input: "stop",
    ok: true,
    goal: "stop",
    issue: "",
    why: "The canonical stop word, no reason, no drama.",
  },
  {
    input: "cancel — wrong direction",
    ok: true,
    goal: "stop",
    issue: "",
    why: "The reason after the word rides into the cancel note verbatim.",
  },
  {
    input: "never mind, found it already",
    ok: true,
    goal: "stop",
    issue: "",
    why: "A phrase-class intent; colloquial cancels land the same as formal ones.",
  },
  {
    input: "abort the whole thing",
    ok: true,
    goal: "stop",
    issue: "",
    why: "Urgent class word first; the reply stays flat and the receipt unchanged.",
  },
  {
    input: "stop the run",
    ok: true,
    goal: "stop",
    issue: "",
    why: "First-word match on 'stop' wins before phrase checks; the leftover prose changes nothing about the effect.",
  },
  {
    input: "halt",
    ok: true,
    goal: "stop",
    issue: "",
    why: "Urgent-class word; the record still says user cancel, because a user halt and a safety halt are different animals.",
  },
  {
    input: "end the run, the scope was wrong",
    ok: true,
    goal: "stop",
    issue: "",
    why: "First-word match on 'end'; the reason after it rides verbatim into the cancel note.",
  },
  {
    input: "call it off, the vendor is out of stock",
    ok: true,
    goal: "stop",
    issue: "",
    why: "Phrase-class intent with a reason; the receipt keeps the stopping point either way.",
  },
  {
    input: "quit for now",
    ok: true,
    goal: "stop",
    issue: "",
    why: "'quit' is the intent word; 'for now' is prose the parse ignores and the note keeps.",
  },
  {
    input: "STOP",
    ok: true,
    goal: "stop",
    issue: "",
    why: "Normalization lowercases before matching; a shouted stop is still a stop.",
  },
  {
    input: "pause",
    ok: false,
    goal: "",
    issue: "A pause is the loop's own budget move; say stop to end the run for good. '/goal stop' cancels the run for good; '/goal status' reports on it.",
    why: "Lookalike table redirects the closest wrong word instead of cancelling.",
  },
  {
    input: "wait",
    ok: false,
    goal: "",
    issue: "Waiting is not stopping; the loop keeps the desk and the next tick still lands. '/goal stop' cancels the run for good; '/goal status' reports on it.",
    why: "A wait is not a cancel; the redirect says so before anything stops.",
  },
  {
    input: "how do I check progress",
    ok: false,
    goal: "",
    issue: "That does not read as a stop. '/goal stop' cancels the active run and keeps the receipt; '/goal status' reports on it; a new '/goal' line opens a different session.",
    why: "No intent word anywhere; the miss message offers the right commands instead of guessing.",
  },
  {
    input: "skip the failing step",
    ok: false,
    goal: "",
    issue: "Skipping a step is a plan edit; say which step to skip, or say stop to end the whole run. '/goal stop' cancels the run for good; '/goal status' reports on it.",
    why: "A plan edit is not a session cancel; the lookalike table catches 'skip' first.",
  },
];

// ---------------------------------------------------------------------------
// Lookups and counts (pure).
// ---------------------------------------------------------------------------

/** All stop words, flattened, in catalog order. Pure. */
export function stopWordList(): readonly string[] {
  return stopIntentWords.map((entry) => entry.word);
}

/** All stop phrases, flattened, in catalog order. Pure. */
export function stopPhraseList(): readonly string[] {
  return stopIntentPhrases.map((entry) => entry.phrase);
}

/** Fetch one stop word entry. Pure. */
export function stopWordByWord(word: string): StopIntentWord | undefined {
  const key = word.trim().toLowerCase();
  return stopIntentWords.find((entry) => entry.word === key);
}

/** Count of single-word stop intents, derived from the catalog. */
export const stopWordCount: number = stopIntentWords.length;

/** Count of stop phrases, derived from the catalog. */
export const stopPhraseCount: number = stopIntentPhrases.length;

/** Count of lookalikes, derived from the table. */
export const stopLookalikeCount: number = stopLookalikes.length;

/** Count of worked examples, derived from the example table. */
export const stopExampleCount: number = stopParseExamples.length;

/** Count of cancel report lines, derived from the table. */
export const stopReportLineCount: number = stopReportLines.length;

/** Count of runbook steps, derived from the runbook. */
export const stopRunbookCount: number = stopRunbook.length;

/** Count of resume reads, derived from the resume contract. */
export const stopResumeReadCount: number = stopResumeReads.length;
