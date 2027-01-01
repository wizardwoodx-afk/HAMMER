/**
 * Playbook: Weekly Review Invite
 *
 * Playbook "weekly-review-invite" — friday evenings get the review invitation.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the weekly-review-invite playbook. */
export const weeklyReviewInviteConstants = {
  /** Priority when fired. */
  priority: 3,
  /** Spoon cost of full execution. */
  spoonCost: 0.5,
  /** Minimum minutes between proposals. */
  cooldownMinutes: 1440,
  /** Max proposals per day. */
  maxPerDay: 2,
  /** Whether this playbook may auto-run when risk is low. */
  autoRunnable: false,
  /** Execution steps with guards. */
  steps: [
    { index: 0, action: "invite to review", guard: 'always', undo: 'none' },
    { index: 1, action: "precollect highlights", guard: 'previous_done', undo: 'reversible' },
  ],
} as const;

/** A single executed step record (for the playbook journal). */
export interface WeeklyReviewInviteStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
  readonly note: string;
}

/** Execution journal for one run of the playbook. */
export interface WeeklyReviewInviteRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly WeeklyReviewInviteStepRecord[];
  readonly succeeded: boolean;
  readonly spoonsSpent: number;
}

/**
 * WeeklyReviewInviteRunner — executes the weekly-review-invite playbook steps with guards and journaling.
 * The proactive engine proposes; runners execute after acceptance.
 */
export class WeeklyReviewInviteRunner {
  readonly id = 'weekly-review-invite';
  private readonly journal: WeeklyReviewInviteRunLog[] = [];
  private runs = 0;

  /** Run the playbook. Each step is guarded by the previous one finishing. */
  run(now = Date.now()): WeeklyReviewInviteRunLog {
    this.runs++;
    const records: WeeklyReviewInviteStepRecord[] = [];
    let succeeded = true;
    let spent = 0;

    for (const step of weeklyReviewInviteConstants.steps) {
      if (step.guard === 'previous_done' && !succeeded) break;
      const startedAt = now + records.length * 100;
      const ok = this.executeStep(step.action);
      spent += 0.5 / weeklyReviewInviteConstants.steps.length;
      records.push({
        index: step.index,
        action: step.action,
        startedAt,
        finishedAt: startedAt + 1220,
        ok,
        note: ok ? 'done' : 'guard failed',
      });
      succeeded = succeeded && ok;
    }

    const log: WeeklyReviewInviteRunLog = {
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
      id: 'weekly-review-invite',
      title: "Weekly Review Invite",
      description: "friday evenings get the review invitation",
      triggerIds: ['evening.review.window'],
      priority: weeklyReviewInviteConstants.priority,
      spoonCost: weeklyReviewInviteConstants.spoonCost,
      autoRunnable: weeklyReviewInviteConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: weeklyReviewInviteConstants.maxPerDay,
      cooldownMinutes: weeklyReviewInviteConstants.cooldownMinutes,
      preview: ["invite to review", "precollect highlights"],
    };
  }

  /** Journal, newest last. */
  history(): readonly WeeklyReviewInviteRunLog[] {
    return [...this.journal];
  }

  /** Total runs. */
  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition instance. */
export const weeklyReviewInvitePlaybook: Playbook = WeeklyReviewInviteRunner.definition();
