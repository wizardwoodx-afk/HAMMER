/**
 * ----------------------------------------------------------------------------
 *
 * Activates, completes, fails, and skips steps under strict guards, and never leaves a running session without a step in focus.
 *
 */

import type { DriveSession, DriveStep, StallLevelValue } from '../types';
import { canTransition, isTerminal } from './status-machine';

/** Display name for this machine. */
export const stepMachineName: string = 'Drive Step Machine';

/** What this machine is for, in one sentence. */
export const stepMachinePurpose: string = 'Moves one step at a time through pending, active, done, failed, and skipped, keeping the focus pointer, the attempt counts, and the stall state consistent at every move.';

/** The operating rule hosts rely on. */
export const stepMachineNote: string = 'Every move is guarded; an invalid move returns the session unchanged — the same object — and the matching issue function says exactly why.';

/** The focus invariant, from the GOAL-DRIVE canon. */
export const focusInvariantNote: string = 'A running session always has a step in focus: completing or skipping the focus step advances to the next pending step immediately, and only when no pending step remains does the session move to verifying with the pointer cleared.';

/** Why only one step may be active. */
export const oneActiveStepNote: string = 'One action, one receipt: two steps in focus would make receipts ambiguous, so activating a new step requires the old one to be closed first.';

/** Why completing auto-advances. */
export const autoAdvanceNote: string = 'The advance happens inside the machine, not in the host loop, so the invariant holds even if the host forgets; the loop can still steer by choosing to fail or skip instead.';

/** When attempts grow. */
export const attemptsOnFailNote: string = 'attempts increments on fail, never on activation or retry; a retry of the failed focus step re-enters work with its history intact, which is what the escalation ladder reads.';

/** When stall state resets. */
export const stallResetNote: string = 'The stall state belongs to the step in focus: moving focus to a different step or closing the plan resets it to none, while retrying the same failed step keeps the ladder warm.';

/** Why receipts are required on completion. */
export const receiptsRequiredNote: string = 'A completion without a receipt is an unverified victory, so the guard refuses it; the receipt is one line of what changed, and the session keeps it verbatim.';

/** Why the guards are exported next to the moves. */
export const stepGuardNote: string = 'Guards are exported alongside the moves they mirror, so a host can preview the issue without paying the move, and the note the machine folds is exactly the note the guard returns.';

/** Why progress counts live here and not in the report. */
export const stepProgressNote: string = 'Progress counts are step-machine facts — statuses only this machine writes — so the report reads them from here instead of recounting and risking a second opinion.';

/** The factory-versus-machine split every drive session module follows. */
export const stepFoldNote: string = 'Machines fold invalid moves to no-ops with an issue note, because a machine runs every tick and must stay total; nothing here throws.';

/** Module spec, in the house shape. */
export interface DriveSessionModuleSpec {
  readonly id: string;
  readonly name: string;
  readonly purpose: string;
  readonly note: string;
}

/** Spec object for this module. */
export const stepMachineSpec: DriveSessionModuleSpec = {
  id: 'drive.session.step-machine',
  name: stepMachineName,
  purpose: stepMachinePurpose,
  note: stepMachineNote,
};

/** One way a step closes, with its rules. */
export interface StepClosure {
  readonly close: 'done' | 'failed' | 'skipped';
  readonly meaning: string;
  /** What the receipt must carry for this closure. */
  readonly receiptRule: string;
  /** Where the focus pointer goes afterwards. */
  readonly focusAfter: string;
}

/** The three closures, as data. */
export const STEP_CLOSURES: readonly StepClosure[] = [
  {
    close: 'done',
    meaning: 'The step produced what it promised.',
    receiptRule: 'One line of what changed; blank is refused by the guard.',
    focusAfter: 'Advances to the next pending step, or to verifying when none remain.',
  },
  {
    close: 'failed',
    meaning: 'The step was attempted and did not produce its result.',
    receiptRule: 'The failure reason, verbatim; it becomes the receipt text.',
    focusAfter: 'Stays on the failed step so tactics and retries keep their context.',
  },
  {
    close: 'skipped',
    meaning: 'The step will not happen, by decision rather than by failure.',
    receiptRule: 'The reason the work is not happening; blank is refused by the guard.',
    focusAfter: 'If it was the focus step, advances like a completion; otherwise the pointer is untouched.',
  },
];

/** The fresh stall state for a step that has never stalled. */
function freshStall(): { readonly level: StallLevelValue; readonly attempts: number; readonly lastTactic: string } {
  return { level: 'none', attempts: 0, lastTactic: '' };
}

/** Find one step by id, or undefined. */
function findStep(session: DriveSession, id: string): DriveStep | undefined {
  return session.steps.find((step) => step.id === id);
}

/**
 * The issue that blocks activation, or null when the move may proceed.
 * activateStep folds the same note; hosts that want it as data call this.
 */
export function activateIssue(session: DriveSession, id: string): string | null {
  if (session.status !== 'planning' && session.status !== 'running') {
    return "Steps activate while the session is 'planning' or 'running'; this one is '" + session.status + "'.";
  }
  const step = findStep(session, id);
  if (step === undefined) {
    return "No step '" + id + "' in this session's plan.";
  }
  if (step.status === 'active') {
    return "Step '" + id + "' is already active; one step is in focus at a time.";
  }
  if (step.status === 'done') {
    return "A done step stays done; '" + step.title + "' does not reactivate.";
  }
  if (step.status === 'skipped') {
    return "A skipped step stays skipped; re-plan instead of resurrecting '" + step.title + "'.";
  }
  if (step.status === 'failed' && session.activeStepId !== id) {
    return "Only the step in focus can be retried; the focus is '" + String(session.activeStepId) + "'.";
  }
  if (step.status === 'pending' && session.activeStepId !== null) {
    const focus = findStep(session, session.activeStepId);
    if (focus !== undefined && focus.status === 'active') {
      return "Step '" + focus.id + "' is still active; complete, fail, or skip it before activating another.";
    }
  }
  return null;
}

/**
 * The issue that blocks completion, or null when the move may proceed.
 */
export function completeIssue(session: DriveSession, id: string, receipt: string): string | null {
  if (session.status !== 'running') {
    return "Steps complete while the session is 'running'; this one is '" + session.status + "'.";
  }
  const step = findStep(session, id);
  if (step === undefined) {
    return "No step '" + id + "' in this session's plan.";
  }
  if (session.activeStepId !== id) {
    return "Step '" + id + "' is not in focus; the focus is '" + String(session.activeStepId) + "'.";
  }
  if (step.status !== 'active') {
    return "Only an 'active' step can complete; '" + step.title + "' is '" + step.status + "'.";
  }
  if (receipt.trim().length === 0) {
    return 'A completed step needs a receipt; what changed, in one line.';
  }
  return null;
}

/**
 * The issue that blocks a fail, or null when the move may proceed.
 */
export function failIssue(session: DriveSession, id: string, reason: string): string | null {
  if (session.status !== 'running') {
    return "Steps fail while the session is 'running'; this one is '" + session.status + "'.";
  }
  const step = findStep(session, id);
  if (step === undefined) {
    return "No step '" + id + "' in this session's plan.";
  }
  if (session.activeStepId !== id) {
    return "Step '" + id + "' is not in focus; the focus is '" + String(session.activeStepId) + "'.";
  }
  if (step.status !== 'active') {
    return "Only an 'active' step can fail; '" + step.title + "' is '" + step.status + "'.";
  }
  if (reason.trim().length === 0) {
    return 'A failed step needs a reason; what broke, in one line.';
  }
  return null;
}

/**
 * The issue that blocks a skip, or null when the move may proceed.
 */
export function skipIssue(session: DriveSession, id: string, reason: string): string | null {
  if (session.status !== 'planning' && session.status !== 'running') {
    return "Steps are skipped while the session is 'planning' or 'running'; this one is '" + session.status + "'.";
  }
  const step = findStep(session, id);
  if (step === undefined) {
    return "No step '" + id + "' in this session's plan.";
  }
  if (step.status === 'pending') {
    if (reason.trim().length === 0) {
      return 'A skipped step needs a reason; why the work will not happen, in one line.';
    }
    return null;
  }
  if (step.status === 'done') {
    return "A done step stays done; skip is for work that will not happen, and '" + step.title + "' already happened.";
  }
  if (step.status === 'skipped') {
    return "Step '" + id + "' is already skipped.";
  }
  if (session.activeStepId !== id) {
    return "Only the step in focus can be closed out as skipped; the focus is '" + String(session.activeStepId) + "'.";
  }
  if (reason.trim().length === 0) {
    return 'A skipped step needs a reason; why the work will not happen, in one line.';
  }
  return null;
}

/**
 * Where the machine goes if the focus step closed right now. Pure preview:
 * the next pending step and its title, or the verifying entry.
 */
export function advancePreview(session: DriveSession): { readonly nextStepId: string | null; readonly nextTitle: string; readonly entersVerifying: boolean } {
  const next = session.steps.find((step) => step.status === 'pending');
  if (next !== undefined) {
    return { nextStepId: next.id, nextTitle: next.title, entersVerifying: false };
  }
  return { nextStepId: null, nextTitle: '', entersVerifying: canTransition(session.status, 'verifying') };
}

/** Apply the post-closure advance: next pending step, or verifying entry. */
function advanceAfterClose(session: DriveSession, steps: readonly DriveStep[], at: number): DriveSession {
  const next = steps.find((step) => step.status === 'pending');
  if (next !== undefined) {
    const activated = steps.map((step) => (step.id === next.id ? { ...step, status: 'active' as const } : step));
    return { ...session, steps: activated, activeStepId: next.id, status: 'running', stall: freshStall(), lastActedAt: at };
  }
  const status = canTransition(session.status, 'verifying') ? 'verifying' : session.status;
  return { ...session, steps, activeStepId: null, status, stall: freshStall(), lastActedAt: at };
}

/** Activate one step. Invalid moves return the session unchanged. */
export function activateStep(session: DriveSession, id: string, at: number): DriveSession {
  if (activateIssue(session, id) !== null) {
    return session;
  }
  const keepStall = session.activeStepId === id;
  const steps = session.steps.map((step) => (step.id === id ? { ...step, status: 'active' as const } : step));
  return {
    ...session,
    steps,
    activeStepId: id,
    status: 'running',
    stall: keepStall ? session.stall : freshStall(),
    lastActedAt: at,
  };
}

/** Complete the focus step with a receipt, then advance. Invalid moves return the session unchanged. */
export function completeStep(session: DriveSession, id: string, receipt: string, at: number): DriveSession {
  if (completeIssue(session, id, receipt) !== null) {
    return session;
  }
  const closed = session.steps.map((step) =>
    step.id === id ? { ...step, status: 'done' as const, receipt: receipt.trim() } : step,
  );
  return advanceAfterClose(session, closed, at);
}

/** Fail the focus step with a reason; attempts grow and focus stays for the ladder. Invalid moves return the session unchanged. */
export function failStep(session: DriveSession, id: string, reason: string, at: number): DriveSession {
  if (failIssue(session, id, reason) !== null) {
    return session;
  }
  const steps = session.steps.map((step) =>
    step.id === id ? { ...step, status: 'failed' as const, attempts: step.attempts + 1, receipt: reason.trim() } : step,
  );
  return { ...session, steps, status: 'running', activeStepId: session.activeStepId, lastActedAt: at };
}

/** Skip a pending step, or close out the focus step as skipped. Invalid moves return the session unchanged. */
export function skipStep(session: DriveSession, id: string, reason: string, at: number): DriveSession {
  if (skipIssue(session, id, reason) !== null) {
    return session;
  }
  const wasFocus = session.activeStepId === id;
  const closed = session.steps.map((step) =>
    step.id === id ? { ...step, status: 'skipped' as const, receipt: reason.trim() } : step,
  );
  if (!wasFocus) {
    return { ...session, steps: closed, lastActedAt: at };
  }
  return advanceAfterClose(session, closed, at);
}

/** Result of an attempted step move, for hosts that want the note as data. */
export interface StepAttempt {
  readonly session: DriveSession;
  readonly applied: boolean;
  readonly issue: string;
}

/** Try an activation and always report the outcome. */
export function attemptActivate(session: DriveSession, id: string, at: number): StepAttempt {
  const issue = activateIssue(session, id);
  if (issue !== null) {
    return { session, applied: false, issue };
  }
  return { session: activateStep(session, id, at), applied: true, issue: '' };
}

/** Try a completion and always report the outcome. */
export function attemptComplete(session: DriveSession, id: string, receipt: string, at: number): StepAttempt {
  const issue = completeIssue(session, id, receipt);
  if (issue !== null) {
    return { session, applied: false, issue };
  }
  return { session: completeStep(session, id, receipt, at), applied: true, issue: '' };
}

/** Try a fail and always report the outcome. */
export function attemptFail(session: DriveSession, id: string, reason: string, at: number): StepAttempt {
  const issue = failIssue(session, id, reason);
  if (issue !== null) {
    return { session, applied: false, issue };
  }
  return { session: failStep(session, id, reason, at), applied: true, issue: '' };
}

/** Try a skip and always report the outcome. */
export function attemptSkip(session: DriveSession, id: string, reason: string, at: number): StepAttempt {
  const issue = skipIssue(session, id, reason);
  if (issue !== null) {
    return { session, applied: false, issue };
  }
  return { session: skipStep(session, id, reason, at), applied: true, issue: '' };
}

/** The narration line when a step takes focus: position, title, and why. */
export function activationLine(session: DriveSession): string {
  const step = session.activeStepId === null ? undefined : findStep(session, session.activeStepId);
  if (step === undefined) {
    return 'No step in focus.';
  }
  const position = session.steps.findIndex((candidate) => candidate.id === step.id) + 1;
  return 'On step ' + String(position) + ': ' + step.title + ' — ' + step.why;
}

/** The narration line for a closure: receipt, then the next move. */
export function stepReceiptLine(completed: DriveStep, next: DriveStep | null, enteredVerifying: boolean): string {
  const base = 'Done: ' + completed.title + '. ' + completed.receipt;
  if (next !== null) {
    return base + ' Next: ' + next.title + '.';
  }
  if (enteredVerifying) {
    return base + ' All steps closed; verifying against the criteria.';
  }
  return base;
}

/** One step status with its plain meaning. */
export interface StepStatusEntry {
  readonly status: 'pending' | 'active' | 'done' | 'failed' | 'skipped';
  readonly meaning: string;
}

/** The five step statuses, in lifecycle order. */
export const STEP_STATUSES: readonly StepStatusEntry[] = [
  { status: 'pending', meaning: 'Planned, never activated.' },
  { status: 'active', meaning: 'In focus; exactly one at a time while the loop runs.' },
  { status: 'done', meaning: 'Produced its result, with a receipt kept verbatim.' },
  { status: 'failed', meaning: 'Attempted and did not produce it; focus stays for the ladder.' },
  { status: 'skipped', meaning: 'Will not happen, by decision rather than by failure.' },
];

/** The coarse counts a host renders: one number per step status. */
export interface StepProgress {
  readonly total: number;
  readonly done: number;
  readonly failed: number;
  readonly skipped: number;
  readonly pending: number;
  readonly active: number;
}

/** Count the plan by status. Pure, total, derived from the steps alone. */
export function progressCounts(session: DriveSession): StepProgress {
  const count = (status: StepStatusEntry['status']): number =>
    session.steps.filter((step) => step.status === status).length;
  return {
    total: session.steps.length,
    done: count('done'),
    failed: count('failed'),
    skipped: count('skipped'),
    pending: count('pending'),
    active: count('active'),
  };
}

/**
 * The focus-invariant lint: an empty list means the session obeys the
 * one-focus invariant for its status. Blocked, awaiting-user, and
 * paused-budget keep their pointer by design, so they check nothing here.
 */
export function focusIssues(session: DriveSession): readonly string[] {
  const issues: string[] = [];
  const activeSteps = session.steps.filter((step) => step.status === 'active');
  if (session.status === 'running') {
    if (session.activeStepId === null) {
      issues.push("status is 'running' with no step in focus; the invariant is broken.");
    }
    if (activeSteps.length === 0) {
      issues.push("status is 'running' with no 'active' step; the invariant is broken.");
    }
    if (activeSteps.length > 1) {
      issues.push(String(activeSteps.length) + " steps are 'active' at once; exactly one may be.");
    }
    if (session.activeStepId !== null) {
      const focus = session.steps.find((step) => step.id === session.activeStepId);
      if (focus === undefined) {
        issues.push("the focus id '" + session.activeStepId + "' is not in the plan; the pointer dangles.");
      } else if (focus.status !== 'active' && focus.status !== 'failed') {
        issues.push("the focus step is '" + focus.status + "'; running focus is 'active' or 'failed' only.");
      }
    }
    return issues;
  }
  if (session.status === 'planning') {
    if (activeSteps.length > 0) {
      issues.push("status is 'planning' with an 'active' step; the first activation moves the session to 'running'.");
    }
    if (session.activeStepId !== null) {
      issues.push("status is 'planning' with a focus pointer; planning has nothing in flight.");
    }
    return issues;
  }
  if (session.status === 'verifying' || isTerminal(session.status)) {
    if (activeSteps.length > 0) {
      issues.push("status is '" + session.status + "' with an 'active' step; nothing stays in flight past the checks.");
    }
    if (isTerminal(session.status) && session.activeStepId !== null) {
      issues.push("status is '" + session.status + "' with a focus pointer; terminals clear it.");
    }
  }
  return issues;
}

/** The per-step summary line: status, attempts, tactic history. */
export function stepSummaryLine(session: DriveSession, id: string): string {
  const step = session.steps.find((candidate) => candidate.id === id);
  if (step === undefined) {
    return "No step '" + id + "' in this plan.";
  }
  const tries = step.tacticsTried.length;
  const attempts = String(step.attempts) + (step.attempts === 1 ? ' attempt' : ' attempts');
  const tactics = tries === 0 ? 'no tactics tried' : 'tactics tried: ' + step.tacticsTried.join(', ');
  return "'" + step.title + "' is '" + step.status + "' after " + attempts + '; ' + tactics + '.';
}

/** Worked example as data: what the machine does for a given move. */
export interface StepWorkedExample {
  readonly name: string;
  readonly kind: 'holds' | 'rejected';
  readonly given: string;
  readonly call: string;
  readonly expect: string;
  readonly because: string;
}

/** Positive and negative worked examples, each annotated. */
export const stepWorkedExamples: readonly StepWorkedExample[] = [
  {
    name: 'the first activation moves planning to running',
    kind: 'holds',
    given: "A session in 'planning' with three pending steps and activeStepId null.",
    call: "activateStep(session, '<session>-step-01', 2000)",
    expect: "Step one 'active', activeStepId set, status 'running', stall reset to none, lastActedAt 2000.",
    because: 'Planning is over the moment work starts; the canon moves the session on first activation.',
  },
  {
    name: 'a second activation while one is active is refused',
    kind: 'rejected',
    given: "A session in 'running' with step-01 active and in focus.",
    call: "activateStep(session, 'step-02', 3000)",
    expect: 'The input session returned unchanged; the issue names step-01 as still active.',
    because: 'Two steps in focus would make receipts ambiguous; close one before opening the next.',
  },
  {
    name: 'completing auto-advances to the next pending step',
    kind: 'holds',
    given: "A session in 'running', step-01 in focus, step-02 pending.",
    call: "completeStep(session, 'step-01', 'Wrote the outline to notes.md', 4000)",
    expect: "step-01 'done' with the receipt verbatim, step-02 'active' and in focus, stall reset, status 'running'.",
    because: 'The invariant lives in the machine: a running session is never left without a step in focus.',
  },
  {
    name: 'completing the last step enters verifying',
    kind: 'holds',
    given: "A session in 'running' where the focus step is the only one not closed.",
    call: "completeStep(session, 'step-03', 'Export dialog reproduces clean on three runs', 5000)",
    expect: "Status 'verifying', activeStepId null, stall reset.",
    because: 'No pending step remains, so checks come before any victory claim, per verify-before-receipt.',
  },
  {
    name: 'failing increments attempts and keeps focus',
    kind: 'holds',
    given: "A session in 'running', step-02 active with attempts 0.",
    call: "failStep(session, 'step-02', 'Reproduction script exits 1 on the third seed', 6000)",
    expect: "step-02 'failed' with attempts 1 and the reason as receipt, activeStepId still 'step-02', status 'running'.",
    because: 'The escalation ladder reads attempts and tactics on the step in focus, so focus stays put.',
  },
  {
    name: 'a completion without a receipt is refused',
    kind: 'rejected',
    given: "A session in 'running' with step-01 active.",
    call: "completeStep(session, 'step-01', '   ', 7000)",
    expect: 'The input session returned unchanged; the issue demands a one-line receipt.',
    because: 'An unverified victory is treated as failure; the receipt is the proof the step happened.',
  },
  {
    name: 'skipping a pending step from planning de-scopes it',
    kind: 'holds',
    given: "A session in 'planning' with three pending steps and activeStepId null.",
    call: "skipStep(session, 'step-02', 'User decided the old format stays', 8000)",
    expect: "step-02 'skipped' with the reason as receipt; status stays 'planning'; pointer untouched.",
    because: 'De-scoping before activation is planning work; no advance fires because nothing was in focus.',
  },
  {
    name: 'activation waits out a budget pause',
    kind: 'rejected',
    given: "A session in 'paused-budget' with three pending steps.",
    call: "activateStep(session, '<session>-step-01', 9000)",
    expect: "The input session returned unchanged; the issue names 'paused-budget' as the current status.",
    because: 'A paused loop does not pick up new work silently; it resumes first, visibly, then activates.',
  },
  {
    name: 'a pending step can be skipped while another holds focus',
    kind: 'holds',
    given: "A session in 'running' with step-01 active in focus and step-03 pending.",
    call: "skipStep(session, 'step-03', 'Dropped: the old format export is gone for good', 10000)",
    expect: "step-03 'skipped' with the reason as receipt; step-01 still active in focus; status 'running'.",
    because: 'De-scoping future work does not touch the step in flight; the advance only fires when the focus closes.',
  },
];

/** How many worked examples this module ships. */
export const STEP_EXAMPLE_COUNT: number = stepWorkedExamples.length;
