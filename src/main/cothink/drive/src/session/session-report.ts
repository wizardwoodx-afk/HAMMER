/**
 * ----------------------------------------------------------------------------
 *
 * Renders a session as a few house-voice lines and four plain stats — facts only, one fact per line.
 *
 */

import type { DriveSession, DriveStatusValue } from '../types';
import { attemptsWord, totalTacticsTried } from './stall-machine';

/** Display name for this module. */
export const reportName: string = 'Drive Session Report';

/** What this module is for, in one sentence. */
export const reportPurpose: string = 'Composes the standing receipt for one session — goal, scope, step counts, stalls, criteria, focus, and state — as a short list of lines a person reads top to bottom.';

/** The operating rule hosts rely on. */
export const reportNote: string = 'The report is total: any session, in any state, yields lines; nothing throws, and nothing invents a fact the session does not carry.';

/** The voice rule the lines follow. */
export const reportVoiceNote: string = 'Facts over adjectives, one fact per line: "Goal: migrate notes. 7 of 9 steps done. No stalls. Criteria: 3 of 4 verified." is the shape; nothing in the list is decoration.';

/** How age is computed without a clock. */
export const reportSpanNote: string = 'ageMinutes is the span from openedAt to the last stamp — closedAt when closed, lastActedAt otherwise — rounded to whole minutes; the module reads no clock, so the same session reports the same age forever.';

/** What counts as "stalled" in the stats. */
export const reportStalledNote: string = 'stalled is true when any step carries a tactic in its history or the live stall counter is above zero; a session that never needed a tactic reports false, cleanly.';

/** Where this module stops and the report family begins. */
export const reportScopeNote: string = 'This is the session-level standing receipt; the report family owns the milestone, stall, pause, and completion narration shapes that fire on events.';

/** Why the line order is a published contract. */
export const reportOrderNote: string = 'The line order is a contract, not a whim: goal, scope, steps, failures, stalls, criteria, focus, state, and the carried detail, so a reader knows where each fact will be before reading it.';

/** Why the report carries its own lint. */
export const reportLintNote: string = 'The lint checks the stories a session tells against each other: a closed session with unverified criteria, a wait with no question, a halt with no reason — contradictions the lines would otherwise repeat in a confident voice.';

/** Module spec, in the house shape. */
export interface DriveSessionModuleSpec {
  readonly id: string;
  readonly name: string;
  readonly purpose: string;
  readonly note: string;
}

/** Spec object for this module. */
export const sessionReportSpec: DriveSessionModuleSpec = {
  id: 'drive.session.session-report',
  name: reportName,
  purpose: reportPurpose,
  note: reportNote,
};

/** One status with the line the report uses for it. */
export interface StatusPhrase {
  readonly status: DriveStatusValue;
  readonly phrase: string;
}

/** The status phrases, one per status, in lifecycle order. */
export const STATUS_PHRASES: readonly StatusPhrase[] = [
  { status: 'opened', phrase: 'Opened. Planning comes next.' },
  { status: 'planning', phrase: 'Planning the steps.' },
  { status: 'running', phrase: 'Working the plan.' },
  { status: 'verifying', phrase: 'Checking the criteria before any victory claim.' },
  { status: 'blocked', phrase: 'Blocked. A decision from you reopens the plan.' },
  { status: 'awaiting-user', phrase: 'Waiting on your answer.' },
  { status: 'paused-budget', phrase: 'Paused on budget. The next tick resumes from here.' },
  { status: 'done', phrase: 'Done. Receipt delivered.' },
  { status: 'halted-safety', phrase: 'Halted by a safety rule.' },
  { status: 'cancelled', phrase: 'Cancelled by you. Nothing else runs for this goal.' },
];

/** The phrase for a status, with a plain fallback that never fires in practice. */
export function phraseFor(status: DriveStatusValue): string {
  const entry = STATUS_PHRASES.find((candidate) => candidate.status === status);
  return entry === undefined ? 'State: ' + status + '.' : entry.phrase;
}

/** End a text with a period unless it already ends with sentence punctuation. */
function endSentence(text: string): string {
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    return trimmed;
  }
  const last = trimmed.charAt(trimmed.length - 1);
  return /[.?!…]/.test(last) ? trimmed : trimmed + '.';
}

/** Count the steps closed as done. */
function countDone(session: DriveSession): number {
  return session.steps.filter((step) => step.status === 'done').length;
}

/** Count the criteria verified so far. */
function countVerified(session: DriveSession): number {
  return session.criteria.filter((criterion) => criterion.satisfied).length;
}

/** The most recent tactic anywhere in the plan, or an empty string. */
function lastTacticUsed(session: DriveSession): string {
  if (session.stall.lastTactic.length > 0) {
    return session.stall.lastTactic;
  }
  for (let index = session.steps.length - 1; index >= 0; index--) {
    const step = session.steps[index];
    if (step.tacticsTried.length > 0) {
      return step.tacticsTried[step.tacticsTried.length - 1];
    }
  }
  return '';
}

/** The plain stats for a session: counts, stall flag, and age in minutes. */
export interface SessionStats {
  readonly steps: number;
  readonly done: number;
  readonly stalled: boolean;
  readonly ageMinutes: number;
}

/** Compute the stats. Pure, clockless, and total. */
export function sessionStats(session: DriveSession): SessionStats {
  const end = session.closedAt === null ? session.lastActedAt : session.closedAt;
  const spanMs = Math.max(0, end - session.openedAt);
  return {
    steps: session.steps.length,
    done: countDone(session),
    stalled: totalTacticsTried(session) > 0 || session.stall.attempts > 0,
    ageMinutes: Math.round(spanMs / 60000),
  };
}

/** The goal line: "Goal: migrate notes." */
function goalLine(session: DriveSession): string {
  return 'Goal: ' + endSentence(session.goal);
}

/** The scope line: "Scope: the notes folder only." */
function scopeLine(session: DriveSession): string {
  return 'Scope: ' + endSentence(session.scope);
}

/** The step-count line: "7 of 9 steps done." or the honest empty-plan line. */
function stepsLine(session: DriveSession): string {
  if (session.steps.length === 0) {
    return 'No steps planned yet.';
  }
  return String(countDone(session)) + ' of ' + String(session.steps.length) + ' steps done.';
}

/** The failures line, present only when something failed or was skipped. */
function failuresLine(session: DriveSession): string | null {
  const failed = session.steps.filter((step) => step.status === 'failed').length;
  const skipped = session.steps.filter((step) => step.status === 'skipped').length;
  if (failed === 0 && skipped === 0) {
    return null;
  }
  if (failed > 0 && skipped > 0) {
    return String(failed) + ' failed, ' + String(skipped) + ' skipped.';
  }
  return failed > 0 ? String(failed) + ' failed.' : String(skipped) + ' skipped.';
}

/** The stall line: "No stalls." or the count, last tactic, and level. */
function stallLineForReport(session: DriveSession): string {
  const total = totalTacticsTried(session);
  if (total === 0 && session.stall.attempts === 0) {
    return 'No stalls.';
  }
  const tactic = lastTacticUsed(session);
  const tacticPart = tactic.length > 0 ? ", last tactic '" + tactic + "'" : '';
  return 'Stalled ' + attemptsWord(total) + tacticPart + ', level ' + session.stall.level + '.';
}

/** The criteria line: "Criteria: 3 of 4 verified." or the none-set line. */
function criteriaLine(session: DriveSession): string {
  if (session.criteria.length === 0) {
    return 'Criteria: none set.';
  }
  return 'Criteria: ' + String(countVerified(session)) + ' of ' + String(session.criteria.length) + ' verified.';
}

/** The focus line, present while the plan is in flight and a step holds focus. */
function focusLine(session: DriveSession): string | null {
  if (session.activeStepId === null) {
    return null;
  }
  const index = session.steps.findIndex((step) => step.id === session.activeStepId);
  if (index < 0) {
    return null;
  }
  const step = session.steps[index];
  return 'On step ' + String(index + 1) + ': ' + endSentence(step.title);
}

/** The state line, plus the question or halt reason when one is carried. */
function stateLine(session: DriveSession): string | null {
  if (session.status === 'awaiting-user' && session.pendingQuestion.length > 0) {
    return 'Waiting on you: ' + session.pendingQuestion;
  }
  if (session.status === 'halted-safety' && session.haltReason.length > 0) {
    return 'Reason: ' + endSentence(session.haltReason);
  }
  return null;
}

/**
 * The standing receipt for a session, top to bottom: goal, scope, steps,
 * failures when any, stalls, criteria, focus, state, and the question or
 * halt reason when one is carried.
 */
export function sessionReport(session: DriveSession): readonly string[] {
  const lines: string[] = [];
  lines.push(goalLine(session));
  lines.push(scopeLine(session));
  lines.push(stepsLine(session));
  const failures = failuresLine(session);
  if (failures !== null) {
    lines.push(failures);
  }
  lines.push(stallLineForReport(session));
  lines.push(criteriaLine(session));
  const focus = focusLine(session);
  if (focus !== null) {
    lines.push(focus);
  }
  lines.push(phraseFor(session.status));
  const state = stateLine(session);
  if (state !== null) {
    lines.push(state);
  }
  return lines;
}

/** One line of the standing receipt, with when it is present. */
export interface ReportLineOrder {
  readonly position: string;
  readonly line: string;
  readonly presentWhen: string;
}

/** The line order contract, top to bottom. */
export const REPORT_LINE_ORDER: readonly ReportLineOrder[] = [
  { position: '1', line: 'Goal', presentWhen: 'Always; the goal verbatim with sentence punctuation.' },
  { position: '2', line: 'Scope', presentWhen: 'Always; the blast radius verbatim.' },
  { position: '3', line: 'Steps', presentWhen: 'Always; the done-of-total count, or the no-plan line.' },
  { position: '4', line: 'Failures', presentWhen: 'Only when a step failed or was skipped.' },
  { position: '5', line: 'Stalls', presentWhen: 'Always; the count and last tactic, or the clean line.' },
  { position: '6', line: 'Criteria', presentWhen: 'Always; verified of total, or the none-set line.' },
  { position: '7', line: 'Focus', presentWhen: 'Only while a step holds focus.' },
  { position: '8', line: 'State', presentWhen: 'Always; the phrase for the current status.' },
  { position: '9', line: 'Carried detail', presentWhen: 'Only for awaiting-user (the question) or halted-safety (the reason).' },
];

/** The stats line for surfaces that want one line, not a list. */
export function statsLine(stats: SessionStats): string {
  return 'Steps: ' + String(stats.done) + '/' + String(stats.steps) + ', stalled ' + (stats.stalled ? 'yes' : 'no') + ', age ' + String(stats.ageMinutes) + ' min.';
}

/** The age line, for surfaces that show only the clock side of a session. */
export function ageLine(session: DriveSession): string {
  return 'Age: ' + String(sessionStats(session).ageMinutes) + ' min since open.';
}

/** The milestone line for one closed step, or null while it is not done. */
export function milestoneLine(session: DriveSession, stepId: string): string | null {
  const step = session.steps.find((candidate) => candidate.id === stepId);
  if (step === undefined || step.status !== 'done') {
    return null;
  }
  return 'Milestone: ' + step.title + ' — ' + step.receipt;
}

/** The close line for a terminal session, or null while it is still open. */
export function closeLine(session: DriveSession): string | null {
  if (session.closedAt === null) {
    return null;
  }
  return 'Closed at tick ' + String(session.closedAt) + ' as ' + session.status + '; age ' + String(sessionStats(session).ageMinutes) + ' min.';
}

/**
 * The report lint: the contradictions the lines would otherwise repeat.
 * An empty list means every line the report renders is backed by state.
 */
export function reportIssues(session: DriveSession): readonly string[] {
  const issues: string[] = [];
  if (session.status === 'awaiting-user' && session.pendingQuestion.length === 0) {
    issues.push("status is 'awaiting-user' with no stored question; the wait line would render empty.");
  }
  if (session.status === 'halted-safety' && session.haltReason.length === 0) {
    issues.push("status is 'halted-safety' with no reason; the receipt would stop without saying why.");
  }
  if ((session.status === 'verifying' || session.status === 'done') && session.criteria.length === 0) {
    issues.push("status is '" + session.status + "' with no criteria set; the checks have nothing to verify.");
  }
  if (session.status === 'done' && session.criteria.some((criterion) => !criterion.satisfied)) {
    issues.push('closed as done with unverified criteria; the receipt outruns the checks.');
  }
  if (isClosedStatus(session.status) && session.closedAt === null) {
    issues.push("status is '" + session.status + "' but closedAt is null; a closed session carries its closure tick.");
  }
  if (!isClosedStatus(session.status) && session.closedAt !== null) {
    issues.push("closedAt is set while status is '" + session.status + "'; only terminals carry closure.");
  }
  return issues;
}

/** The three closed statuses, restated for the lint. */
function isClosedStatus(status: DriveStatusValue): boolean {
  return status === 'done' || status === 'halted-safety' || status === 'cancelled';
}

/** Worked example as data: what the report renders for a given session. */
export interface ReportWorkedExample {
  readonly name: string;
  readonly kind: 'holds';
  readonly given: string;
  readonly call: string;
  readonly expect: string;
  readonly because: string;
}

/** Worked examples, each annotated. Lines are shown joined with ' | '. */
export const reportWorkedExamples: readonly ReportWorkedExample[] = [
  {
    name: 'the house-shape receipt for a mid-flight session',
    kind: 'holds',
    given: "A session for goal 'migrate notes', 7 of 9 steps done, no tactics tried, 3 of 4 criteria verified.",
    call: 'sessionReport(session)',
    expect: "'Goal: migrate notes. | Scope: … | 7 of 9 steps done. | No stalls. | Criteria: 3 of 4 verified. | … | Working the plan.'",
    because: 'One fact per line, in reading order; the shape matches the house example exactly.',
  },
  {
    name: 'a stalled session names the tactic and level',
    kind: 'holds',
    given: "A session where two tactics were tried on step 2, the last one 'swap-the-order', live level 'escalating'.",
    call: 'sessionReport(session)',
    expect: "'Stalled twice, last tactic 'swap-the-order', level escalating.' replaces the 'No stalls.' line.",
    because: 'The receipt carries the ladder state, so the user sees the escalation without reading the journal.',
  },
  {
    name: 'an awaiting session surfaces the exact question',
    kind: 'holds',
    given: "A session in 'awaiting-user' with pendingQuestion 'Keep the old folder or delete it after the move?'",
    call: 'sessionReport(session)',
    expect: "'Waiting on your answer.' then 'Waiting on you: Keep the old folder or delete it after the move?'",
    because: 'The question is the single thing the user must not miss; it renders verbatim, one question as asked.',
  },
  {
    name: 'a fresh session reports honestly that nothing exists yet',
    kind: 'holds',
    given: "A session just opened: no steps, no criteria, status 'opened'.",
    call: 'sessionReport(session)',
    expect: "'No steps planned yet. | Criteria: none set. | Opened. Planning comes next.' among the lines.",
    because: 'An empty session says so in plain words instead of rendering zeros as if they were progress.',
  },
  {
    name: 'a closed session keeps its age stable',
    kind: 'holds',
    given: "A session closed at tick 3600000 after opening at tick 0, with closedAt set.",
    call: 'sessionStats(session)',
    expect: 'ageMinutes 60, computed from closedAt minus openedAt, stable on every later read.',
    because: 'The report reads no clock; a closed session reports the same stats forever, which is what a receipt owes.',
  },
  {
    name: 'the one-line stats read like a scoreline',
    kind: 'holds',
    given: 'The stats from a finished session: 5 of 6 done, stalled, 1 minute old.',
    call: 'statsLine(stats)',
    expect: "'Steps: 5/6, stalled yes, age 1 min.'",
    because: 'Tight surfaces get the same four facts at one-line budget, with no new facts invented.',
  },
  {
    name: 'the lint catches a receipt that outruns the checks',
    kind: 'holds',
    given: "A session closed as 'done' with one criterion still unsatisfied.",
    call: 'reportIssues(session)',
    expect: "One issue: closed as done with unverified criteria; the receipt outruns the checks.",
    because: 'The lines would repeat the contradiction in a confident voice; the lint catches it first.',
  },
  {
    name: 'the milestone line quotes the receipt verbatim',
    kind: 'holds',
    given: "A session where step 1 closed with the receipt 'Inventoried 412 notes across 6 folders'.",
    call: 'milestoneLine(session, stepId)',
    expect: "'Milestone: <title> — Inventoried 412 notes across 6 folders'; null for a step that is not done.",
    because: 'Milestones quote what happened, so the report and the journal can be diffed against each other.',
  },
  {
    name: 'the close line stamps closure with the age',
    kind: 'holds',
    given: "A session closed as done at tick 60000 after opening at tick 0.",
    call: 'closeLine(session)',
    expect: "'Closed at tick 60000 as done; age 1 min.'",
    because: 'Closure is one fact line: when, as what, and how long it took, with no clock read.',
  },
];

/** How many worked examples this module ships. */
export const REPORT_EXAMPLE_COUNT: number = reportWorkedExamples.length;
