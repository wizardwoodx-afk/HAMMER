/**
 * Playbook: Clear the Review Queue
 *
 * Playbook "learn-review-queue" — spaced repetition queues get cleared daily.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the learn-review-queue playbook. */
export const learnReviewQueueConstants = {
  /** Priority when fired. */
  priority: 3,
  /** Spoon cost of full execution. */
  spoonCost: 0.5,
  /** Minimum minutes between proposals. */
  cooldownMinutes: 720,
  /** Max proposals per day. */
  maxPerDay: 2,
  /** Whether this playbook may auto-run when risk is low. */
  autoRunnable: false,
  /** Execution steps with guards. */
  steps: [
    { index: 0, action: "load due cards", guard: 'always', undo: 'none' },
    { index: 1, action: "run reviews", guard: 'previous_done', undo: 'none' },
    { index: 2, action: "reschedule", guard: 'previous_done', undo: 'reversible' },
  ],
} as const;

/** A single executed step record (for the playbook journal). */
export interface LearnReviewQueueStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
  readonly note: string;
}

/** Execution journal for one run of the playbook. */
export interface LearnReviewQueueRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly LearnReviewQueueStepRecord[];
  readonly succeeded: boolean;
  readonly spoonsSpent: number;
}

/**
 * LearnReviewQueueRunner — executes the learn-review-queue playbook steps with guards and journaling.
 * The proactive engine proposes; runners execute after acceptance.
 */
export class LearnReviewQueueRunner {
  readonly id = 'learn-review-queue';
  private readonly journal: LearnReviewQueueRunLog[] = [];
  private runs = 0;

  /** Run the playbook. Each step is guarded by the previous one finishing. */
  run(now = Date.now()): LearnReviewQueueRunLog {
    this.runs++;
    const records: LearnReviewQueueStepRecord[] = [];
    let succeeded = true;
    let spent = 0;

    for (const step of learnReviewQueueConstants.steps) {
      if (step.guard === 'previous_done' && !succeeded) break;
      const startedAt = now + records.length * 100;
      const ok = this.executeStep(step.action);
      spent += 0.5 / learnReviewQueueConstants.steps.length;
      records.push({
        index: step.index,
        action: step.action,
        startedAt,
        finishedAt: startedAt + 599,
        ok,
        note: ok ? 'done' : 'guard failed',
      });
      succeeded = succeeded && ok;
    }

    const log: LearnReviewQueueRunLog = {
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
      id: 'learn-review-queue',
      title: "Clear the Review Queue",
      description: "spaced repetition queues get cleared daily",
      triggerIds: ['morning.brief.window'],
      priority: learnReviewQueueConstants.priority,
      spoonCost: learnReviewQueueConstants.spoonCost,
      autoRunnable: learnReviewQueueConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: learnReviewQueueConstants.maxPerDay,
      cooldownMinutes: learnReviewQueueConstants.cooldownMinutes,
      preview: ["load due cards", "run reviews", "reschedule"],
    };
  }

  /** Journal, newest last. */
  history(): readonly LearnReviewQueueRunLog[] {
    return [...this.journal];
  }

  /** Total runs. */
  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition instance. */
export const learnReviewQueuePlaybook: Playbook = LearnReviewQueueRunner.definition();
