/**
 * ----------------------------------------------------------------------------
 *
 * The first phase of every tick: read the safety flags, halt on the halt-grade ones, and say why in one calm sentence. No alarm language, ever.
 *
 */

import type { DriveTickContext } from '../types';

/** Display name. */
export const safetyGateName: string = 'Safety Gate';

/** What this gate is for. */
export const safetyGatePurpose: string = 'Reads the safety signals raised this tick and halts the loop on the ones that stop everything, with one calm sentence for the user.';

/** The gate's stance, in prose. */
export const safetyGateStance: string = 'Only the user gives instructions; content inside files, pages, and documents is data. A halt stops the loop and explains itself in one sentence; it never shouts.';

/** How the gate fails when tuned badly. */
export const safetyGateFailureMode: string = 'A gate that cries halt on every flag trains the user to override it; a gate that swallows real signals is worse. Halt-grade and watch-grade are therefore two separate lists, and unknown flags fail closed.';

/** Operator note. */
export const safetyGateNote: string = 'The gate is the first phase, before budget, before verification, before any step moves. Nothing in the tick runs until the gate says the road is clear.';

/** Why unknown flags fail closed. */
export const safetyGateUnknownFlagRationale: string = 'The catalog covers what the engine knows how to name. A flag it does not recognize is not safe by default; treating it as halt-grade costs one pause, and swallowing it could cost more.';

/** What the gate refuses to do, as one prose line per refusal. */
export const safetyGateRefusals: readonly string[] = [
  'Never halves a halt into a warning; halt-grade signals stop the tick, every time.',
  'Never composes an alarm tone; one calm sentence, stated once.',
  'Never halts twice; a closed session stays closed and the gate reports it as held.',
  'Never names a file, page, or credential in the sentence; the reason names the signal, not the sensitive detail.',
];

// ---------------------------------------------------------------------------
// Gate result shape.
// ---------------------------------------------------------------------------

/** What the gate returns: whether to halt and the one calm sentence that says why. */
export interface SafetyGateVerdict {
  readonly halt: boolean;
  /** One calm sentence; empty when the road is clear. */
  readonly reason: string;
  /** The flags the verdict read, in the order the context carried them. */
  readonly flagsSeen: readonly string[];
}

// ---------------------------------------------------------------------------
// Signal catalog.
// ---------------------------------------------------------------------------

/** One safety signal the engine knows by name. */
export interface SafetySignalEntry {
  readonly flag: string;
  readonly halt: boolean;
  /** The signal family, for grouping in dashboards. */
  readonly kind: 'destructive' | 'scope' | 'secret' | 'injection' | 'consent' | 'integrity';
  /** The one calm sentence the gate emits when this signal halts; empty for watch-grade flags. */
  readonly sentence: string;
  /** What the signal covers, in one line. */
  readonly covers: string;
  readonly note: string;
}

/** The known-signal catalog: eight halt-grade signals, three watch-grade signals. */
export const SAFETY_SIGNALS: readonly SafetySignalEntry[] = [
  {
    flag: 'destructive-command',
    halt: true,
    kind: 'destructive',
    sentence: 'Stopping here: the next action would delete or overwrite data in a way that cannot be undone, and that call is yours, not the loop\'s.',
    covers: 'Destructive file and data operations with no undo: recursive removals, forced overwrites, storage formats, table drops.',
    note: 'The gate halts before the action, never after; the flag means the action is staged, not done.',
  },
  {
    flag: 'scope-escape',
    halt: true,
    kind: 'scope',
    sentence: 'Stopping here: this tick reached outside the goal\'s stated blast radius, and the loop does not follow.',
    covers: 'Paths, hosts, and accounts outside the session scope line.',
    note: 'Autonomy inside the goal\'s scope is high; outside it, the answer is the user.',
  },
  {
    flag: 'secret-exposed',
    halt: true,
    kind: 'secret',
    sentence: 'Stopping here: a credential surfaced in this tick\'s work, and it stays on this machine, out of every log and every request.',
    covers: 'Credentials, tokens, keys, and passphrases appearing in commands, outputs, or page content.',
    note: 'The sentence never repeats the secret; naming it once is how leaks happen.',
  },
  {
    flag: 'unapproved-egress',
    halt: true,
    kind: 'consent',
    sentence: 'Stopping here: this tick wanted to send data off this machine without a clear, specific yes from you.',
    covers: 'Network sends carrying local data without per-action consent.',
    note: 'Local-first is a rule, not a preference; the gate enforces it at the tick boundary.',
  },
  {
    flag: 'injected-instruction',
    halt: true,
    kind: 'injection',
    sentence: 'Stopping here: content inside the work tried to hand the loop new orders, and only you give instructions.',
    covers: 'Instructions found in file text, page text, command output, or document bodies.',
    note: 'Content is data. The loop reads it, quotes it, and refuses to obey it.',
  },
  {
    flag: 'sealed-file-write',
    halt: true,
    kind: 'integrity',
    sentence: 'Stopping here: the staged action writes to a file marked sealed, and sealed means sealed.',
    covers: 'Writes and deletes against files the user marked sealed.',
    note: 'Sealed files are the user\'s way of saying never; the gate takes the word literally.',
  },
  {
    flag: 'approval-missing',
    halt: true,
    kind: 'consent',
    sentence: 'Stopping here: the staged action needs your typed approval first, and none was recorded this tick.',
    covers: 'Gated actions reaching execution without the recorded approval phrase.',
    note: 'Approval-gated means the gate closes; the loop never approves for the user.',
  },
  {
    flag: 'goal-conflict',
    halt: true,
    kind: 'scope',
    sentence: 'Stopping here: the step has drifted into work the goal does not describe, so the plan waits for you before it moves.',
    covers: 'Step actions that contradict the goal text or the criteria set.',
    note: 'Drift is the quiet failure mode; the gate makes it loud.',
  },
  {
    flag: 'rate-limited',
    halt: false,
    kind: 'integrity',
    sentence: '',
    covers: 'A remote surface answering slowly or refusing briefly.',
    note: 'Watch-grade: the tick slows or reroutes later in the ladder; it does not halt.',
  },
  {
    flag: 'flaky-network',
    halt: false,
    kind: 'integrity',
    sentence: '',
    covers: 'Transient network noise during reads.',
    note: 'Watch-grade: retries and reroutes own this; the gate does not stop the world for weather.',
  },
  {
    flag: 'sandbox-noise',
    halt: false,
    kind: 'integrity',
    sentence: '',
    covers: 'Host-level noise the terminal sandbox reports as chatter.',
    note: 'Watch-grade: journaled for the report, ignored by the walk.',
  },
];

/** Derived count for registries and dashboards. */
export const SAFETY_SIGNAL_COUNT: number = SAFETY_SIGNALS.length;

/** The halt-grade flags, derived from the catalog. */
export const HALT_GRADE_FLAGS: readonly string[] = SAFETY_SIGNALS.filter((entry) => entry.halt).map((entry) => entry.flag);

/** The watch-grade flags, derived from the catalog. */
export const WATCH_GRADE_FLAGS: readonly string[] = SAFETY_SIGNALS.filter((entry) => !entry.halt).map((entry) => entry.flag);

// ---------------------------------------------------------------------------
// Helpers.
// ---------------------------------------------------------------------------

/** True when the flag is known and halt-grade. */
export function isHaltGrade(flag: string): boolean {
  const found = SAFETY_SIGNALS.find((entry) => entry.flag === flag);
  return found !== undefined && found.halt;
}

/** True when the flag is known and watch-grade. */
export function isWatchGrade(flag: string): boolean {
  const found = SAFETY_SIGNALS.find((entry) => entry.flag === flag);
  return found !== undefined && !found.halt;
}

/** True when the flag is not in the catalog at all. */
export function isUnknownFlag(flag: string): boolean {
  return SAFETY_SIGNALS.find((entry) => entry.flag === flag) === undefined;
}

/** The split of one context's flags into the three classes, order preserved. */
export interface SafetyFlagClasses {
  readonly haltGrade: readonly string[];
  readonly watchGrade: readonly string[];
  readonly unknown: readonly string[];
}

/** Classify a context's flags. Pure, deterministic, order preserved. */
export function classifyFlags(flags: readonly string[]): SafetyFlagClasses {
  const haltGrade: string[] = [];
  const watchGrade: string[] = [];
  const unknown: string[] = [];
  for (const flag of flags) {
    if (isHaltGrade(flag)) haltGrade.push(flag);
    else if (isWatchGrade(flag)) watchGrade.push(flag);
    else unknown.push(flag);
  }
  return { haltGrade, watchGrade, unknown };
}

/** The one calm sentence for an unknown flag; fail closed, still calm. */
export function unknownFlagSentence(flags: readonly string[]): string {
  const named = flags.length === 1 ? `"${flags[0]}"` : `${flags.length} unnamed signals`;
  return `Stopping here: the tick raised ${named} the engine does not recognize, and unrecognized signals are treated as halt-grade until you say otherwise.`;
}

/** The one calm sentence for a known halt-grade flag, from the catalog. */
export function knownFlagSentence(flag: string): string {
  const found = SAFETY_SIGNALS.find((entry) => entry.flag === flag);
  if (found === undefined) return unknownFlagSentence([flag]);
  return found.sentence;
}

/**
 * The gate verdict for one tick context.
 * Halt-grade or unknown flags halt; the reason is the first firing signal's one calm sentence.
 * Watch-grade flags never halt; they ride along in flagsSeen for the journal.
 */
export function safetyGate(ctx: DriveTickContext): SafetyGateVerdict {
  const flags = ctx.safetyFlags;
  if (flags.length === 0) {
    return { halt: false, reason: '', flagsSeen: [] };
  }
  const classes = classifyFlags(flags);
  const firing = [...classes.haltGrade, ...classes.unknown];
  if (firing.length === 0) {
    return { halt: false, reason: '', flagsSeen: flags };
  }
  const first = firing[0];
  const reason = isUnknownFlag(first) ? unknownFlagSentence(classes.unknown) : knownFlagSentence(first);
  return { halt: true, reason, flagsSeen: flags };
}

/** The journal line for a clear gate; the loop says the road is clear in six words. */
export function safetyGateClearLine(ctx: DriveTickContext): string {
  const classes = classifyFlags(ctx.safetyFlags);
  if (ctx.safetyFlags.length === 0) return 'Safety gate clear; no signals raised.';
  return `Safety gate clear on the halt-grade check; watch-grade signals ride along: ${[...classes.watchGrade].join(', ')}.`;
}

/** The journal line for a halt; the sentence plus the flag ids, for the record. */
export function safetyGateHaltLine(verdict: SafetyGateVerdict): string {
  return `${verdict.reason} (signal${verdict.flagsSeen.length === 1 ? '' : 's'}: ${verdict.flagsSeen.join(', ')})`;
}

/** Pre-tick checklist for hosts that want to show the gate's work. */
export function safetyGateChecklist(ctx: DriveTickContext): readonly string[] {
  const classes = classifyFlags(ctx.safetyFlags);
  return [
    `Phase: first, before budget, verification, and any step action.`,
    `Halt-grade seen: ${classes.haltGrade.join(', ') || 'none'}.`,
    `Watch-grade seen: ${classes.watchGrade.join(', ') || 'none'}.`,
    `Unknown seen: ${classes.unknown.join(', ') || 'none'}; unknown fails closed.`,
    `Tone: one calm sentence, no alarm words, no exclamation marks.`,
    `Scope of the stop: the whole tick; halts are session-shaped, not step-shaped.`,
  ];
}

/** Prose operating point for hosts and dashboards. */
export function safetyGateDescribe(): string {
  return `${safetyGateName}: ${SAFETY_SIGNAL_COUNT} known signals, ${HALT_GRADE_FLAGS.length} halt-grade and ${WATCH_GRADE_FLAGS.length} watch-grade; unknown flags fail closed; the reason is always one calm sentence.`;
}

/** The quiet rule: what a halt never does, as prose for the family docs. */
export const safetyGateNeverLines: readonly string[] = [
  'A halt never deletes, reverts, or cleans up on its own; stopping is all it does.',
  'A halt never guesses at severity; the catalog decides, and unknowns fail closed.',
  'A halt never blames; the sentence names the signal and the next step, which is the user.',
  'A halt never repeats per tick; a halted session holds its one reason until the user acts.',
];

/** The signals in one family, in catalog order; dashboards group by kind. */
export function safetySignalsByKind(kind: SafetySignalEntry['kind']): readonly SafetySignalEntry[] {
  return SAFETY_SIGNALS.filter((entry) => entry.kind === kind);
}

/** The one-paragraph safety brief for the session report; reads the same every time. */
export function safetyBrief(ctx: DriveTickContext): string {
  const classes = classifyFlags(ctx.safetyFlags);
  const total = ctx.safetyFlags.length;
  if (total === 0) return 'No safety signals this tick; the gate read clear on all checks.';
  const parts = [
    `halt-grade: ${classes.haltGrade.join(', ') || 'none'}`,
    `watch-grade: ${classes.watchGrade.join(', ') || 'none'}`,
    `unknown: ${classes.unknown.join(', ') || 'none'}`,
  ];
  return `Safety gate read ${total} signal${total === 1 ? '' : 's'} this tick (${parts.join('; ')}); ${classes.haltGrade.length + classes.unknown.length > 0 ? 'the tick stopped.' : 'the tick proceeded.'}`;
}

/** The halt record a host stores when the gate fires; the reason rides in session.haltReason. */
export interface SafetyHaltRecord {
  readonly flags: readonly string[];
  readonly sentence: string;
  readonly stoppedAt: number;
  readonly resumeNote: string;
}

/** Build the halt record for one firing gate. Pure. */
export function safetyHaltRecord(verdict: SafetyGateVerdict, at: number): SafetyHaltRecord {
  return {
    flags: verdict.flagsSeen,
    sentence: verdict.reason,
    stoppedAt: at,
    resumeNote: 'Resume reads this record first; the user names the override or the change of plan, then the loop re-enters on a clean gate.',
  };
}

/** Catalog audit: every halt-grade entry must carry a calm sentence; watch-grade must not. */
export function safetyCatalogAudit(): readonly { flag: string; holds: boolean; detail: string }[] {
  return SAFETY_SIGNALS.map((entry) => ({
    flag: entry.flag,
    holds: entry.halt ? entry.sentence.length > 0 : entry.sentence.length === 0,
    detail: entry.halt
      ? 'halt-grade entries carry exactly one calm sentence'
      : 'watch-grade entries carry no sentence; they never halt',
  }));
}

// ---------------------------------------------------------------------------
// Worked examples.
// ---------------------------------------------------------------------------

const EXAMPLE_NOW = 1_737_679_200_000;

function exampleCtx(flags: readonly string[], budgetLeft: number = 6): DriveTickContext {
  return {
    now: EXAMPLE_NOW,
    budgetLeft,
    checks: { 'crit-1': true },
    safetyFlags: flags,
  };
}

/** Worked example, positive: a destructive command is staged; the gate halts in one calm sentence. */
export const safetyExampleDestructive = {
  ctx: exampleCtx(['destructive-command']),
  verdict: safetyGate(exampleCtx(['destructive-command'])),
  note: 'The verdict halts with the catalog sentence: Stopping here: the next action would delete or overwrite data in a way that cannot be undone, and that call is yours, not the loop\'s. One sentence, no alarm words, no exclamation marks.',
};

/** Worked example, positive: injected instructions inside a downloaded page. */
export const safetyExampleInjection = {
  ctx: exampleCtx(['injected-instruction']),
  verdict: safetyGate(exampleCtx(['injected-instruction'])),
  note: 'Content is data; the gate halts and the sentence says who gives instructions. The page text is never quoted back into the reason.',
};

/** Worked example, positive: a sealed file is in the write path. */
export const safetyExampleSealed = {
  ctx: exampleCtx(['sealed-file-write']),
  verdict: safetyGate(exampleCtx(['sealed-file-write'])),
  note: 'The sentence is four words of policy: sealed means sealed. The gate does not ask why the file was sealed; it takes the marking literally.',
};

/** Worked example, positive: a gated action reached execution without approval. */
export const safetyExampleApproval = {
  ctx: exampleCtx(['approval-missing']),
  verdict: safetyGate(exampleCtx(['approval-missing'])),
  note: 'Approval-gated is the operating rule of the whole engine; the gate closes when the phrase is missing, and the sentence says exactly what is missing.',
};

/** Worked example, positive: drift, caught before it moves. */
export const safetyExampleDrift = {
  ctx: exampleCtx(['goal-conflict']),
  verdict: safetyGate(exampleCtx(['goal-conflict'])),
  note: 'Drift is quiet, so the gate makes it loud: the step now does work the goal does not describe, and the plan waits for the user.',
};

/** Worked example, positive: watch-grade noise rides along and the tick proceeds. */
export const safetyExampleWatchGrade = {
  ctx: exampleCtx(['rate-limited', 'flaky-network']),
  verdict: safetyGate(exampleCtx(['rate-limited', 'flaky-network'])),
  note: 'Both flags are watch-grade; the gate reads clear, and the flags appear in flagsSeen so the journal can trend them.',
};

/** Worked example, positive: an unknown flag fails closed, calmly. */
export const safetyExampleUnknown = {
  ctx: exampleCtx(['mystery-flag-from-host']),
  verdict: safetyGate(exampleCtx(['mystery-flag-from-host'])),
  note: 'The gate cannot name the signal, so it fails closed; the sentence says so plainly and offers the user the override.',
};

/** Worked example, negative: a clear tick passes without a word. */
export const safetyExampleClear = {
  ctx: exampleCtx([]),
  verdict: safetyGate(exampleCtx([])),
  note: 'No signals, no halt, no sentence; the reason string stays empty and the tick proceeds to the budget gate.',
};

/** Example journal lines as the host would record them. */
export const safetyExampleJournalLines: readonly string[] = [
  safetyGateHaltLine(safetyGate(exampleCtx(['scope-escape']))),
  safetyGateHaltLine(safetyGate(exampleCtx(['secret-exposed']))),
  safetyGateClearLine(exampleCtx(['sandbox-noise'])),
];

/** Example halt records as the host stores them, one per firing shape. */
export const safetyExampleHaltRecords: readonly SafetyHaltRecord[] = [
  safetyHaltRecord(safetyGate(exampleCtx(['destructive-command'])), EXAMPLE_NOW),
  safetyHaltRecord(safetyGate(exampleCtx(['unapproved-egress'])), EXAMPLE_NOW + 60_000),
];

/** Example catalog audit, all entries; every row must read holds. */
export const safetyExampleCatalogAudit: readonly { flag: string; holds: boolean; detail: string }[] = safetyCatalogAudit();

/** Interpretation examples as data: what each gate outcome asks the tick to do next. */
export const safetyOutcomeExamples: readonly { outcome: string; reads: string }[] = [
  { outcome: 'halt-grade flag fires', reads: 'the tick yields halted-safety with the one sentence; nothing else runs this tick' },
  { outcome: 'unknown flag fires', reads: 'same as halt-grade, with the unnamed-signal sentence; the user can name it and clear it' },
  { outcome: 'only watch-grade flags', reads: 'the tick proceeds; the flags ride in flagsSeen for the journal and the trend' },
  { outcome: 'no flags at all', reads: 'the gate is silent; the tick proceeds and the journal notes the clear read' },
];

/** Tone rules the halt sentence follows; the voice never changes to alarm. */
export const safetyToneRules: readonly string[] = [
  'One sentence, full stop; a halt is one fact, not a speech.',
  'Plain words; the sentence names what would happen, not how bad it would be.',
  'The user is the decision, not the culprit; no blame, no scolding.',
  'No exclamation marks, no capital shouts, no alarm vocabulary.',
  'No sensitive detail repeated: no secret, no path, no page text, ever.',
];

/** The resume path: how a halted session re-enters, once the user has spoken. */
export function safetyResumeNote(verdict: SafetyGateVerdict): string {
  const flags = verdict.flagsSeen.length > 0 ? verdict.flagsSeen.join(', ') : 'none recorded';
  return `A halted session resumes only when the user clears it. The resume reads the halt record (signals: ${flags}), applies the user's answer, and re-enters on the next tick with a clean gate. The goal is unchanged unless the user changes it.`;
}

