/**
 * Playbook: Household Reset
 *
 * Playbook "household-reset" — weekends get a fifteen-minute reset.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the household-reset playbook. */
export const householdResetConstants = {
  /** Priority when fired. */
  priority: 4,
  /** Spoon cost of full execution. */
  spoonCost: 0.75,
  /** Minimum minutes between proposals. */
  cooldownMinutes: 10080,
  /** Max proposals per day. */
  maxPerDay: 3,
  /** Whether this playbook may auto-run when risk is low. */
  autoRunnable: true,
  /** Execution steps with guards. */
  steps: [
    { index: 0, action: "zone sweep", guard: 'always', undo: 'none' },
    { index: 1, action: "timer on", guard: 'previous_done', undo: 'none' },
    { index: 2, action: "log what moved", guard: 'previous_done', undo: 'reversible' },
  ],
} as const;

/** A single executed step record (for the playbook journal). */
export interface HouseholdResetStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
  readonly note: string;
}

/** Execution journal for one run of the playbook. */
export interface HouseholdResetRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly HouseholdResetStepRecord[];
  readonly succeeded: boolean;
  readonly spoonsSpent: number;
}

/**
 * HouseholdResetRunner — executes the household-reset playbook steps with guards and journaling.
 * The proactive engine proposes; runners execute after acceptance.
 */
export class HouseholdResetRunner {
  readonly id = 'household-reset';
  private readonly journal: HouseholdResetRunLog[] = [];
  private runs = 0;

  /** Run the playbook. Each step is guarded by the previous one finishing. */
  run(now = Date.now()): HouseholdResetRunLog {
    this.runs++;
    const records: HouseholdResetStepRecord[] = [];
    let succeeded = true;
    let spent = 0;

    for (const step of householdResetConstants.steps) {
      if (step.guard === 'previous_done' && !succeeded) break;
      const startedAt = now + records.length * 100;
      const ok = this.executeStep(step.action);
      spent += 0.75 / householdResetConstants.steps.length;
      records.push({
        index: step.index,
        action: step.action,
        startedAt,
        finishedAt: startedAt + 936,
        ok,
        note: ok ? 'done' : 'guard failed',
      });
      succeeded = succeeded && ok;
    }

    const log: HouseholdResetRunLog = {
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
      id: 'household-reset',
      title: "Household Reset",
      description: "weekends get a fifteen-minute reset",
      triggerIds: ['midweek.cadence'],
      priority: householdResetConstants.priority,
      spoonCost: householdResetConstants.spoonCost,
      autoRunnable: householdResetConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: householdResetConstants.maxPerDay,
      cooldownMinutes: householdResetConstants.cooldownMinutes,
      preview: ["zone sweep", "timer on", "log what moved"],
    };
  }

  /** Journal, newest last. */
  history(): readonly HouseholdResetRunLog[] {
    return [...this.journal];
  }

  /** Total runs. */
  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition instance. */
export const householdResetPlaybook: Playbook = HouseholdResetRunner.definition();
