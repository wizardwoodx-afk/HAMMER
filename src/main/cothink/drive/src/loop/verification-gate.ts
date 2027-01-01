/**
 * ----------------------------------------------------------------------------
 *
 * Runs every acceptance criterion check available this tick and builds the completion receipt. Unverified success is failure: the goal is done only when the criteria say so.
 *
 */

import type { CriterionContext, CriterionResult, DriveCriterion, DriveSession, DriveTickContext } from '../types';

/** Display name. */
export const verificationGateName: string = 'Verification Gate';

/** What this gate is for. */
export const verificationGatePurpose: string = 'Reads the criterion check results for the tick, decides whether the goal is verified, and composes the receipt the DONE exit carries.';

/** The gate's stance, in prose. */
export const verificationGateStance: string = 'The goal is done when every acceptance criterion verifies, and only then. A step that claims success without a confirming check is held open, not celebrated.';

/** How the gate fails when tuned badly. */
export const verificationGateFailureMode: string = 'A gate that trusts a work signal alone declares victory unverified; a gate that demands re-verification of already-verified criteria burns ticks forever. The carry rule fixes both: this tick\'s check wins, and last tick\'s verified state holds until something contradicts it.';

/** Operator note. */
export const verificationGateNote: string = 'Checks arrive in the tick context keyed by criterion id. The host runs the criterion verifiers at the bridge seam and posts the results; the gate never guesses what a check would have said.';

/** The carry rule, in prose. */
export const verificationCarryRule: string = 'A criterion checked this tick takes this tick\'s result. A criterion not checked this tick carries its previous verified state with its previous detail, so a session does not lose verified ground between ticks.';

/** What the gate refuses to do, as one prose line per refusal. */
export const verificationGateRefusals: readonly string[] = [
  'Never counts a criterion as verified without a check result or a carried verified state.',
  'Never re-runs the world; the gate reads results, and the bridge seam runs the checks.',
  'Never rounds a partial pass up; N of M means N of M.',
  'Never hides an unverified criterion from the receipt; the held items are listed, not buried.',
];

// ---------------------------------------------------------------------------
// Result shapes.
// ---------------------------------------------------------------------------

/** One criterion check line the gate produces. */
export interface VerificationLine {
  readonly id: string;
  readonly satisfied: boolean;
  /** One plain sentence saying where the result came from. */
  readonly detail: string;
  /** True when the result came from this tick's checks rather than carried state. */
  readonly fresh: boolean;
}

/** The full verification report for one tick. */
export interface VerificationReport {
  readonly results: readonly VerificationLine[];
  readonly allDone: boolean;
}

// ---------------------------------------------------------------------------
// Gate function.
// ---------------------------------------------------------------------------

/**
 * Run every criterion against this tick's check results.
 * A criterion id present in ctx.checks takes that result; an absent id carries its previous state. The report is done when every criterion reads satisfied.
 */
export function verifyCriteria(session: DriveSession, ctx: DriveTickContext): VerificationReport {
  const results: VerificationLine[] = [];
  for (const criterion of session.criteria) {
    const checked = ctx.checks[criterion.id];
    if (checked !== undefined) {
      results.push({
        id: criterion.id,
        satisfied: checked === true,
        detail: checked
          ? `Check passed this tick (${criterion.kind}): ${criterion.description}`
          : `Check failed this tick (${criterion.kind}): ${criterion.description}`,
        fresh: true,
      });
      continue;
    }
    results.push({
      id: criterion.id,
      satisfied: criterion.satisfied,
      detail: criterion.satisfied
        ? `Carried from a previous verification (${criterion.kind}): ${criterion.lastDetail.length > 0 ? criterion.lastDetail : criterion.description}`
        : `No check this tick (${criterion.kind}); the criterion is still unverified: ${criterion.description}`,
      fresh: false,
    });
  }
  const allDone = results.every((line) => line.satisfied);
  return { results, allDone };
}

/** The count of verified criteria in one report. */
export function verifiedCount(report: VerificationReport): number {
  return report.results.filter((line) => line.satisfied).length;
}

/** The ids of criteria that are not yet verified, in session order. */
export function unverifiedIds(session: DriveSession, ctx: DriveTickContext): readonly string[] {
  return verifyCriteria(session, ctx).results.filter((line) => !line.satisfied).map((line) => line.id);
}

/** The unverified criteria that carry the critical flag; these are the ones an ask must name. */
export function unverifiedCritical(session: DriveSession, ctx: DriveTickContext): readonly DriveCriterion[] {
  const held = new Set(unverifiedIds(session, ctx));
  return session.criteria.filter((criterion) => criterion.critical && held.has(criterion.id));
}

// ---------------------------------------------------------------------------
// Receipt.
// ---------------------------------------------------------------------------

/**
 * The completion receipt for the goal, as the DONE exit delivers it.
 * First line: Done. N of M criteria verified. Then one line per criterion, pass first, held last, each with its detail.
 */
export function receiptFor(session: VerificationReport | DriveSession, results: VerificationReport | readonly VerificationLine[]): string {
  const report = normalizeReport(session, results);
  const done = verifiedCount(report);
  const total = report.results.length;
  const first = report.allDone
    ? `Done. ${done} of ${total} criteria verified.`
    : `Held. ${done} of ${total} criteria verified so far.`;
  const ordered = [...report.results].sort((a, b) => Number(b.satisfied) - Number(a.satisfied));
  const lines = ordered.map((line) => line.satisfied ? `pass — ${line.detail}` : `held — ${line.detail}`);
  return [first, ...lines].join('\n');
}

/** Accept either the tick report alone or a session plus its report; both shapes compose the same receipt. */
function normalizeReport(session: VerificationReport | DriveSession, results: VerificationReport | readonly VerificationLine[]): VerificationReport {
  if (isReport(session)) return session;
  if (isReport(results)) return results;
  return { results, allDone: results.every((line) => line.satisfied) };
}

function isReport(value: unknown): value is VerificationReport {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as VerificationReport;
  return Array.isArray(candidate.results) && typeof candidate.allDone === 'boolean';
}

/** The receipt line the narrate carries on completion, before the multi-line receipt. */
export function completionNarrateLine(report: VerificationReport): string {
  const done = verifiedCount(report);
  const total = report.results.length;
  return `Every criterion verified: ${done} of ${total}. The receipt follows.`;
}

/** The receipt line for a goal that is close but not closed. */
export function heldNarrateLine(report: VerificationReport): string {
  const done = verifiedCount(report);
  const total = report.results.length;
  return `${done} of ${total} criteria verified; the loop keeps working.`;
}

/** The receipt counts in one row, for dashboards that do not want the full text. */
export function receiptCounts(report: VerificationReport): { done: number; held: number; total: number; allDone: boolean } {
  const done = verifiedCount(report);
  return { done, held: report.results.length - done, total: report.results.length, allDone: report.allDone };
}

/** Regression read: fresh fails on criteria that previously verified, by id. */
export function regressions(session: DriveSession, ctx: DriveTickContext): readonly string[] {
  return verifyCriteria(session, ctx).results
    .filter((line) => !line.satisfied && line.fresh && session.criteria.find((criterion) => criterion.id === line.id)?.satisfied === true)
    .map((line) => line.id);
}

/** The session-facing notes the gate hands the report family, in order. */
export function verificationNotes(session: DriveSession, ctx: DriveTickContext): readonly string[] {
  const report = verifyCriteria(session, ctx);
  const counts = receiptCounts(report);
  const notes: string[] = [
    report.allDone ? completionNarrateLine(report) : heldNarrateLine(report),
  ];
  const heldIds = report.results.filter((line) => !line.satisfied).map((line) => line.id);
  if (heldIds.length > 0) notes.push(`Held criteria: ${heldIds.join(', ')}.`);
  const regressed = regressions(session, ctx);
  if (regressed.length > 0) notes.push(`Regressed this tick: ${regressed.join(', ')}; a previously verified check now fails.`);
  if (counts.total === 0) notes.push('The session carries no criteria; the DONE exit cannot fire without a set to verify.');
  return notes;
}

// ---------------------------------------------------------------------------
// Bridge helpers.
// ---------------------------------------------------------------------------

/** Build a criterion context from the parts a host gathers at the bridge seam. Pure. */
export function checkContext(parts: {
  readonly fs?: CriterionContext['fs'];
  readonly lastCommand?: CriterionContext['lastCommand'];
  readonly lensPage?: CriterionContext['lensPage'];
  readonly now: number;
}): CriterionContext {
  return {
    fs: parts.fs ?? {},
    lastCommand: parts.lastCommand,
    lensPage: parts.lensPage,
    now: parts.now,
  };
}

/** Run one criterion's own verifier against a context; the bridge seam uses this before posting to ctx.checks. */
export function runCriterion(criterion: DriveCriterion, ctx: CriterionContext): CriterionResult {
  return criterion.verify(ctx);
}

/** Run every criterion's verifier against one context, as a map from id to result. */
export function runAllCriteria(criteria: readonly DriveCriterion[], ctx: CriterionContext): Readonly<Record<string, CriterionResult>> {
  const out: Record<string, CriterionResult> = {};
  for (const criterion of criteria) {
    out[criterion.id] = criterion.verify(ctx);
  }
  return out;
}

/** Convert a result map into the tick's checks record shape, so hosts post one uniform thing. */
export function checksFromResults(results: Readonly<Record<string, CriterionResult>>): Readonly<Record<string, boolean>> {
  const out: Record<string, boolean> = {};
  for (const id of Object.keys(results)) {
    out[id] = results[id].satisfied;
  }
  return out;
}

/** The step-linkage convention: criteria may declare params.step to attribute themselves to one step. */
export function criteriaForStep(session: DriveSession, stepId: string): readonly DriveCriterion[] {
  return session.criteria.filter((criterion) => criterion.params.step === stepId);
}

/** True when every criterion attributed to a step reads satisfied, using this tick's checks first. */
export function stepCriteriaSatisfied(session: DriveSession, stepId: string, ctx: DriveTickContext): boolean {
  const stepCriteria = criteriaForStep(session, stepId);
  return stepCriteria.every((criterion) => {
    const checked = ctx.checks[criterion.id];
    if (checked !== undefined) return checked === true;
    return criterion.satisfied;
  });
}

/** The step check signal key convention: the host posts step completion under this key. */
export function stepSignalKey(stepId: string): string {
  return `step:${stepId}`;
}

/** Read the step completion signal from a tick context. */
export function stepSignal(stepId: string, ctx: DriveTickContext): boolean {
  return ctx.checks[stepSignalKey(stepId)] === true;
}

// ---------------------------------------------------------------------------
// Pre-tick checklist and prose.
// ---------------------------------------------------------------------------

/** Pre-tick checklist for hosts that want to show the gate's work. */
export function verificationGateChecklist(session: DriveSession, ctx: DriveTickContext): readonly string[] {
  const report = verifyCriteria(session, ctx);
  const fresh = report.results.filter((line) => line.fresh).length;
  const carried = report.results.length - fresh;
  return [
    `Phase: third, after the gates, before the walk.`,
    `Criteria: ${report.results.length} in the session; ${fresh} checked fresh this tick, ${carried} carried.`,
    `Done rule: ${report.allDone ? 'every criterion verified; the DONE exit fires with the receipt' : 'not all verified; the walk continues'}.`,
    `Critical held: ${unverifiedCritical(session, ctx).length === 0 ? 'none' : unverifiedCritical(session, ctx).map((criterion) => criterion.id).join(', ')}.`,
    `Receipt: composed from the report, pass lines first, held lines last.`,
  ];
}

/** Prose operating point for hosts and dashboards. */
export function verificationGateDescribe(): string {
  return `${verificationGateName}: this tick's check wins, carried state holds, the goal is done when every criterion reads satisfied, and the receipt says the counts out loud.`;
}

/** The quiet rule: what verification never does, as prose for the family docs. */
export const verificationNeverLines: readonly string[] = [
  'Verification never approves a step because the step feels finished.',
  'Verification never lowers the bar mid-session; criteria are fixed at plan time.',
  'Verification never lists only the passes; the receipt shows the whole set.',
  'Verification never runs the world itself; it reads results posted at the bridge seam.',
];

// ---------------------------------------------------------------------------
// Worked examples.
// ---------------------------------------------------------------------------

const EXAMPLE_NOW = 1_737_679_200_000;

function exampleCriterion(overrides: Partial<DriveCriterion> & Pick<DriveCriterion, 'id' | 'kind' | 'description'>): DriveCriterion {
  return {
    params: {},
    critical: false,
    satisfied: false,
    lastDetail: '',
    verify: () => ({ satisfied: false, detail: 'not run in this example' }),
    ...overrides,
  };
}

function exampleSession(
  criteria: readonly DriveCriterion[],
  steps: readonly { id: string; title: string; status: 'pending' | 'active' | 'done' | 'failed' | 'skipped' }[],
): DriveSession {
  return {
    id: 'goal-ex-verification',
    goal: 'Publish the archive rebuild for the first quarter.',
    label: 'archive rebuild',
    status: 'verifying',
    scope: 'The local archive directory and its build script only.',
    criteria,
    steps: steps.map((step) => ({
      id: step.id,
      title: step.title,
      why: 'Example step.',
      status: step.status,
      tacticsTried: [],
      attempts: 0,
      receipt: '',
    })),
    activeStepId: null,
    stall: { level: 'none', attempts: 0, lastTactic: '' },
    checkpoints: [],
    openedAt: EXAMPLE_NOW - 40_000_000,
    lastActedAt: EXAMPLE_NOW - 3_000_000,
    closedAt: null,
    pendingQuestion: '',
    haltReason: '',
  };
}

const EXAMPLE_CRITERIA: readonly DriveCriterion[] = [
  exampleCriterion({
    id: 'crit-1',
    kind: 'file-exists',
    description: 'The rebuilt archive index exists in the archive directory.',
    critical: true,
    satisfied: true,
    lastDetail: 'the index file was present at the last check',
  }),
  exampleCriterion({
    id: 'crit-2',
    kind: 'file-contains',
    description: 'The archive index lists the January rebuild.',
    critical: true,
    satisfied: false,
    lastDetail: '',
  }),
  exampleCriterion({
    id: 'crit-3',
    kind: 'count-reaches',
    description: 'The archive index lists all 3 monthly sections.',
    critical: false,
    satisfied: true,
    lastDetail: 'count reached 3 at the last check',
  }),
];

/** Worked example, positive: everything verifies, the DONE receipt carries the counts. */
export const verificationExampleDone = {
  session: exampleSession(EXAMPLE_CRITERIA, [
    { id: 'step-1', title: 'Rebuild the archive index', status: 'done' },
    { id: 'step-2', title: 'Verify the index contents', status: 'done' },
  ]),
  ctx: {
    now: EXAMPLE_NOW,
    budgetLeft: 2,
    checks: { 'crit-1': true, 'crit-2': true, 'crit-3': true },
    safetyFlags: [],
  } as DriveTickContext,
  report: null as VerificationReport | null,
  note: 'verifyCriteria reads three fresh passes; allDone is true. receiptFor opens with: Done. 3 of 3 criteria verified. and lists each pass with its detail.',
};

/** Worked example, positive: one check fails, the receipt says held and the walk continues. */
export const verificationExampleHeld = {
  session: exampleSession(EXAMPLE_CRITERIA, [
    { id: 'step-1', title: 'Rebuild the archive index', status: 'done' },
    { id: 'step-2', title: 'Verify the index contents', status: 'active' },
  ]),
  ctx: {
    now: EXAMPLE_NOW,
    budgetLeft: 2,
    checks: { 'crit-1': true, 'crit-2': false, 'crit-3': true },
    safetyFlags: [],
  } as DriveTickContext,
  report: null as VerificationReport | null,
  note: 'crit-2 fails fresh this tick; the receipt opens with: Held. 2 of 3 criteria verified so far. and lists the held line with its detail, not a shrug.',
};

/** Worked example, positive: carried state holds a verified criterion that was not re-checked. */
export const verificationExampleCarried = {
  session: exampleSession(EXAMPLE_CRITERIA, [
    { id: 'step-1', title: 'Rebuild the archive index', status: 'done' },
  ]),
  ctx: {
    now: EXAMPLE_NOW,
    budgetLeft: 2,
    checks: { 'crit-2': true },
    safetyFlags: [],
  } as DriveTickContext,
  report: null as VerificationReport | null,
  note: 'Only crit-2 is fresh this tick; crit-1 and crit-3 carry their previous verified state with their last details, so verified ground is not lost between ticks.',
};

/** Worked example, negative: a work signal without a confirming check verifies nothing. */
export const verificationExampleNegative = {
  session: exampleSession(EXAMPLE_CRITERIA, [
    { id: 'step-1', title: 'Rebuild the archive index', status: 'done' },
  ]),
  ctx: {
    now: EXAMPLE_NOW,
    budgetLeft: 2,
    checks: { 'step:step-1': true },
    safetyFlags: [],
  } as DriveTickContext,
  report: null as VerificationReport | null,
  note: 'The step signal says the rebuild ran, but no criterion result was posted; the report reads 2 of 3 carried-and-unverified, and crit-2 stays unverified. A step signal is not a criterion result.',
};

/** Worked example, negative: a fresh fail replaces a carried pass, and the receipt shows it. */
export const verificationExampleRegression = {
  session: exampleSession(EXAMPLE_CRITERIA, [
    { id: 'step-1', title: 'Rebuild the archive index', status: 'done' },
  ]),
  ctx: {
    now: EXAMPLE_NOW,
    budgetLeft: 2,
    checks: { 'crit-1': false, 'crit-2': true },
    safetyFlags: [],
  } as DriveTickContext,
  report: null as VerificationReport | null,
  note: 'crit-1 verified last tick and fails fresh this one; this tick wins. regressions names crit-1 and the receipt lists it as held with the fresh detail; no quiet regression.',
};

/** The pre-computed reports for the examples above; hosts can read them as data. */
export const verificationExampleReports: readonly { name: string; report: VerificationReport }[] = [
  { name: 'done', report: verifyCriteria(verificationExampleDone.session, verificationExampleDone.ctx) },
  { name: 'held', report: verifyCriteria(verificationExampleHeld.session, verificationExampleHeld.ctx) },
  { name: 'carried', report: verifyCriteria(verificationExampleCarried.session, verificationExampleCarried.ctx) },
  { name: 'negative', report: verifyCriteria(verificationExampleNegative.session, verificationExampleNegative.ctx) },
];

/** Example receipts as the DONE exit would deliver them. */
export const verificationExampleReceipts: readonly { name: string; receipt: string }[] = [
  { name: 'done', receipt: receiptFor(verificationExampleReports[0].report, verificationExampleReports[0].report.results) },
  { name: 'held', receipt: receiptFor(verificationExampleReports[1].report, verificationExampleReports[1].report.results) },
];

/** Interpretation examples as data: what each verification outcome asks the tick to do next. */
export const verificationOutcomeExamples: readonly { outcome: string; reads: string }[] = [
  { outcome: 'all criteria verified', reads: 'the DONE exit fires; the receipt lists every criterion with its detail' },
  { outcome: 'some criteria held', reads: 'the walk continues; the held lines name exactly what still owes a check' },
  { outcome: 'a fresh fail on a carried pass', reads: 'this tick wins; the pass is replaced by the fail and the receipt shows the regression honestly' },
  { outcome: 'no checks posted at all', reads: 'everything carries; a session with no posted checks and no verified state simply is not done yet' },
];
