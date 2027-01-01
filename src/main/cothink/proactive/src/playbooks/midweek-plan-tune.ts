/**
 * Playbook: Midweek Tune
 *
 * Playbook "midweek-plan-tune" — wednesdays get a small replan.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the midweek-plan-tune playbook. */
export const midweekPlanTuneConstants = {
  /** Priority when fired. */
  priority: 3,
  /** Spoon cost of full execution. */
  spoonCost: 0.75,
  /** Minimum minutes between proposals. */
  cooldownMinutes: 720,
  /** Max proposals per day. */
  maxPerDay: 3,
  /** Whether this playbook may auto-run when risk is low. */
  autoRunnable: false,
  /** Execution steps with guards. */
  steps: [
    { index: 0, action: "review monday-tuesday", guard: 'always', undo: 'none' },
    { index: 1, action: "rebalance the rest", guard: 'previous_done', undo: 'none' },
    { index: 2, action: "deliver the delta", guard: 'previous_done', undo: 'reversible' },
  ],
} as const;

/** A single executed step record (for the playbook journal). */
export interface MidweekPlanTuneStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
  readonly note: string;
}

/** Execution journal for one run of the playbook. */
export interface MidweekPlanTuneRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly MidweekPlanTuneStepRecord[];
  readonly succeeded: boolean;
  readonly spoonsSpent: number;
}

/**
 * MidweekPlanTuneRunner — executes the midweek-plan-tune playbook steps with guards and journaling.
 * The proactive engine proposes; runners execute after acceptance.
 */
export class MidweekPlanTuneRunner {
  readonly id = 'midweek-plan-tune';
  private readonly journal: MidweekPlanTuneRunLog[] = [];
  private runs = 0;

  /** Run the playbook. Each step is guarded by the previous one finishing. */
  run(now = Date.now()): MidweekPlanTuneRunLog {
    this.runs++;
    const records: MidweekPlanTuneStepRecord[] = [];
    let succeeded = true;
    let spent = 0;

    for (const step of midweekPlanTuneConstants.steps) {
      if (step.guard === 'previous_done' && !succeeded) break;
      const startedAt = now + records.length * 100;
      const ok = this.executeStep(step.action);
      spent += 0.75 / midweekPlanTuneConstants.steps.length;
      records.push({
        index: step.index,
        action: step.action,
        startedAt,
        finishedAt: startedAt + 649,
        ok,
        note: ok ? 'done' : 'guard failed',
      });
      succeeded = succeeded && ok;
    }

    const log: MidweekPlanTuneRunLog = {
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
      id: 'midweek-plan-tune',
      title: "Midweek Tune",
      description: "wednesdays get a small replan",
      triggerIds: ['midweek.cadence'],
      priority: midweekPlanTuneConstants.priority,
      spoonCost: midweekPlanTuneConstants.spoonCost,
      autoRunnable: midweekPlanTuneConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: midweekPlanTuneConstants.maxPerDay,
      cooldownMinutes: midweekPlanTuneConstants.cooldownMinutes,
      preview: ["review monday-tuesday", "rebalance the rest", "deliver the delta"],
    };
  }

  /** Journal, newest last. */
  history(): readonly MidweekPlanTuneRunLog[] {
    return [...this.journal];
  }

  /** Total runs. */
  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition instance. */
export const midweekPlanTunePlaybook: Playbook = MidweekPlanTuneRunner.definition();
