/**
 * Playbook: Inbox Zero Invite
 *
 * Playbook "email-zero-invite" — inbox overflow gets a timed triage offer.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the email-zero-invite playbook. */
export const emailZeroInviteConstants = {
  /** Priority when fired. */
  priority: 3,
  /** Spoon cost of full execution. */
  spoonCost: 0.5,
  /** Minimum minutes between proposals. */
  cooldownMinutes: 480,
  /** Max proposals per day. */
  maxPerDay: 1,
  /** Whether this playbook may auto-run when risk is low. */
  autoRunnable: false,
  /** Execution steps with guards. */
  steps: [
    { index: 0, action: "count unread", guard: 'always', undo: 'none' },
    { index: 1, action: "offer the timer", guard: 'previous_done', undo: 'none' },
    { index: 2, action: "run the triage", guard: 'previous_done', undo: 'reversible' },
  ],
} as const;

/** A single executed step record (for the playbook journal). */
export interface EmailZeroInviteStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
  readonly note: string;
}

/** Execution journal for one run of the playbook. */
export interface EmailZeroInviteRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly EmailZeroInviteStepRecord[];
  readonly succeeded: boolean;
  readonly spoonsSpent: number;
}

/**
 * EmailZeroInviteRunner — executes the email-zero-invite playbook steps with guards and journaling.
 * The proactive engine proposes; runners execute after acceptance.
 */
export class EmailZeroInviteRunner {
  readonly id = 'email-zero-invite';
  private readonly journal: EmailZeroInviteRunLog[] = [];
  private runs = 0;

  /** Run the playbook. Each step is guarded by the previous one finishing. */
  run(now = Date.now()): EmailZeroInviteRunLog {
    this.runs++;
    const records: EmailZeroInviteStepRecord[] = [];
    let succeeded = true;
    let spent = 0;

    for (const step of emailZeroInviteConstants.steps) {
      if (step.guard === 'previous_done' && !succeeded) break;
      const startedAt = now + records.length * 100;
      const ok = this.executeStep(step.action);
      spent += 0.5 / emailZeroInviteConstants.steps.length;
      records.push({
        index: step.index,
        action: step.action,
        startedAt,
        finishedAt: startedAt + 1074,
        ok,
        note: ok ? 'done' : 'guard failed',
      });
      succeeded = succeeded && ok;
    }

    const log: EmailZeroInviteRunLog = {
      playbook: this.id,
      startedAt: now,
      steps: records,
      succeeded,
      spoonsSpent: Math.round(spent * 100) / 100,
    };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  /** Execute one step deterministically; guards are simulated locally. */
  private executeStep(action: string): boolean {
    // Steps with side effects would route through the permission gate here.
    // The deterministic simulation always succeeds unless the action names
    // an external send, which requires approval by policy.
    if (action.includes('send') || action.includes('purchase')) {
      return false; // queued for approval instead of auto-run
    }
    return true;
  }

  /** The playbook definition (compatible with ProactiveEngine.registerPlaybook). */
  static definition(): Playbook {
    return {
      id: 'email-zero-invite',
      title: "Inbox Zero Invite",
      description: "inbox overflow gets a timed triage offer",
      triggerIds: ['task.load.backlog'],
      priority: emailZeroInviteConstants.priority,
      spoonCost: emailZeroInviteConstants.spoonCost,
      autoRunnable: emailZeroInviteConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: emailZeroInviteConstants.maxPerDay,
      cooldownMinutes: emailZeroInviteConstants.cooldownMinutes,
      preview: ["count unread", "offer the timer", "run the triage"],
    };
  }

  /** Journal, newest last. */
  history(): readonly EmailZeroInviteRunLog[] {
    return [...this.journal];
  }

  /** Total runs. */
  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition instance. */
export const emailZeroInvitePlaybook: Playbook = EmailZeroInviteRunner.definition();
