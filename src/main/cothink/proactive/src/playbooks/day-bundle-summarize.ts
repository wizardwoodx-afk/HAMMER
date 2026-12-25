/**
 * Playbook: Summarize the Day Bundle
 *
 * Playbook "day-bundle-summarize" — the day bundle gets its summary.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the day-bundle-summarize playbook. */
export const dayBundleSummarizeConstants = {
  /** Priority when fired. */
  priority: 3,
  /** Spoon cost of full execution. */
  spoonCost: 0.75,
  /** Minimum minutes between proposals. */
  cooldownMinutes: 720,
  /** Max proposals per day. */
  maxPerDay: 2,
  /** Whether this playbook may auto-run when risk is low. */
  autoRunnable: false,
  /** Execution steps with guards. */
  steps: [
    { index: 0, action: "read all summaries", guard: 'always', undo: 'none' },
    { index: 1, action: "write the day summary", guard: 'previous_done', undo: 'none' },
    { index: 2, action: "flag tomorrow actions", guard: 'previous_done', undo: 'reversible' },
  ],
} as const;

/** A single executed step record (for the playbook journal). */
export interface DayBundleSummarizeStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
  readonly note: string;
}

/** Execution journal for one run of the playbook. */
export interface DayBundleSummarizeRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly DayBundleSummarizeStepRecord[];
  readonly succeeded: boolean;
  readonly spoonsSpent: number;
}

/**
 * DayBundleSummarizeRunner — executes the day-bundle-summarize playbook steps with guards and journaling.
 * The proactive engine proposes; runners execute after acceptance.
 */
export class DayBundleSummarizeRunner {
  readonly id = 'day-bundle-summarize';
  private readonly journal: DayBundleSummarizeRunLog[] = [];
  private runs = 0;

  /** Run the playbook. Each step is guarded by the previous one finishing. */
  run(now = Date.now()): DayBundleSummarizeRunLog {
    this.runs++;
    const records: DayBundleSummarizeStepRecord[] = [];
    let succeeded = true;
    let spent = 0;

    for (const step of dayBundleSummarizeConstants.steps) {
      if (step.guard === 'previous_done' && !succeeded) break;
      const startedAt = now + records.length * 100;
      const ok = this.executeStep(step.action);
      spent += 0.75 / dayBundleSummarizeConstants.steps.length;
      records.push({
        index: step.index,
        action: step.action,
        startedAt,
        finishedAt: startedAt + 850,
        ok,
        note: ok ? 'done' : 'guard failed',
      });
      succeeded = succeeded && ok;
    }

    const log: DayBundleSummarizeRunLog = {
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
      id: 'day-bundle-summarize',
      title: "Summarize the Day Bundle",
      description: "the day bundle gets its summary",
      triggerIds: ['evening.review.window'],
      priority: dayBundleSummarizeConstants.priority,
      spoonCost: dayBundleSummarizeConstants.spoonCost,
      autoRunnable: dayBundleSummarizeConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: dayBundleSummarizeConstants.maxPerDay,
      cooldownMinutes: dayBundleSummarizeConstants.cooldownMinutes,
      preview: ["read all summaries", "write the day summary", "flag tomorrow actions"],
    };
  }

  /** Journal, newest last. */
  history(): readonly DayBundleSummarizeRunLog[] {
    return [...this.journal];
  }

  /** Total runs. */
  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition instance. */
export const dayBundleSummarizePlaybook: Playbook = DayBundleSummarizeRunner.definition();
