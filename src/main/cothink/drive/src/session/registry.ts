/**
 * -----------------------------------------------------
 *
 * The session policy row with a lookup, plus every session helper, re-exported
 * so the family has one front door. The session modules ship machines and
 * helpers, not policy rows, so the policy is defined here: the budget and
 * attempt limits come from the GOAL-DRIVE canon, and its evaluate enforces
 * the discipline the status machine's transitions table already states.
 *
 */


import { TRANSITIONS, TERMINAL_STATUSES, DEFAULT_HALT_REASON } from './status-machine';
import type { DriveSession, DriveSessionPolicy } from '../types';

/** Every status the transitions table knows about, in table order. */
const KNOWN_STATUSES: readonly string[] = TRANSITIONS.reduce<string[]>((statuses, rule) => {
  if (!statuses.includes(rule.from)) statuses.push(rule.from);
  if (!statuses.includes(rule.to)) statuses.push(rule.to);
  return statuses;
}, []);

/** Audit one session against the canon. Pure: session and tick in, lines out. */
function sessionFindings(session: DriveSession, now: number): readonly string[] {
  const findings: string[] = [];
  if (!KNOWN_STATUSES.includes(session.status)) {
    findings.push("status '" + session.status + "' is not in the transitions table; the session is off the law");
    return findings;
  }
  if (session.lastActedAt > now) {
    findings.push('lastActedAt is ahead of the current tick; hosts pass ticks in order, so the stamp is suspect');
  }
  if (TERMINAL_STATUSES.includes(session.status) && session.closedAt === null) {
    findings.push("terminal status '" + session.status + "' must carry closedAt; closure is written once, at the terminal move");
  }
  if (!TERMINAL_STATUSES.includes(session.status) && session.closedAt !== null) {
    findings.push("status '" + session.status + "' is not terminal but closedAt is set; only a terminal move closes a session");
  }
  const hotSteps = session.steps.filter((step) => {
    return (step.status === 'pending' || step.status === 'active') && step.attempts >= MAX_ATTEMPTS_PER_STEP;
  });
  for (const step of hotSteps) {
    findings.push(
      "step '" + step.id + "' has " + String(step.attempts) +
      ' attempts against the cap of ' + String(MAX_ATTEMPTS_PER_STEP) +
      '; work the stall ladder or ask the user',
    );
  }
  if (session.criteria.length > MAX_CRITERIA) {
    findings.push(
      'the session carries ' + String(session.criteria.length) +
      ' criteria over the cap of ' + String(MAX_CRITERIA) +
      '; merge or drop the weakest before verifying',
    );
  }
  if (session.status === 'awaiting-user' && session.pendingQuestion.length === 0) {
    findings.push('the session is awaiting the user with no question pending; ask one clear question or resume');
  }
  if (session.status === 'halted-safety' && session.haltReason.length === 0) {
    findings.push('the session halted without a safety line; the default reads: ' + DEFAULT_HALT_REASON);
  }
  if (session.status === 'paused-budget') {
    findings.push('budget pause holds; announce it out loud and resume on the next tick with budget');
  }
  if (session.status === 'done') {
    const unverified = session.criteria.filter((criterion) => criterion.critical && !criterion.satisfied);
    if (unverified.length > 0) {
      findings.push('the session reads done with ' + String(unverified.length) + ' critical criteria unverified; unverified success is not done');
    }
  }
  return findings;
}

/** The canon limits this policy encodes; the registry is the one place they live. */
const MAX_ATTEMPTS_PER_STEP = 4;
const MAX_CRITERIA = 12;

/** The one session policy the drive family ships, as the canon states it. */
export const standardDriveSessionPolicy: DriveSessionPolicy = {
  id: 'drive.session.policy-standard',
  name: 'Standard Drive Session',
  purpose: 'The one session policy: budget pauses are announced and resume on the next tick, steps get four tries before escalation, and a session carries at most twelve criteria.',
  note: 'The evaluate enforces the discipline the status machine already states: statuses from the table, closure only at terminals, one pending question at a time, and no done without verified critical criteria.',
  budgetBehavior: 'announce-and-resume',
  maxAttemptsPerStep: MAX_ATTEMPTS_PER_STEP,
  maxCriteria: MAX_CRITERIA,
  evaluate: (session, now) => sessionFindings(session, now),
};

/** Every session policy the drive family carries. */
export const DRIVE_SESSION_POLICIES: readonly DriveSessionPolicy[] = [
  standardDriveSessionPolicy,
];

/** Policy count, derived so the array stays the single truth. */
export const DRIVE_SESSION_COUNT: number = DRIVE_SESSION_POLICIES.length;

/** One session policy by id. Pure. */
export function driveSessionPolicyById(id: string): DriveSessionPolicy | undefined {
  return DRIVE_SESSION_POLICIES.find((policy) => policy.id === id);
}

/** One line per policy: budget behavior, attempt cap, criteria cap. Pure. */
export function driveSessionPolicyLines(): readonly string[] {
  return DRIVE_SESSION_POLICIES.map((policy) => {
    return (
      policy.id +
      ' — ' + policy.name +
      '; budget ' + policy.budgetBehavior +
      ', max attempts per step ' + String(policy.maxAttemptsPerStep) +
      ', max criteria ' + String(policy.maxCriteria) +
      '. ' + policy.note
    );
  });
}

// -- Session helpers, re-exported for the family front door. ---------------

export { openGoal } from './open-goal';
export { planSteps, suggestSteps } from './plan-goal';
export { transition } from './status-machine';
export { activateStep, completeStep, failStep } from './step-machine';
export { askUser, resumeFromUser } from './await-user';
export { pauseOnBudget, resumeOnBudget } from './pause-resume';
export { sessionReport } from './session-report';
