/**
 * Playbook: Evolve Weekly Review
 *
 * Playbook "evolve-weekly-review" — the self-improvement queue gets its review.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the evolve-weekly-review playbook. */
export const evolveWeeklyReviewConstants = {
  /** Priority when fired. */
  priority: 2,
  /** Spoon cost of full execution. */
  spoonCost: 1,
  /** Minimum minutes between proposals. */
  cooldownMinutes: 10080,
  /** Max proposals per day. */
  maxPerDay: 2,
  /** Whether this playbook may auto-run when risk is low. */
  autoRunnable: false,
  /** Execution steps with guards. */
  steps: [
    { index: 0, action: "present the queue", guard: 'always', undo: 'none' },
    { index: 1, action: "apply decisions", guard: 'previous_done', undo: 'none' },
    { index: 2, action: "schedule verification", guard: 'previous_done', undo: 'reversible' },
  ],
} as const;

/** A single executed step record (for the playbook journal). */
export interface EvolveWeeklyReviewStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
  readonly note: string;
}

/** Execution journal for one run of the playbook. */
export interface EvolveWeeklyReviewRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly EvolveWeeklyReviewStepRecord[];
  readonly succeeded: boolean;
  readonly spoonsSpent: number;
}

/**
 * EvolveWeeklyReviewRunner — executes the evolve-weekly-review playbook steps with guards and journaling.
 * The proactive engine proposes; runners execute after acceptance.
 */
export class EvolveWeeklyReviewRunner {
  readonly id = 'evolve-weekly-review';
  private readonly journal: EvolveWeeklyReviewRunLog[] = [];
  private runs = 0;

  /** Run the playbook. Each step is guarded by the previous one finishing. */
  run(now = Date.now()): EvolveWeeklyReviewRunLog {
    this.runs++;
    const records: EvolveWeeklyReviewStepRecord[] = [];
    let succeeded = true;
    let spent = 0;

    for (const step of evolveWeeklyReviewConstants.steps) {
      if (step.guard === 'previous_done' && !succeeded) break;
      const startedAt = now + records.length * 100;
      const ok = this.executeStep(step.action);
      spent += 1 / evolveWeeklyReviewConstants.steps.length;
      records.push({
        index: step.index,
        action: step.action,
        startedAt,
        finishedAt: startedAt + 1352,
        ok,
        note: ok ? 'done' : 'guard failed',
      });
      succeeded = succeeded && ok;
    }

    const log: EvolveWeeklyReviewRunLog = {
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
      id: 'evolve-weekly-review',
      title: "Evolve Weekly Review",
      description: "the self-improvement queue gets its review",
      triggerIds: ['midweek.cadence'],
      priority: evolveWeeklyReviewConstants.priority,
      spoonCost: evolveWeeklyReviewConstants.spoonCost,
      autoRunnable: evolveWeeklyReviewConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: evolveWeeklyReviewConstants.maxPerDay,
      cooldownMinutes: evolveWeeklyReviewConstants.cooldownMinutes,
      preview: ["present the queue", "apply decisions", "schedule verification"],
    };
  }

  /** Journal, newest last. */
  history(): readonly EvolveWeeklyReviewRunLog[] {
    return [...this.journal];
  }

  /** Total runs. */
  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition instance. */
export const evolveWeeklyReviewPlaybook: Playbook = EvolveWeeklyReviewRunner.definition();
