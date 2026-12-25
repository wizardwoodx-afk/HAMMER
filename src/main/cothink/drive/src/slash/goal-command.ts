/**
 * ----------------------------------------------------------------------------
 *
 * The /goal front door: one stated outcome, one verb, one end state, or the
 * parse says exactly what is missing before a session opens.
 *
 */

import type { DriveSlashCommand } from '../types';

// ---------------------------------------------------------------------------
// Prose constants.
// ---------------------------------------------------------------------------

/** Display name of this command family. */
export const goalCommandName: string = "Goal Command";

/** What this command exists to do, in one real sentence. */
export const goalCommandPurpose: string =
  "The /goal command takes one stated outcome and opens a drive session on it: planned, worked, and verified until the outcome is real, blocked, or halted.";

/** How the grammar check is ordered. */
export const goalGrammarOrderNote: string =
  "The parse checks in a fixed order: empty, then one sentence, then a verb, then an end state. The first failing check wins, so the user never gets two complaints for one line.";

/** Why the outcome must be one sentence. */
export const goalOneSentenceNote: string =
  "One session works one goal. A line with two sentences is two goals wearing one coat; the parse sends it back rather than picking one silently.";

/** Why the outcome needs a verb. */
export const goalVerbNote: string =
  "A verb says what happens. A noun phrase like 'the notes folder' is a subject waiting for instructions, and the loop has nothing to work until the action is named.";

/** Why the outcome needs an end state. */
export const goalEndStateNote: string =
  "An end state is how the loop knows it is done: a connector like 'until' or 'by', a condition after 'when', or a deliverable noun the work can land on. Without one, 'done' is a matter of opinion.";

/** What the parse deliberately does not judge. */
export const goalScopeNote: string =
  "The parse judges grammar, not wisdom. A well-formed goal can still be too big, and the session plan is where that gets raised — as one question, before the first step runs.";

/** Why aliases exist and what they do. */
export const goalAliasNote: string =
  "/g resolves to /goal with the same grammar. The alias is a typing shortcut, not a different mode of operation; everything after it is treated identically.";

/** What a successful parse hands to the session. */
export const goalHandoffNote: string =
  "On ok, the outcome rides to the session verbatim, trimmed of outer whitespace. The loop keeps the user's wording; a paraphrased goal is a goal the user did not state.";

/** The failure shape, in prose. */
export const goalIssueNote: string =
  "Every issue names the miss and shows one working line next to the broken one. Examples beat descriptions: the user fixes the line in one glance instead of decoding a rule.";

// ---------------------------------------------------------------------------
// Grammar rows: the rules the argument line must satisfy, in check order.
// ---------------------------------------------------------------------------

/** One grammar rule with its requirement and a paired example. */
export interface GoalGrammarRow {
  readonly rule: string;
  readonly requirement: string;
  readonly works: string;
  readonly fails: string;
}

/** The grammar rules for /goal, in the order the parse applies them. */
export const goalGrammarRows: readonly GoalGrammarRow[] = [
  {
    rule: "non-empty",
    requirement: "The line after the command carries the outcome; a bare /goal gets exactly one clarifying question instead of a session.",
    works: "/goal migrate the notes folder to sqlite by friday",
    fails: "/goal",
  },
  {
    rule: "one sentence",
    requirement: "No sentence terminators inside the line; a trailing period is trimmed and forgiven, a mid-line period is a second goal.",
    works: "/goal rename every screenshot to its date",
    fails: "/goal rename every screenshot. then clean the downloads folder",
  },
  {
    rule: "one action verb",
    requirement: "At least one word in the line is a known action verb or carries a verb suffix; the parse looks at whole words only.",
    works: "/goal consolidate the trip notes into one doc",
    fails: "/goal the notes folder situation",
  },
  {
    rule: "one end state",
    requirement: "The line contains 'until', 'by', or 'when', or a deliverable noun the finished work can be pointed at.",
    works: "/goal organize the notes folder",
    fails: "/goal organize",
  },
  {
    rule: "no semicolons",
    requirement: "A semicolon splits the outcome into clauses, which means two goals; state them as two runs.",
    works: "/goal migrate the notes to sqlite by friday",
    fails: "/goal migrate the notes; also clean downloads",
  },
  {
    rule: "verbatim outcome",
    requirement: "The trimmed line becomes the session goal word for word; the loop never rephrases what the user stated.",
    works: "/goal ship the importer by friday",
    fails: "n/a — the parse never edits a passing goal",
  },
];

// ---------------------------------------------------------------------------
// Verb catalog: the action words the parser recognizes, grouped by intent.
// ---------------------------------------------------------------------------

/** One verb group: the intent the verbs share and the words themselves. */
export interface GoalVerbGroup {
  readonly group: string;
  readonly verbs: readonly string[];
}

/** Multiword verbs, matched as two-token phrases before single-word checks. */
export const goalMultiwordVerbs: readonly string[] = [
  "set up",
  "clean up",
  "back up",
  "follow up",
  "wrap up",
  "shore up",
  "take out",
  "wipe out",
  "sort out",
  "figure out",
  "point at",
  "cut over",
  "check in",
  "check out",
  "spin up",
  "tear down",
  "line up",
  "lock in",
];

/** The verb groups, in catalog order. The parse matches any verb in any group. */
export const goalVerbGroups: readonly GoalVerbGroup[] = [
  {
    group: "move and change",
    verbs: ["move", "rename", "migrate", "transfer", "copy", "convert", "port", "switch", "replace", "swap", "retag", "relabel", "remap"],
  },
  {
    group: "make and create",
    verbs: ["create", "make", "build", "write", "draft", "generate", "produce", "compose", "add", "install", "scaffold", "initialize", "start", "open", "publish"],
  },
  {
    group: "fix and repair",
    verbs: ["fix", "repair", "resolve", "patch", "correct", "debug", "restore", "recover", "mend", "unblock", "clear"],
  },
  {
    group: "clean and organize",
    verbs: ["clean", "organize", "tidy", "sort", "consolidate", "merge", "dedupe", "prune", "archive", "declutter", "compact", "purge", "weed"],
  },
  {
    group: "check and verify",
    verbs: ["check", "verify", "validate", "test", "audit", "review", "confirm", "prove", "lint", "inspect", "diff"],
  },
  {
    group: "find and gather",
    verbs: ["find", "search", "locate", "identify", "list", "collect", "gather", "research", "scan", "inventory", "catalog", "map", "trace", "dig"],
  },
  {
    group: "reduce and improve",
    verbs: ["reduce", "shrink", "simplify", "refactor", "optimize", "trim", "cut", "streamline", "tighten", "flatten", "condense", "compress", "shorten"],
  },
  {
    group: "finish and ship",
    verbs: ["finish", "complete", "ship", "release", "deploy", "deliver", "close", "wrap", "finalize", "tag", "export", "send"],
  },
  {
    group: "learn and shape words",
    verbs: ["learn", "understand", "explain", "summarize", "translate", "document", "rewrite", "edit", "outline", "proofread"],
  },
  {
    group: "reach and maintain",
    verbs: ["reach", "hit", "meet", "pass", "keep", "sync", "align", "update", "upgrade", "bump", "configure", "track", "watch", "monitor", "backfill", "fill"],
  },
];

/** Verb suffixes that count as an action even when the word is not cataloged. */
export const goalVerbSuffixes: readonly string[] = ["ize", "ise", "fy", "ate", "ify"];

/** Flatten the verb catalog into one lookup set. Deterministic. */
function goalVerbSet(): Readonly<Record<string, boolean>> {
  const set: Record<string, boolean> = {};
  for (const group of goalVerbGroups) {
    for (const verb of group.verbs) {
      set[verb] = true;
    }
  }
  for (const phrase of goalMultiwordVerbs) {
    set[phrase] = true;
  }
  return set;
}

/** One shared flattened verb set, built once at module load. */
const GOAL_VERBS: Readonly<Record<string, boolean>> = goalVerbSet();

// ---------------------------------------------------------------------------
// End-state markers: connectors, deadlines, conditions, deliverables.
// ---------------------------------------------------------------------------

/** One end-state marker with its class and the note. */
export interface GoalEndStateMarker {
  readonly marker: string;
  readonly kind: "connector" | "deadline" | "condition" | "deliverable";
  readonly note: string;
}

/** The connector and deadline words the parse treats as end states. */
export const goalEndStateMarkers: readonly GoalEndStateMarker[] = [
  { marker: "until", kind: "connector", note: "Runs to a stopping condition: 'until every link resolves'." },
  { marker: "by", kind: "deadline", note: "Runs to a deadline: 'by friday'. The plan turns the deadline into checkpoint dates." },
  { marker: "when", kind: "condition", note: "Runs to a condition: 'when the build is green'. Pairs naturally with acceptance criteria." },
  { marker: "so that", kind: "connector", note: "Runs to a purpose, which implies a testable result: 'so that the team can onboard'." },
  { marker: "such that", kind: "connector", note: "Runs to a property: 'such that no file exceeds two megabytes'." },
  { marker: "to", kind: "connector", note: "Runs to a target state when followed by a deliverable: 'to one merged doc'." },
];

/** Deliverable noun groups: nouns the finished work lands on. */
export interface GoalDeliverableGroup {
  readonly group: string;
  readonly nouns: readonly string[];
  readonly note: string;
}

/** The deliverable noun groups, in catalog order. */
export const goalDeliverableGroups: readonly GoalDeliverableGroup[] = [
  {
    group: "documents",
    nouns: ["doc", "document", "draft", "report", "summary", "outline", "guide", "manual", "note", "notes", "memo", "brief", "digest", "writeup"],
    note: "The work ends in a written thing the user can open.",
  },
  {
    group: "files and folders",
    nouns: ["file", "folder", "directory", "archive", "backup", "export", "snapshot", "manifest", "index", "template", "checklist", "list", "log"],
    note: "The work ends in a filesystem artifact with a path.",
  },
  {
    group: "code artifacts",
    nouns: ["build", "branch", "commit", "patch", "pr", "merge", "release", "tag", "script", "migration", "schema", "config", "fixture", "test"],
    note: "The work ends in a repository or system artifact.",
  },
  {
    group: "data artifacts",
    nouns: ["csv", "json", "pdf", "table", "dataset", "spreadsheet", "chart", "graph", "matrix", "inventory", "roster", "catalog"],
    note: "The work ends in structured data someone can query or read.",
  },
  {
    group: "states",
    nouns: ["inbox", "desktop", "home", "queue", "backlog", "workspace", "environment", "setup", "baseline"],
    note: "The work ends in a place or configuration reaching a stated condition.",
  },
];

/** Flatten the deliverable groups into one lookup set. Deterministic. */
function goalDeliverableSet(): Readonly<Record<string, boolean>> {
  const set: Record<string, boolean> = {};
  for (const group of goalDeliverableGroups) {
    for (const noun of group.nouns) {
      set[noun] = true;
    }
  }
  return set;
}

/** One shared flattened deliverable set, built once at module load. */
const GOAL_DELIVERABLES: Readonly<Record<string, boolean>> = goalDeliverableSet();

// ---------------------------------------------------------------------------
// Parse helpers (pure).
// ---------------------------------------------------------------------------

/** Strip edge punctuation from one token, keeping inner punctuation alone. Pure. */
function goalBareToken(token: string): string {
  return token.replace(/^[^A-Za-z0-9]+/, "").replace(/[^A-Za-z0-9]+$/, "").toLowerCase();
}

/** Split a trimmed line into normalized word tokens. Pure. */
function goalTokens(line: string): readonly string[] {
  return line
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .map((token) => goalBareToken(token))
    .filter((token) => token.length > 0);
}

/** Count sentence terminators inside the line, ignoring one trailing period. Pure. */
function goalInternalTerminatorCount(line: string): number {
  const trimmedBody = line.trim();
  const body = trimmedBody.endsWith(".") ? trimmedBody.slice(0, -1) : trimmedBody;
  let count = 0;
  for (const char of body) {
    if (char === "." || char === "?" || char === ";") {
      count = count + 1;
    }
  }
  return count;
}

/** Check the line for a cataloged verb: multiword first, then single words, then suffixes. Pure. */
export function goalHasVerb(line: string): { readonly found: boolean; readonly word: string } {
  const tokens = goalTokens(line);
  for (let index = 0; index < tokens.length - 1; index++) {
    const phrase = `${tokens[index]} ${tokens[index + 1]}`;
    if (GOAL_VERBS[phrase] === true) {
      return { found: true, word: phrase };
    }
  }
  for (const token of tokens) {
    if (GOAL_VERBS[token] === true) {
      return { found: true, word: token };
    }
    for (const suffix of goalVerbSuffixes) {
      if (token.length > suffix.length + 3 && token.endsWith(suffix)) {
        return { found: true, word: token };
      }
    }
  }
  return { found: false, word: "" };
}

/** Check the line for an end state: connectors and deadlines first, then deliverable nouns. Pure. */
export function goalEndStateOf(line: string): { readonly found: boolean; readonly marker: string; readonly kind: string } {
  const lowered = line.trim().toLowerCase();
  for (const marker of goalEndStateMarkers) {
    if (marker.kind === "connector" || marker.kind === "deadline" || marker.kind === "condition") {
      const boundary = new RegExp(`(^|\\s)${marker.marker}(\\s|$)`);
      if (boundary.test(lowered)) {
        return { found: true, marker: marker.marker, kind: marker.kind };
      }
    }
  }
  const tokens = goalTokens(line);
  for (const token of tokens) {
    if (GOAL_DELIVERABLES[token] === true) {
      return { found: true, marker: token, kind: "deliverable" };
    }
  }
  return { found: false, marker: "", kind: "none" };
}

/** The issue for the first failing grammar check, or null when the line parses. Pure. */
export function goalIssueFor(line: string): string | null {
  const trimmed = line.trim();
  if (trimmed.length === 0) {
    return "One line, one outcome. Say what should be true when I stop: '/goal migrate the notes folder to sqlite by friday'. What is the goal?";
  }
  if (goalInternalTerminatorCount(trimmed) > 0) {
    return "That reads as more than one goal. One session works one outcome; split it into separate /goal runs and I will take them in order.";
  }
  const verb = goalHasVerb(trimmed);
  if (!verb.found) {
    return "Goal needs an action. Name what happens: 'Migrate the notes folder to sqlite' works; 'the notes folder' alone does not.";
  }
  const endState = goalEndStateOf(trimmed);
  if (!endState.found) {
    return "Goal needs an end state. 'Organize the notes folder' works; 'organize' alone does not.";
  }
  return null;
}

/** Parse one /goal argument line. Pure. Same input, same verdict, every time. */
export function parseGoalLine(line: string): { readonly ok: boolean; readonly goal?: string; readonly issue?: string } {
  const trimmed = line.trim();
  const issue = goalIssueFor(trimmed);
  if (issue !== null) {
    return { ok: false, issue };
  }
  return { ok: true, goal: trimmed };
}

// ---------------------------------------------------------------------------
// The command.
// ---------------------------------------------------------------------------

/** The /goal slash command. */
export const goalCommand: DriveSlashCommand = {
  command: "/goal",
  aliases: ["/g"],
  mode: "goal-drive",
  summary:
    "Open a drive session on one stated outcome: planned into steps, worked tick by tick, verified against criteria until done, blocked, or halted.",
  grammar: [
    "/goal <outcome> — one sentence with an action verb and an end state.",
    "The end state is 'until', 'by', or 'when' followed by its condition, or a deliverable noun: a doc, a folder, a build, a report.",
    "A trailing period is fine; a mid-line period or semicolon means two goals, and two goals do not share one session.",
    "Empty rest gets one clarifying question before scope is set.",
  ],
  opensSession: true,
  note:
    "The parse judges grammar only: empty, one sentence, verb, end state. It never rephrases the outcome and never judges whether the goal is wise — the plan raises that as one question before the first step runs.",
  parse: parseGoalLine,
};

// ---------------------------------------------------------------------------
// Worked examples, annotated.
// ---------------------------------------------------------------------------

/** One worked /goal parse with its expected result and the note. */
export interface GoalParseExample {
  readonly input: string;
  readonly ok: boolean;
  readonly goal: string;
  readonly issue: string;
  readonly why: string;
}

/** Worked parseGoalLine examples, positive and negative, each annotated. */
export const goalParseExamples: readonly GoalParseExample[] = [
  {
    input: "ship the importer by friday",
    ok: true,
    goal: "ship the importer by friday",
    issue: "",
    why: "Verb 'ship', deadline marker 'by', deliverable 'importer'. The full happy path.",
  },
  {
    input: "organize the notes folder",
    ok: true,
    goal: "organize the notes folder",
    issue: "",
    why: "No connector, but 'folder' is a deliverable noun; the end state is the folder in an organized state.",
  },
  {
    input: "migrate the blog to sqlite until every post loads",
    ok: true,
    goal: "migrate the blog to sqlite until every post loads",
    issue: "",
    why: "Connector 'until' carries a testable condition, which the plan turns into criteria.",
  },
  {
    input: "when the build is green, tag the release",
    ok: true,
    goal: "when the build is green, tag the release",
    issue: "",
    why: "Condition-first shape is allowed; 'when' is matched as a whole word, not a prefix.",
  },
  {
    input: "  draft the onboarding guide.  ",
    ok: true,
    goal: "draft the onboarding guide.",
    issue: "",
    why: "Leading whitespace is trimmed; one trailing period survives verbatim because the outcome is never reworded.",
  },
  {
    input: "organize",
    ok: false,
    goal: "",
    issue: "Goal needs an end state. 'Organize the notes folder' works; 'organize' alone does not.",
    why: "A bare verb is an order with no landing place; the required issue text names the fix by example.",
  },
  {
    input: "the notes folder situation",
    ok: false,
    goal: "",
    issue: "Goal needs an action. Name what happens: 'Migrate the notes folder to sqlite' works; 'the notes folder' alone does not.",
    why: "A noun phrase has no action, so the loop has nothing to work.",
  },
  {
    input: "rename the screenshots. then clean downloads",
    ok: false,
    goal: "",
    issue: "That reads as more than one goal. One session works one outcome; split it into separate /goal runs and I will take them in order.",
    why: "The mid-line period is a second sentence, which is a second goal.",
  },
  {
    input: "migrate the notes; also clean downloads",
    ok: false,
    goal: "",
    issue: "That reads as more than one goal. One session works one outcome; split it into separate /goal runs and I will take them in order.",
    why: "A semicolon splits clauses; the one-sentence check counts it like a period.",
  },
  {
    input: "",
    ok: false,
    goal: "",
    issue: "One line, one outcome. Say what should be true when I stop: '/goal migrate the notes folder to sqlite by friday'. What is the goal?",
    why: "Empty rest gets one clarifying question, never a guessed goal.",
  },
  {
    input: "happiness",
    ok: false,
    goal: "",
    issue: "Goal needs an action. Name what happens: 'Migrate the notes folder to sqlite' works; 'the notes folder' alone does not.",
    why: "No verb, no deliverable, no connector — the verb check fires first by check order.",
  },
  {
    input: "track the garden",
    ok: false,
    goal: "",
    issue: "Goal needs an end state. 'Organize the notes folder' works; 'organize' alone does not.",
    why: "Verb and sentence checks pass, but no connector, deadline, or deliverable noun appears; the end-state check fires last.",
  },
  {
    input: "make it better",
    ok: false,
    goal: "",
    issue: "Goal needs an end state. 'Organize the notes folder' works; 'organize' alone does not.",
    why: "Verb found, no end state anywhere: the loop cannot know what 'better' means, so the parse refuses before scope is set.",
  },
];

// ---------------------------------------------------------------------------
// Lookups and counts (pure).
// ---------------------------------------------------------------------------

/** Fetch one grammar row by rule name. Pure. */
export function goalGrammarByRule(rule: string): GoalGrammarRow | undefined {
  return goalGrammarRows.find((row) => row.rule === rule);
}

/** All verbs across groups, flattened, in catalog order. Pure. */
export function goalVerbList(): readonly string[] {
  const out: string[] = [];
  for (const group of goalVerbGroups) {
    for (const verb of group.verbs) {
      out.push(verb);
    }
  }
  return out;
}

/** All deliverable nouns across groups, flattened, in catalog order. Pure. */
export function goalDeliverableList(): readonly string[] {
  const out: string[] = [];
  for (const group of goalDeliverableGroups) {
    for (const noun of group.nouns) {
      out.push(noun);
    }
  }
  return out;
}

/** Count of grammar rows, derived from the table. */
export const goalGrammarCount: number = goalGrammarRows.length;

/** Count of known single-word verbs, derived from the catalog. */
export const goalVerbCount: number = goalVerbList().length;

/** Count of deliverable nouns, derived from the catalog. */
export const goalDeliverableCount: number = goalDeliverableList().length;

/** Count of worked examples, derived from the example table. */
export const goalExampleCount: number = goalParseExamples.length;
