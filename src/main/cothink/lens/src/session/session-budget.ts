/**
 * One session policy for the fetch budget: remaining, burn rate, a warning at
 * eighty percent, and the exact reason string the engine answers with when the
 * budget is spent.
 */
import type { LensSession, LensSessionPolicy } from '../types';

// ---------------------------------------------------------------------------
// Prose constants.
// ---------------------------------------------------------------------------

/** What this policy is called, for logs and dashboards. */
export const sessionBudgetName: string = 'Session Budget';

/** One-line statement of the policy's job. */
export const sessionBudgetPurpose: string =
  'Keep a session inside its fetch allowance: report the burn rate, warn at eighty percent, and stop the gathering with one honest line at the ceiling.';

/** Operating note for hosts wiring this policy. */
export const sessionBudgetNote: string =
  'The budget is per session, not per tab: opening tabs, gathering, and bridge serves all draw from the same pool, and the policy only watches the number.';

/** Why the ceiling is hard rather than soft. */
export const sessionBudgetCeilingNote: string =
  'A budget that bends is not a budget; at one hundred percent the engine refuses further fetches for the session and says so in one line the caller can repeat verbatim.';

/** Why the warning comes before the wall. */
export const sessionBudgetWarnNote: string =
  'The eighty-percent warning exists so the operator can choose what to drop while there is still room to drop it.';

/** Why the ledger never reads above the allowance. */
export const sessionBudgetLedgerNote: string =
  'The ledger is count-up only: charges raise fetchUsed, nothing lowers it except a policy change, and a clamp at the ceiling is recorded rather than smoothed over.';

// ---------------------------------------------------------------------------
// The policy spec.
// ---------------------------------------------------------------------------

/** The session-budget policy as a session policy item. */
export const sessionBudgetPolicy: LensSessionPolicy = {
  id: 'session-budget',
  name: 'Session Budget',
  purpose: sessionBudgetPurpose,
  note: sessionBudgetNote,
  maxTabs: 12,
  suspendAfterMinutes: 20,
  fetchBudget: 40,
  historyDetail: 'full',
  evaluate: (session: LensSession, at: number): readonly string[] => sessionBudgetEvaluate(session, at),
};

// ---------------------------------------------------------------------------
// Thresholds.
// ---------------------------------------------------------------------------

/** Fraction of the budget at which the policy warns. */
export const sessionBudgetWarnFraction: number = 0.8;

/** Fraction of the budget at which the policy blocks. */
export const sessionBudgetBlockFraction: number = 1.0;

/** Minimum elapsed minutes used in burn-rate math, so one-minute sessions stay sane. */
export const sessionBudgetMinElapsedMinutes: number = 1;

// ---------------------------------------------------------------------------
// Core numbers.
// ---------------------------------------------------------------------------

/** Fetches left in the session budget, clamped at zero. */
export function sessionBudgetRemaining(session: LensSession): number {
  return Math.max(0, session.fetchBudget - session.fetchUsed);
}

/** Percent of the budget used, rounded to a whole number. */
export function sessionBudgetPercent(session: LensSession): number {
  if (session.fetchBudget <= 0) return 100;
  return Math.round((session.fetchUsed / session.fetchBudget) * 100);
}

/** Band label for dashboards: calm, warm, warn, spent. */
export function sessionBudgetBand(session: LensSession): 'calm' | 'warm' | 'warn' | 'spent' {
  const percent = sessionBudgetPercent(session);
  if (percent >= 100) return 'spent';
  if (percent >= Math.round(sessionBudgetWarnFraction * 100)) return 'warn';
  if (percent >= 50) return 'warm';
  return 'calm';
}

/** True when the session has spent its budget; the block condition. */
export function sessionBudgetIsSpent(session: LensSession): boolean {
  return session.fetchUsed >= session.fetchBudget;
}

/** Fraction of the budget used, 0..1, rounded to two decimals. */
export function sessionBudgetFractionUsed(session: LensSession): number {
  if (session.fetchBudget <= 0) return 1;
  return Math.round((session.fetchUsed / session.fetchBudget) * 100) / 100;
}

/**
 * The canonical block reason, verbatim. This exact string is the one the
 * engine answers with at one hundred percent; callers may repeat it to the
 * user unchanged.
 */
export function sessionBudgetBlockReason(session: LensSession): string {
  return (
    'Fetch budget spent: ' + String(session.fetchUsed) + ' of ' + String(session.fetchBudget) +
    ' used; open a fresh session before gathering further.'
  );
}

// ---------------------------------------------------------------------------
// Pace and projection.
// ---------------------------------------------------------------------------

/** Fetches per minute across the session so far, rounded to two decimals. */
export function sessionBudgetBurnPerMinute(session: LensSession, at: number): number {
  const elapsedMs = Math.max(0, at - session.openedAt);
  const minutes = Math.max(sessionBudgetMinElapsedMinutes, Math.floor(elapsedMs / 60_000));
  return Math.round((session.fetchUsed / minutes) * 100) / 100;
}

/**
 * The clock time at which the budget runs out at the current pace, or null
 * when the pace is zero or the budget is already spent.
 */
export function sessionBudgetProjectedExhaustion(session: LensSession, at: number): number | null {
  if (sessionBudgetIsSpent(session)) return null;
  const burn = sessionBudgetBurnPerMinute(session, at);
  if (burn <= 0) return null;
  const remaining = sessionBudgetRemaining(session);
  const minutesLeft = remaining / burn;
  return at + Math.round(minutesLeft * 60_000);
}

/** Minutes of gathering left at the current pace, rounded; null when no pace. */
export function sessionBudgetMinutesLeft(session: LensSession, at: number): number | null {
  if (sessionBudgetIsSpent(session)) return 0;
  const burn = sessionBudgetBurnPerMinute(session, at);
  if (burn <= 0) return null;
  return Math.round(sessionBudgetRemaining(session) / burn);
}

/** One prose line about pace, or none when nothing has been fetched yet. */
export function sessionBudgetPaceLine(session: LensSession, at: number): string | null {
  if (session.fetchUsed === 0) return null;
  const burn = sessionBudgetBurnPerMinute(session, at);
  const minutesLeft = sessionBudgetMinutesLeft(session, at);
  if (minutesLeft === null) {
    return 'Burn rate ' + burn.toFixed(2) + ' fetches per minute; the remaining ' + String(sessionBudgetRemaining(session)) + ' have no deadline at this pace.';
  }
  return (
    'Burn rate ' + burn.toFixed(2) + ' fetches per minute; at this pace the budget runs out in about ' + String(minutesLeft) + ' minute(s).'
  );
}

// ---------------------------------------------------------------------------
// View lines and planning helpers.
// ---------------------------------------------------------------------------

/** One-line budget summary for dashboards. */
export function sessionBudgetLine(session: LensSession): string {
  const band = sessionBudgetBand(session);
  return (
    'budget ' + String(session.fetchUsed) + '/' + String(session.fetchBudget) + ' (' + String(sessionBudgetPercent(session)) + '%, band ' + band + ')'
  );
}

/** Turn a percent and band into the receipt line the audit uses. Pure. */
export function sessionBudgetStatusLine(session: LensSession): string {
  return (
    'Fetch budget: ' + String(session.fetchUsed) + ' of ' + String(session.fetchBudget) + ' used (' +
    String(sessionBudgetPercent(session)) + '%); band ' + sessionBudgetBand(session) + '.'
  );
}

/** How many fetches fit into a window of minutes at the current pace. */
export function sessionBudgetHeadroomFor(session: LensSession, minutes: number, at: number): number {
  const burn = sessionBudgetBurnPerMinute(session, at);
  if (burn <= 0) return sessionBudgetRemaining(session);
  return Math.min(sessionBudgetRemaining(session), Math.floor(minutes * burn));
}

/**
 * Does a proposed ceiling fit the way this session is being used? A ceiling
 * below the current usage is a raise, not a cut; the note says which.
 */
export function sessionBudgetCeilingPlan(session: LensSession, proposedBudget: number, at: number): { readonly fits: boolean; readonly note: string } {
  if (proposedBudget < session.fetchUsed) {
    return {
      fits: false,
      note:
        'A ceiling of ' + String(proposedBudget) + ' is below the ' + String(session.fetchUsed) + ' already used; that is a cut dressed as a plan.',
    };
  }
  const burn = sessionBudgetBurnPerMinute(session, at);
  if (burn <= 0) {
    return {
      fits: true,
      note:
        'A ceiling of ' + String(proposedBudget) + ' fits; the session has spent nothing yet, so the number is yours to set.',
    };
  }
  const minutesAtPace = proposedBudget / burn;
  const fits = minutesAtPace >= sessionBudgetMinElapsedMinutes;
  return {
    fits,
    note: fits
      ? 'A ceiling of ' + String(proposedBudget) + ' buys about ' + String(Math.round(minutesAtPace)) + ' minute(s) of gathering at the current pace of ' + burn.toFixed(2) + ' per minute.'
      : 'A ceiling of ' + String(proposedBudget) + ' would be spent inside the first minute at the current pace; raise it or slow the pace.',
  };
}

/** Advice across a set of sessions: which one has room, which one is dry. */
export function sessionBudgetAcross(sessions: readonly LensSession[]): readonly string[] {
  const lines: string[] = [];
  let dry = 0;
  let warn = 0;
  let calm = 0;
  for (const session of sessions) {
    const band = sessionBudgetBand(session);
    if (band === 'spent') dry += 1;
    else if (band === 'warn') warn += 1;
    else calm += 1;
  }
  lines.push(
    'Budgets across ' + String(sessions.length) + ' session(s): ' + String(calm) + ' with room, ' + String(warn) + ' in the warn band, ' + String(dry) + ' spent.',
  );
  for (const session of sessions) {
    if (sessionBudgetBand(session) === 'spent') {
      lines.push('  ' + session.label + ' (' + session.id + '): ' + sessionBudgetBlockReason(session));
    }
  }
  return lines;
}

// ---------------------------------------------------------------------------
// Gates and charges.
// ---------------------------------------------------------------------------

/** Dry-run gate: may the session take one more fetch (or cost fetches)? Pure. */
export function sessionBudgetCanFetch(
  session: LensSession,
  cost: number = 1,
): { readonly allowed: boolean; readonly reason: string } {
  if (session.state === 'closed') {
    return { allowed: false, reason: 'The session is closed; its budget is closed with it.' };
  }
  if (session.state === 'suspended') {
    return { allowed: false, reason: 'The session is suspended; resume it before spending on fetches.' };
  }
  if (sessionBudgetIsSpent(session)) {
    return { allowed: false, reason: sessionBudgetBlockReason(session) };
  }
  const remaining = sessionBudgetRemaining(session);
  if (cost > remaining) {
    return {
      allowed: false,
      reason:
        'The requested cost of ' + String(cost) + ' exceeds the ' + String(remaining) + ' fetch(es) left; trim the request or the session.',
    };
  }
  return {
    allowed: true,
    reason:
      String(remaining) + ' fetch(es) remain after this request would be charged ' + String(cost) + '; the session may proceed.',
  };
}

/**
 * Charge the budget for fetches already made. Pure. A charge beyond the
 * ceiling clamps at the ceiling and says so; callers check CanFetch first so
 * the clamp stays a safety net rather than a habit.
 */
export function sessionBudgetCharge(session: LensSession, cost: number = 1, at: number): { readonly session: LensSession; readonly clamped: boolean } {
  const clampedCost = Math.max(0, cost);
  const raw = session.fetchUsed + clampedCost;
  const clamped = raw > session.fetchBudget;
  return {
    session: {
      ...session,
      fetchUsed: Math.min(session.fetchBudget, raw),
      lastActedAt: at,
    },
    clamped,
  };
}

// ---------------------------------------------------------------------------
// The audit.
// ---------------------------------------------------------------------------

/**
 * Evaluate the policy against one session snapshot: a status line, the burn
 * line when there is pace, the warn line at eighty percent, and the block
 * reason verbatim at one hundred percent. Pure; the clock arrives as a
 * parameter.
 */
export function sessionBudgetEvaluate(session: LensSession, at: number): readonly string[] {
  const lines: string[] = [];
  const percent = sessionBudgetPercent(session);
  const band = sessionBudgetBand(session);
  lines.push(
    'Fetch budget: ' + String(session.fetchUsed) + ' of ' + String(session.fetchBudget) + ' used (' + String(percent) + '%); band ' + band + '.',
  );
  if (sessionBudgetIsSpent(session)) {
    lines.push(sessionBudgetBlockReason(session));
    return lines;
  }
  const pace = sessionBudgetPaceLine(session, at);
  if (pace !== null) lines.push(pace);
  if (percent >= Math.round(sessionBudgetWarnFraction * 100)) {
    lines.push(
      'Budget warn: past ' + String(Math.round(sessionBudgetWarnFraction * 100)) + '% with ' + String(sessionBudgetRemaining(session)) +
      ' fetch(es) left; choose what to drop while the choice is still open.',
    );
  }
  if (session.state === 'suspended') {
    lines.push('The session is suspended; the budget holds its numbers until resume.');
  }
  if (lines.length === 1) {
    lines.push('No action needed; the session is spending inside its allowance.');
  }
  return lines;
}

// ---------------------------------------------------------------------------
// Worked examples. Each is deterministic; run the function on the input and
// compare with the expectation.
// ---------------------------------------------------------------------------

/** A calm session: barely touched. */
export function sessionBudgetExampleCalm(): LensSession {
  return {
    id: 'session-ex-budget-calm',
    state: 'active',
    label: 'harbor reading',
    tabs: [],
    activeTabId: null,
    openedAt: 1_737_679_200_000,
    lastActedAt: 1_737_679_500_000,
    fetchBudget: 40,
    fetchUsed: 4,
  };
}

/** A warn-band session: eighty percent and rising. */
export function sessionBudgetExampleWarn(): LensSession {
  return {
    id: 'session-ex-budget-warn',
    state: 'active',
    label: 'statement sweep',
    tabs: [],
    activeTabId: null,
    openedAt: 1_737_679_200_000,
    lastActedAt: 1_737_679_500_000,
    fetchBudget: 40,
    fetchUsed: 33,
  };
}

/** A spent session: the ceiling case. */
export function sessionBudgetExampleSpent(): LensSession {
  return {
    id: 'session-ex-budget-spent',
    state: 'active',
    label: 'statement sweep',
    tabs: [],
    activeTabId: null,
    openedAt: 1_737_679_200_000,
    lastActedAt: 1_737_679_500_000,
    fetchBudget: 40,
    fetchUsed: 40,
  };
}

/** A zero-pace session: fetches used but the clock long stopped. */
export function sessionBudgetExampleStalled(): LensSession {
  return {
    id: 'session-ex-budget-stalled',
    state: 'suspended',
    label: 'tide tables',
    tabs: [],
    activeTabId: null,
    openedAt: 1_737_679_200_000,
    lastActedAt: 1_737_679_260_000,
    fetchBudget: 40,
    fetchUsed: 6,
  };
}

/** The worked examples, each annotated with what the call should produce. */
export const sessionBudgetExamples: readonly {
  readonly label: string;
  readonly session: LensSession;
  readonly at: number;
  readonly expect: string;
}[] = [
  {
    label: 'a calm session gets the status line and a quiet close',
    session: sessionBudgetExampleCalm(),
    at: 1_737_679_500_000,
    expect:
      'Ten percent used, band calm; the pace line reports the burn since open and the audit closes with the no-action-needed line.',
  },
  {
    label: 'the warn band names the choice while it is still open',
    session: sessionBudgetExampleWarn(),
    at: 1_737_679_500_000,
    expect:
      'Eighty-three percent used draws the warn line with the seven remaining fetches counted, plus the burn-rate projection.',
  },
  {
    label: 'the spent session carries the canonical block reason',
    session: sessionBudgetExampleSpent(),
    at: 1_737_679_500_000,
    expect:
      'The audit emits the exact sessionBudgetBlockReason string; CanFetch answers no with the same words, and nothing else is attempted.',
  },
  {
    label: 'a suspended session freezes its numbers',
    session: sessionBudgetExampleStalled(),
    at: 1_737_700_000_000,
    expect:
      'The elapsed clock is long but the pace line still reports honestly; the audit notes the suspension and that the budget holds until resume.',
  },
  {
    label: 'an overdraw clamps at the ceiling and says so',
    session: sessionBudgetExampleWarn(),
    at: 1_737_679_500_000,
    expect:
      'Charging 10 fetches against 7 remaining clamps fetchUsed at the ceiling of 40 and flags the clamp, so the ledger never reads above the allowance.',
  },
  {
    label: 'a closed session spends nothing',
    session: { ...sessionBudgetExampleCalm(), state: 'closed' },
    at: 1_737_679_500_000,
    expect:
      'CanFetch refuses with the closed-session line before the budget number is even consulted.',
  },
];

/** The canonical block reason for the spent example, as a checkable output. */
export function sessionBudgetExampleBlockReason(): string {
  return sessionBudgetBlockReason(sessionBudgetExampleSpent());
}
