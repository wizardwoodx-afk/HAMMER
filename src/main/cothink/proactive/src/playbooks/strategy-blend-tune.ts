/**
 * Playbook: Strategy Blend Tune
 *
 * Playbook "strategy-blend-tune" — energy strategies get their weights tuned.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the strategy-blend-tune playbook. */
export const strategyBlendTuneConstants = {
  /** Priority when fired. */
  priority: 5,
  /** Spoon cost of full execution. */
  spoonCost: 0.5,
  /** Minimum minutes between proposals. */
  cooldownMinutes: 10080,
  /** Max proposals per day. */
  maxPerDay: 2,
  /** Whether this playbook may auto-run when risk is low. */
  autoRunnable: true,
  /** Execution steps with guards. */
  steps: [
    { index: 0, action: "read strategy outcomes", guard: 'always', undo: 'none' },
    { index: 1, action: "adjust blend weights", guard: 'previous_done', undo: 'none' },
    { index: 2, action: "log changes", guard: 'previous_done', undo: 'reversible' },
  ],
} as const;

/** A single executed step record (for the playbook journal). */
export interface StrategyBlendTuneStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
  readonly note: string;
}

/** Execution journal for one run of the playbook. */
export interface StrategyBlendTuneRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly StrategyBlendTuneStepRecord[];
  readonly succeeded: boolean;
  readonly spoonsSpent: number;
}

/**
 * StrategyBlendTuneRunner — executes the strategy-blend-tune playbook steps with guards and journaling.
 * The proactive engine proposes; runners execute after acceptance.
 */
export class StrategyBlendTuneRunner {
  readonly id = 'strategy-blend-tune';
  private readonly journal: StrategyBlendTuneRunLog[] = [];
  private runs = 0;

  /** Run the playbook. Each step is guarded by the previous one finishing. */
  run(now = Date.now()): StrategyBlendTuneRunLog {
    this.runs++;
    const records: StrategyBlendTuneStepRecord[] = [];
    let succeeded = true;
    let spent = 0;

    for (const step of strategyBlendTuneConstants.steps) {
      if (step.guard === 'previous_done' && !succeeded) break;
      const startedAt = now + records.length * 100;
      const ok = this.executeStep(step.action);
      spent += 0.5 / strategyBlendTuneConstants.steps.length;
      records.push({
        index: step.index,
        action: step.action,
        startedAt,
        finishedAt: startedAt + 384,
        ok,
        note: ok ? 'done' : 'guard failed',
      });
      succeeded = succeeded && ok;
    }

    const log: StrategyBlendTuneRunLog = {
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
      id: 'strategy-blend-tune',
      title: "Strategy Blend Tune",
      description: "energy strategies get their weights tuned",
      triggerIds: ['midweek.cadence'],
      priority: strategyBlendTuneConstants.priority,
      spoonCost: strategyBlendTuneConstants.spoonCost,
      autoRunnable: strategyBlendTuneConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: strategyBlendTuneConstants.maxPerDay,
      cooldownMinutes: strategyBlendTuneConstants.cooldownMinutes,
      preview: ["read strategy outcomes", "adjust blend weights", "log changes"],
    };
  }

  /** Journal, newest last. */
  history(): readonly StrategyBlendTuneRunLog[] {
    return [...this.journal];
  }

  /** Total runs. */
  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition instance. */
export const strategyBlendTunePlaybook: Playbook = StrategyBlendTuneRunner.definition();
