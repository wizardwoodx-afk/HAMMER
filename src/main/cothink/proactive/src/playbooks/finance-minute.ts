/**
 * Playbook: Weekly Money Minute
 *
 * Playbook "finance-minute" — spending gets a weekly once-over.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the finance-minute playbook. */
export const financeMinuteConstants = {
  /** Priority when fired. */
  priority: 3,
  /** Spoon cost of full execution. */
  spoonCost: 0.5,
  /** Minimum minutes between proposals. */
  cooldownMinutes: 10080,
  /** Max proposals per day. */
  maxPerDay: 1,
  /** Whether this playbook may auto-run when risk is low. */
  autoRunnable: false,
  /** Execution steps with guards. */
  steps: [
    { index: 0, action: "aggregate the week", guard: 'always', undo: 'none' },
    { index: 1, action: "compare to plan", guard: 'previous_done', undo: 'none' },
    { index: 2, action: "flag drift", guard: 'previous_done', undo: 'reversible' },
  ],
} as const;

/** A single executed step record (for the playbook journal). */
export interface FinanceMinuteStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
  readonly note: string;
}

/** Execution journal for one run of the playbook. */
export interface FinanceMinuteRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly FinanceMinuteStepRecord[];
  readonly succeeded: boolean;
  readonly spoonsSpent: number;
}

/**
 * FinanceMinuteRunner — executes the finance-minute playbook steps with guards and journaling.
 * The proactive engine proposes; runners execute after acceptance.
 */
export class FinanceMinuteRunner {
  readonly id = 'finance-minute';
  private readonly journal: FinanceMinuteRunLog[] = [];
  private runs = 0;

  /** Run the playbook. Each step is guarded by the previous one finishing. */
  run(now = Date.now()): FinanceMinuteRunLog {
    this.runs++;
    const records: FinanceMinuteStepRecord[] = [];
    let succeeded = true;
    let spent = 0;

    for (const step of financeMinuteConstants.steps) {
      if (step.guard === 'previous_done' && !succeeded) break;
      const startedAt = now + records.length * 100;
      const ok = this.executeStep(step.action);
      spent += 0.5 / financeMinuteConstants.steps.length;
      records.push({
        index: step.index,
        action: step.action,
        startedAt,
        finishedAt: startedAt + 260,
        ok,
        note: ok ? 'done' : 'guard failed',
      });
      succeeded = succeeded && ok;
    }

    const log: FinanceMinuteRunLog = {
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
      id: 'finance-minute',
      title: "Weekly Money Minute",
      description: "spending gets a weekly once-over",
      triggerIds: ['midweek.cadence'],
      priority: financeMinuteConstants.priority,
      spoonCost: financeMinuteConstants.spoonCost,
      autoRunnable: financeMinuteConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: financeMinuteConstants.maxPerDay,
      cooldownMinutes: financeMinuteConstants.cooldownMinutes,
      preview: ["aggregate the week", "compare to plan", "flag drift"],
    };
  }

  /** Journal, newest last. */
  history(): readonly FinanceMinuteRunLog[] {
    return [...this.journal];
  }

  /** Total runs. */
  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition instance. */
export const financeMinutePlaybook: Playbook = FinanceMinuteRunner.definition();
