/**
 * Playbook: Goal Weekly Pulse
 *
 * Playbook "goal-weekly-pulse" — goals get a weekly progress pulse.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the goal-weekly-pulse playbook. */
export const goalWeeklyPulseConstants = {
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
    { index: 0, action: "read goal progress", guard: 'always', undo: 'none' },
    { index: 1, action: "compute focus ledger", guard: 'previous_done', undo: 'none' },
    { index: 2, action: "report", guard: 'previous_done', undo: 'reversible' },
  ],
} as const;

/** A single executed step record (for the playbook journal). */
export interface GoalWeeklyPulseStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
  readonly note: string;
}

/** Execution journal for one run of the playbook. */
export interface GoalWeeklyPulseRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly GoalWeeklyPulseStepRecord[];
  readonly succeeded: boolean;
  readonly spoonsSpent: number;
}

/**
 * GoalWeeklyPulseRunner — executes the goal-weekly-pulse playbook steps with guards and journaling.
 * The proactive engine proposes; runners execute after acceptance.
 */
export class GoalWeeklyPulseRunner {
  readonly id = 'goal-weekly-pulse';
  private readonly journal: GoalWeeklyPulseRunLog[] = [];
  private runs = 0;

  /** Run the playbook. Each step is guarded by the previous one finishing. */
  run(now = Date.now()): GoalWeeklyPulseRunLog {
    this.runs++;
    const records: GoalWeeklyPulseStepRecord[] = [];
    let succeeded = true;
    let spent = 0;

    for (const step of goalWeeklyPulseConstants.steps) {
      if (step.guard === 'previous_done' && !succeeded) break;
      const startedAt = now + records.length * 100;
      const ok = this.executeStep(step.action);
      spent += 0.5 / goalWeeklyPulseConstants.steps.length;
      records.push({
        index: step.index,
        action: step.action,
        startedAt,
        finishedAt: startedAt + 1076,
        ok,
        note: ok ? 'done' : 'guard failed',
      });
      succeeded = succeeded && ok;
    }

    const log: GoalWeeklyPulseRunLog = {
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
      id: 'goal-weekly-pulse',
      title: "Goal Weekly Pulse",
      description: "goals get a weekly progress pulse",
      triggerIds: ['midweek.cadence'],
      priority: goalWeeklyPulseConstants.priority,
      spoonCost: goalWeeklyPulseConstants.spoonCost,
      autoRunnable: goalWeeklyPulseConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: goalWeeklyPulseConstants.maxPerDay,
      cooldownMinutes: goalWeeklyPulseConstants.cooldownMinutes,
      preview: ["read goal progress", "compute focus ledger", "report"],
    };
  }

  /** Journal, newest last. */
  history(): readonly GoalWeeklyPulseRunLog[] {
    return [...this.journal];
  }

  /** Total runs. */
  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition instance. */
export const goalWeeklyPulsePlaybook: Playbook = GoalWeeklyPulseRunner.definition();
