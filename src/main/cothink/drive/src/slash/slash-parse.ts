/**
 * ----------------------------------------------------------------------------
 *
 * The deterministic matcher over the drive slash commands: trim, lowercase
 * the first token, resolve the two-token /goal subcommands, split the rest.
 * Same input, same route, every time.
 *
 */

import type { DriveSlashCommand } from '../types';
import { goalCommand } from './goal-command';
import { stopCommand } from './stop-command';
import { statusCommand } from './status-command';
import { criteriaCommand } from './criteria-command';

// ---------------------------------------------------------------------------
// Prose constants.
// ---------------------------------------------------------------------------

/** Display name of this module. */
export const slashParseName: string = "Drive Slash Parser";

/** What this module exists to do, in one real sentence. */
export const slashParsePurpose: string =
  "The drive parser routes one line to one of the four drive commands or to help, splitting the remainder off verbatim so every command parses exactly what the user typed after the route.";

/** The determinism law of this parser. */
export const slashParseDeterminismNote: string =
  "The parse is deterministic: trim the text, lowercase the first token, resolve two-token /goal subcommands, look up the rest in the command and alias index, split the remainder as rest. No fuzzy matching, no suggestions, no learning.";

/** Why /goal resolves its second token before binding. */
export const slashParseTwoTokenNote: string =
  "/goal owns three two-token commands: /goal stop, /goal status, and /goal criteria. The parser reads the word right after /goal and routes on it before anything else, so '/goal stop' can never be mistaken for a goal statement that happens to start with the word stop.";

/** Why a goal rest that reads like a subcommand still routes. */
export const slashParseSubcommandNote: string =
  "The subcommand word must stand alone as the whole next word. A goal like 'stop the churn by friday' still routes to the goal command only when the word after /goal is not exactly stop, status, or criteria — and 'stop the churn' starts with stop, so it routes to the stop command, whose parse then explains the difference.";

/** What happens to text that is not a command. */
export const slashParseMissNote: string =
  "Text with no leading slash is conversation and passes through untouched. A leading slash that binds to nothing resolves to a null command and the remainder passes on verbatim for the active mode to treat as ordinary text.";

/** What the help route is. */
export const slashParseHelpNote: string =
  "/help and /? resolve to the help route: a command name with no DriveSlashCommand behind it, answered from the help lines. Help opens no session, parses nothing, and exists only to be read.";

/** Why the remainder is never reworded. */
export const slashParseVerbatimNote: string =
  "The remainder is trimmed of outer whitespace and never reworded, so multi-line criteria lists, exact goal phrasing, and cancel reasons all survive the route intact.";

// ---------------------------------------------------------------------------
// The route table (module-private: the integrator builds the registry).
// ---------------------------------------------------------------------------

/** The four drive commands, in table order. */
const DRIVE_ROUTE_TABLE: readonly DriveSlashCommand[] = [goalCommand, stopCommand, statusCommand, criteriaCommand];

/** The /goal subcommand words and the command each routes to. */
const GOAL_SUBCOMMANDS: ReadonlyMap<string, DriveSlashCommand> = new Map<string, DriveSlashCommand>([
  ["stop", stopCommand],
  ["status", statusCommand],
  ["criteria", criteriaCommand],
]);

// ---------------------------------------------------------------------------
// The match shape.
// ---------------------------------------------------------------------------

/** The result of parsing one line against the drive slash table. */
export interface SlashInputMatch {
  /** The canonical route name; 'help' is the one route with no command behind it. */
  readonly command: string | null;
  /** The remainder after the route token, trimmed of outer whitespace, verbatim otherwise. */
  readonly rest: string;
  /** The matched drive command, or null for help, conversation, and unknown slash. */
  readonly matched: DriveSlashCommand | null;
}

// ---------------------------------------------------------------------------
// Token helpers (pure).
// ---------------------------------------------------------------------------

/** Split the first whitespace-delimited token off a trimmed line. Pure. */
function splitFirstToken(trimmed: string): { readonly token: string; readonly remainder: string } {
  const boundary = trimmed.search(/\s/);
  if (boundary === -1) {
    return { token: trimmed.toLowerCase(), remainder: "" };
  }
  return {
    token: trimmed.slice(0, boundary).toLowerCase(),
    remainder: trimmed.slice(boundary + 1).trim(),
  };
}

/** Route the rest of a /goal line: stop, status, and criteria peel off first. Pure. */
function routeGoalRest(rest: string): SlashInputMatch {
  const trimmedRest = rest.trim();
  if (trimmedRest.length === 0) {
    return { command: goalCommand.command, rest: "", matched: goalCommand };
  }
  const boundary = trimmedRest.search(/\s/);
  const head = (boundary === -1 ? trimmedRest : trimmedRest.slice(0, boundary)).toLowerCase();
  const tail = boundary === -1 ? "" : trimmedRest.slice(boundary + 1).trim();
  const sub = GOAL_SUBCOMMANDS.get(head);
  if (sub !== undefined) {
    return { command: sub.command, rest: tail, matched: sub };
  }
  return { command: goalCommand.command, rest: trimmedRest, matched: goalCommand };
}

// ---------------------------------------------------------------------------
// The parser (pure).
// ---------------------------------------------------------------------------

/**
 * The deterministic drive slash parse. Pure. Same input, same route, every
 * time: conversation passes through, two-token /goal subcommands resolve
 * before the goal command binds, aliases resolve to their canonical command,
 * and help is answered from the help lines.
 */
export function parseSlashInput(text: string): SlashInputMatch {
  const trimmed = text.trim();
  if (trimmed.length === 0 || !trimmed.startsWith("/")) {
    return { command: null, rest: trimmed, matched: null };
  }
  const split = splitFirstToken(trimmed);
  if (split.token === "/goal" || split.token === "/g") {
    return routeGoalRest(split.remainder);
  }
  if (split.token === "/help" || split.token === "/?") {
    return { command: "help", rest: split.remainder, matched: null };
  }
  for (const command of DRIVE_ROUTE_TABLE) {
    if (command.command === split.token || command.aliases.includes(split.token)) {
      return { command: command.command, rest: split.remainder, matched: command };
    }
  }
  return { command: null, rest: split.remainder, matched: null };
}

// ---------------------------------------------------------------------------
// Routing precedence rules.
// ---------------------------------------------------------------------------

/** One routing fact the dispatcher applies after the parse. */
export interface SlashRoutingRule {
  readonly rule: string;
  readonly detail: string;
  readonly example: string;
}

/** The routing precedence rules, in the order the dispatcher applies them. */
export const slashRoutingRules: readonly SlashRoutingRule[] = [
  {
    rule: "two-token before one-token",
    detail:
      "When the line opens with /goal or /g, the word after it is read before anything binds. stop, status, and criteria peel off to their commands; anything else is the goal statement.",
    example: "/goal status of the migration routes to the status command with rest 'of the migration'.",
  },
  {
    rule: "aliases never change the parse",
    detail:
      "An alias resolves to its canonical command and the parse then runs that command's grammar. /g, /stop, /cancel, /status, and /criteria are shortcuts, not different rules.",
    example: "/stop routes to /goal stop and accepts the same stop words and reasons.",
  },
  {
    rule: "help has no command object",
    detail:
      "The help route is a name only: it opens no session and runs no parse. The host answers it from the help lines and moves on.",
    example: "/help criteria returns the help lines, not a criteria parse.",
  },
  {
    rule: "unknown slash stays text",
    detail:
      "A leading slash that binds to nothing is not an error. The command resolves to null and the whole line passes to the active mode as ordinary text, rest and all.",
    example: "/redo the last step is handed to the current mode verbatim.",
  },
  {
    rule: "case and spacing never change the route",
    detail:
      "Trim and lowercase happen before lookup, so /GOAL, /goal, and /goal with stray spaces all bind identically.",
    example: "  /STATUS brief  resolves to /goal status with rest 'brief'.",
  },
  {
    rule: "the parse never executes",
    detail:
      "The parser only routes. Grammar checks, intent detection, and criterion hints happen inside each command's parse, which the host calls with the routed rest.",
    example: "/goal organize alone routes fine; the goal command's parse is what asks for an end state.",
  },
];

// ---------------------------------------------------------------------------
// Alias table (documentation rows, not a registry).
// ---------------------------------------------------------------------------

/** One alias row: the alternate spelling, its canonical command, and the note. */
export interface DriveAliasRow {
  readonly alias: string;
  readonly command: string;
  readonly note: string;
}

/** Every drive alias, flattened for hosts that show completion lists. Pure. */
export function driveAliasTable(): readonly DriveAliasRow[] {
  const rows: DriveAliasRow[] = [];
  for (const command of DRIVE_ROUTE_TABLE) {
    for (const alias of command.aliases) {
      rows.push({ alias, command: command.command, note: `${alias} resolves to ${command.command}` });
    }
  }
  return rows;
}

/** The count of aliases across all drive commands, derived from the table. Pure. */
export function driveAliasCount(): number {
  return driveAliasTable().length;
}

// ---------------------------------------------------------------------------
// Help lines.
// ---------------------------------------------------------------------------

/** The help lines, in house voice, one per route plus the pass-through law. */
export const SLASH_HELP_LINES: readonly string[] = [
  "/goal <outcome> — point me at it. One sentence, one verb, one end state; I plan, work, and verify until it is real.",
  "/g — short form of /goal, same grammar.",
  "/goal stop [reason] — cancel the run. Your call; the session keeps its receipt.",
  "/stop, /cancel — short forms of /goal stop.",
  "/goal status [focus] — the session report lines: goal, state, criteria, steps, stall, next.",
  "/status — short form of /goal status.",
  "/goal criteria <list> — hand me 'when' lines; each becomes a check the loop verifies.",
  "/criteria — short form of /goal criteria.",
  "/help — these lines.",
  "Anything that does not start with a slash is conversation and passes through untouched.",
];

// ---------------------------------------------------------------------------
// Parse trace (pure).
// ---------------------------------------------------------------------------

/** One step of the parse, for operator tracing and grader output. */
export interface SlashParseStep {
  readonly step: string;
  readonly detail: string;
}

/** Trace one parse step by step without deciding anything twice. Pure. */
export function parseSlashInputTrace(text: string): readonly SlashParseStep[] {
  const trimmed = text.trim();
  const steps: SlashParseStep[] = [];
  steps.push({
    step: "trim",
    detail: trimmed.length === 0 ? "empty input" : trimmed,
  });
  const isSlash = trimmed.startsWith("/");
  steps.push({
    step: "slash-check",
    detail: isSlash ? "leading slash found" : "no leading slash: conversation, passed through",
  });
  if (!isSlash) {
    return steps;
  }
  const split = splitFirstToken(trimmed);
  steps.push({ step: "first-token", detail: split.token });
  if (split.token === "/goal" || split.token === "/g") {
    const trimmedRest = split.remainder.trim();
    const boundary = trimmedRest.search(/\s/);
    const head = (boundary === -1 ? trimmedRest : trimmedRest.slice(0, boundary)).toLowerCase();
    steps.push({
      step: "goal-subcommand-check",
      detail:
        trimmedRest.length === 0
          ? "empty rest: goal statement expected"
          : GOAL_SUBCOMMANDS.has(head)
            ? `subcommand word '${head}' found: routes to the ${head} command`
            : `'${head}' is not a subcommand word: whole rest is the goal statement`,
    });
  }
  const match = parseSlashInput(trimmed);
  steps.push({
    step: "lookup",
    detail:
      match.matched === null && match.command === "help"
        ? "help route: a name with no command behind it"
        : match.matched === null
          ? "no binding for this token: command resolves to null, rest passes on verbatim"
          : `bound to ${match.matched.command}, mode ${match.matched.mode}, opensSession ${String(match.matched.opensSession)}`,
  });
  steps.push({ step: "rest", detail: match.rest.length === 0 ? "empty" : match.rest });
  return steps;
}

// ---------------------------------------------------------------------------
// Edge cases: input shapes and the behavior each gets, as data.
// ---------------------------------------------------------------------------

/** One edge case: the input shape and the behavior the parse gives it. */
export interface SlashEdgeCase {
  readonly input: string;
  readonly behavior: string;
  readonly note: string;
}

/** The edge-case table, in the order a reader is likely to hit them. */
export const slashEdgeCases: readonly SlashEdgeCase[] = [
  {
    input: "  /goal ship the importer by friday",
    behavior: "trimmed, then routed to /goal with the outcome intact",
    note: "Leading whitespace dies at the trim step; the route never sees it.",
  },
  {
    input: "/GOAL ship the importer",
    behavior: "routed to /goal",
    note: "The token is lowercased before lookup; casing never changes the route.",
  },
  {
    input: "/goal STOP",
    behavior: "routed to the stop command with empty rest",
    note: "The subcommand word is lowercased too; the two-token check is case-blind like everything else.",
  },
  {
    input: "/goal stops the churn by friday",
    behavior: "routed to /goal with the whole rest as the outcome",
    note: "'stops' is not the subcommand word 'stop'; only the exact standalone word peels off.",
  },
  {
    input: "/goal    ",
    behavior: "routed to /goal with empty rest",
    note: "Whitespace-only rest trims to empty; the goal parse then asks its one clarifying question.",
  },
  {
    input: "/g",
    behavior: "routed to /goal with empty rest",
    note: "The bare alias is the bare command; empty rest, one question.",
  },
  {
    input: "/? ",
    behavior: "help route with empty rest",
    note: "The question-mark alias exists because panic types one character; the answer is the same help lines.",
  },
  {
    input: "  /status brief  ",
    behavior: "routed to /goal status with rest 'brief'",
    note: "Trim happens on both ends; the focus word arrives clean to the status parse.",
  },
  {
    input: "tell me about /stop",
    behavior: "conversation, passed through untouched",
    note: "No leading slash means the whole line is text; a mid-sentence command mention is not a route.",
  },
];

// ---------------------------------------------------------------------------
// Worked examples, annotated.
// ---------------------------------------------------------------------------

/** One worked parse with its expected route and the note. */
export interface SlashParseExample {
  readonly input: string;
  readonly command: string | null;
  readonly rest: string;
  readonly matched: string;
  readonly why: string;
}

/** Worked parseSlashInput examples, positive and negative, each annotated. */
export const slashParseExamples: readonly SlashParseExample[] = [
  {
    input: "/goal ship the importer by friday",
    command: "/goal",
    rest: "ship the importer by friday",
    matched: "/goal",
    why: "The word after /goal is not a subcommand, so the whole remainder is the goal statement.",
  },
  {
    input: "/g organize the notes folder",
    command: "/goal",
    rest: "organize the notes folder",
    matched: "/goal",
    why: "The alias resolves to /goal with identical grammar; only the keystrokes changed.",
  },
  {
    input: "/goal stop — wrong direction",
    command: "/goal stop",
    rest: "— wrong direction",
    matched: "/goal stop",
    why: "The two-token check peels stop off before the goal command can read it as a verb.",
  },
  {
    input: "/goal status brief",
    command: "/goal status",
    rest: "brief",
    matched: "/goal status",
    why: "status is a subcommand word; the remainder becomes the status parse's focus word.",
  },
  {
    input: "/goal criteria when the build exits 0; when the tag exists",
    command: "/goal criteria",
    rest: "when the build exits 0; when the tag exists",
    matched: "/goal criteria",
    why: "criteria is a subcommand word; the two when-lines ride to the criteria parse intact.",
  },
  {
    input: "/stop",
    command: "/goal stop",
    rest: "",
    matched: "/goal stop",
    why: "The urgency alias lands on the same command with an empty rest.",
  },
  {
    input: "/status",
    command: "/goal status",
    rest: "",
    matched: "/goal status",
    why: "Short form, empty rest, full report focus.",
  },
  {
    input: "/help criteria",
    command: "help",
    rest: "criteria",
    matched: "none",
    why: "The help route carries a name but no command; the host answers from the help lines.",
  },
  {
    input: "/goal stop the churn by friday",
    command: "/goal stop",
    rest: "the churn by friday",
    matched: "/goal stop",
    why: "The word stop after /goal routes to the stop command; its parse then explains that a goal about stopping churn is not a cancel, and points back to /goal.",
  },
  {
    input: "/redo the last step",
    command: null,
    rest: "the last step",
    matched: "none",
    why: "Unknown slash: the command resolves to null and the remainder passes on verbatim.",
  },
  {
    input: "ship the importer by friday",
    command: null,
    rest: "ship the importer by friday",
    matched: "none",
    why: "No leading slash means conversation; the text passes through untouched.",
  },
  {
    input: "   ",
    command: null,
    rest: "",
    matched: "none",
    why: "Whitespace-only input is empty after trim; nothing routes and nothing throws.",
  },
];

/** Worked trace examples for hosts, showing the step list for two inputs. */
export const slashTraceExamples: readonly {
  readonly input: string;
  readonly steps: readonly SlashParseStep[];
  readonly why: string;
}[] = [
  {
    input: "/goal criteria when the build exits 0; when the tag exists",
    steps: [
      { step: "trim", detail: "/goal criteria when the build exits 0; when the tag exists" },
      { step: "slash-check", detail: "leading slash found" },
      { step: "first-token", detail: "/goal" },
      { step: "goal-subcommand-check", detail: "subcommand word 'criteria' found: routes to the criteria command" },
      { step: "lookup", detail: "bound to /goal criteria, mode goal-drive, opensSession false" },
      { step: "rest", detail: "when the build exits 0; when the tag exists" },
    ],
    why: "The two-token route in full: six steps, subcommand peeled, both when-lines intact in rest.",
  },
  {
    input: "/goal stop the churn by friday",
    steps: [
      { step: "trim", detail: "/goal stop the churn by friday" },
      { step: "slash-check", detail: "leading slash found" },
      { step: "first-token", detail: "/goal" },
      { step: "goal-subcommand-check", detail: "subcommand word 'stop' found: routes to the stop command" },
      { step: "lookup", detail: "bound to /goal stop, mode goal-drive, opensSession false" },
      { step: "rest", detail: "the churn by friday" },
    ],
    why: "The one place a goal-shaped line routes away from the goal command; the stop parse then explains the difference.",
  },
  {
    input: "ship it by friday",
    steps: [
      { step: "trim", detail: "ship it by friday" },
      { step: "slash-check", detail: "no leading slash: conversation, passed through" },
    ],
    why: "Two steps, no route: a goal-shaped sentence without the slash is conversation.",
  },
];

// ---------------------------------------------------------------------------
// Lookups and counts (pure).
// ---------------------------------------------------------------------------

/** All canonical commands in the table, flattened, in table order. Pure. */
export function driveCommandNames(): readonly string[] {
  return DRIVE_ROUTE_TABLE.map((command) => command.command);
}

/** All route names including the help pseudo-route, in resolution order. Pure. */
export function driveRouteNames(): readonly string[] {
  return [...driveCommandNames(), "help"];
}

/** Fetch one worked example by its input line. Pure. */
export function slashExampleByInput(input: string): SlashParseExample | undefined {
  return slashParseExamples.find((row) => row.input === input);
}

/** Fetch one routing rule by its rule name. Pure. */
export function slashRoutingRuleByRule(rule: string): SlashRoutingRule | undefined {
  return slashRoutingRules.find((row) => row.rule === rule);
}

/** Count of commands in the route table, derived from the table. */
export const driveCommandCount: number = DRIVE_ROUTE_TABLE.length;

/** Count of routing rules, derived from the rules table. */
export const slashRoutingRuleCount: number = slashRoutingRules.length;

/** Count of help lines, derived from the help table. */
export const slashHelpLineCount: number = SLASH_HELP_LINES.length;

/** Count of worked examples, derived from the example table. */
export const slashParseExampleCount: number = slashParseExamples.length;

/** Count of edge cases, derived from the edge-case table. */
export const slashEdgeCaseCount: number = slashEdgeCases.length;

/** Count of worked trace examples, derived from the trace table. */
export const slashTraceExampleCount: number = slashTraceExamples.length;
