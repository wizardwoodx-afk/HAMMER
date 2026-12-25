/**
 * Playbook: Friday Close
 *
 * Playbook "friday-close" — fridays get a proper close.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the friday-close playbook. */
export const fridayCloseConstants = {
  /** Priority when fired. */
  priority: 2,
  /** Spoon cost of full execution. */
  spoonCost: 0.75,
  /** Minimum minutes between proposals. */
  cooldownMinutes: 10080,
  /** Max proposals per day. */
  maxPerDay: 3,
  /** Whether this playbook may auto-run when risk is low. */
  autoRunnable: false,
  /** Execution steps with guards. */
  steps: [
    { index: 0, action: "weekly review", guard: 'always', undo: 'none' },
    { index: 1, action: "next week sketch", guard: 'previous_done', undo: 'none' },
    { index: 2, action: "shutdown ritual", guard: 'previous_done', undo: 'reversible' },
  ],
} as const;

/** A single executed step record (for the playbook journal). */
export interface FridayCloseStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
  readonly note: string;
}

/** Execution journal for one run of the playbook. */
export interface FridayCloseRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly FridayCloseStepRecord[];
  readonly succeeded: boolean;
  readonly spoonsSpent: number;
}

/**
 * FridayCloseRunner — executes the friday-close playbook steps with guards and journaling.
 * The proactive engine proposes; runners execute after acceptance.
 */
export class FridayCloseRunner {
  readonly id = 'friday-close';
  private readonly journal: FridayCloseRunLog[] = [];
  private runs = 0;

  /** Run the playbook. Each step is guarded by the previous one finishing. */
  run(now = Date.now()): FridayCloseRunLog {
    this.runs++;
    const records: FridayCloseStepRecord[] = [];
    let succeeded = true;
    let spent = 0;

    for (const step of fridayCloseConstants.steps) {
      if (step.guard === 'previous_done' && !succeeded) break;
      const startedAt = now + records.length * 100;
      const ok = this.executeStep(step.action);
      spent += 0.75 / fridayCloseConstants.steps.length;
      records.push({
        index: step.index,
        action: step.action,
        startedAt,
        finishedAt: startedAt + 1953,
        ok,
        note: ok ? 'done' : 'guard failed',
      });
      succeeded = succeeded && ok;
    }

    const log: FridayCloseRunLog = {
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
      id: 'friday-close',
      title: "Friday Close",
      description: "fridays get a proper close",
      triggerIds: ['evening.review.window'],
      priority: fridayCloseConstants.priority,
      spoonCost: fridayCloseConstants.spoonCost,
      autoRunnable: fridayCloseConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: fridayCloseConstants.maxPerDay,
      cooldownMinutes: fridayCloseConstants.cooldownMinutes,
      preview: ["weekly review", "next week sketch", "shutdown ritual"],
    };
  }

  /** Journal, newest last. */
  history(): readonly FridayCloseRunLog[] {
    return [...this.journal];
  }

  /** Total runs. */
  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition instance. */
export const fridayClosePlaybook: Playbook = FridayCloseRunner.definition();
