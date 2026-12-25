/**
 * Playbook: Rescue Overdue Tasks
 *
 * Playbook "overdue-rescue" — overdue piles get triaged before they avalanche.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the overdue-rescue playbook. */
export const overdueRescueConstants = {
  /** Priority when fired. */
  priority: 2,
  /** Spoon cost of full execution. */
  spoonCost: 1,
  /** Minimum minutes between proposals. */
  cooldownMinutes: 240,
  /** Max proposals per day. */
  maxPerDay: 3,
  /** Whether this playbook may auto-run when risk is low. */
  autoRunnable: false,
  /** Execution steps with guards. */
  steps: [
    { index: 0, action: "list overdue", guard: 'always', undo: 'none' },
    { index: 1, action: "rescope or drop", guard: 'previous_done', undo: 'none' },
    { index: 2, action: "reschedule the keepers", guard: 'previous_done', undo: 'reversible' },
  ],
} as const;

/** A single executed step record (for the playbook journal). */
export interface OverdueRescueStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
  readonly note: string;
}

/** Execution journal for one run of the playbook. */
export interface OverdueRescueRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly OverdueRescueStepRecord[];
  readonly succeeded: boolean;
  readonly spoonsSpent: number;
}

/**
 * OverdueRescueRunner — executes the overdue-rescue playbook steps with guards and journaling.
 * The proactive engine proposes; runners execute after acceptance.
 */
export class OverdueRescueRunner {
  readonly id = 'overdue-rescue';
  private readonly journal: OverdueRescueRunLog[] = [];
  private runs = 0;

  /** Run the playbook. Each step is guarded by the previous one finishing. */
  run(now = Date.now()): OverdueRescueRunLog {
    this.runs++;
    const records: OverdueRescueStepRecord[] = [];
    let succeeded = true;
    let spent = 0;

    for (const step of overdueRescueConstants.steps) {
      if (step.guard === 'previous_done' && !succeeded) break;
      const startedAt = now + records.length * 100;
      const ok = this.executeStep(step.action);
      spent += 1 / overdueRescueConstants.steps.length;
      records.push({
        index: step.index,
        action: step.action,
        startedAt,
        finishedAt: startedAt + 832,
        ok,
        note: ok ? 'done' : 'guard failed',
      });
      succeeded = succeeded && ok;
    }

    const log: OverdueRescueRunLog = {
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
      id: 'overdue-rescue',
      title: "Rescue Overdue Tasks",
      description: "overdue piles get triaged before they avalanche",
      triggerIds: ['overdue.tasks.pile'],
      priority: overdueRescueConstants.priority,
      spoonCost: overdueRescueConstants.spoonCost,
      autoRunnable: overdueRescueConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: overdueRescueConstants.maxPerDay,
      cooldownMinutes: overdueRescueConstants.cooldownMinutes,
      preview: ["list overdue", "rescope or drop", "reschedule the keepers"],
    };
  }

  /** Journal, newest last. */
  history(): readonly OverdueRescueRunLog[] {
    return [...this.journal];
  }

  /** Total runs. */
  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition instance. */
export const overdueRescuePlaybook: Playbook = OverdueRescueRunner.definition();
