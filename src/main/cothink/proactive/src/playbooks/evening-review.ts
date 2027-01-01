/**
 * Playbook: Run the Evening Review
 *
 * Playbook "evening-review" — the day ends with a clean closing loop.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the evening-review playbook. */
export const eveningReviewConstants = {
  /** Priority when fired. */
  priority: 3,
  /** Spoon cost of full execution. */
  spoonCost: 0.5,
  /** Minimum minutes between proposals. */
  cooldownMinutes: 60,
  /** Max proposals per day. */
  maxPerDay: 1,
  /** Whether this playbook may auto-run when risk is low. */
  autoRunnable: false,
  /** Execution steps with guards. */
  steps: [
    { index: 0, action: "collect wins and slips", guard: 'always', undo: 'none' },
    { index: 1, action: "pick tomorrow top three", guard: 'previous_done', undo: 'none' },
    { index: 2, action: "close the day", guard: 'previous_done', undo: 'reversible' },
  ],
} as const;

/** A single executed step record (for the playbook journal). */
export interface EveningReviewStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
  readonly note: string;
}

/** Execution journal for one run of the playbook. */
export interface EveningReviewRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly EveningReviewStepRecord[];
  readonly succeeded: boolean;
  readonly spoonsSpent: number;
}

/**
 * EveningReviewRunner — executes the evening-review playbook steps with guards and journaling.
 * The proactive engine proposes; runners execute after acceptance.
 */
export class EveningReviewRunner {
  readonly id = 'evening-review';
  private readonly journal: EveningReviewRunLog[] = [];
  private runs = 0;

  /** Run the playbook. Each step is guarded by the previous one finishing. */
  run(now = Date.now()): EveningReviewRunLog {
    this.runs++;
    const records: EveningReviewStepRecord[] = [];
    let succeeded = true;
    let spent = 0;

    for (const step of eveningReviewConstants.steps) {
      if (step.guard === 'previous_done' && !succeeded) break;
      const startedAt = now + records.length * 100;
      const ok = this.executeStep(step.action);
      spent += 0.5 / eveningReviewConstants.steps.length;
      records.push({
        index: step.index,
        action: step.action,
        startedAt,
        finishedAt: startedAt + 1911,
        ok,
        note: ok ? 'done' : 'guard failed',
      });
      succeeded = succeeded && ok;
    }

    const log: EveningReviewRunLog = {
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
      id: 'evening-review',
      title: "Run the Evening Review",
      description: "the day ends with a clean closing loop",
      triggerIds: ['evening.review.window'],
      priority: eveningReviewConstants.priority,
      spoonCost: eveningReviewConstants.spoonCost,
      autoRunnable: eveningReviewConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: eveningReviewConstants.maxPerDay,
      cooldownMinutes: eveningReviewConstants.cooldownMinutes,
      preview: ["collect wins and slips", "pick tomorrow top three", "close the day"],
    };
  }

  /** Journal, newest last. */
  history(): readonly EveningReviewRunLog[] {
    return [...this.journal];
  }

  /** Total runs. */
  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition instance. */
export const eveningReviewPlaybook: Playbook = EveningReviewRunner.definition();
