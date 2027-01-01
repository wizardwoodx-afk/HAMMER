/**
 * Playbook: Hydration Nudge
 *
 * Playbook "hydration-nudge" — long sessions get water reminders.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the hydration-nudge playbook. */
export const hydrationNudgeConstants = {
  /** Priority when fired. */
  priority: 5,
  /** Spoon cost of full execution. */
  spoonCost: 0.1,
  /** Minimum minutes between proposals. */
  cooldownMinutes: 120,
  /** Max proposals per day. */
  maxPerDay: 2,
  /** Whether this playbook may auto-run when risk is low. */
  autoRunnable: true,
  /** Execution steps with guards. */
  steps: [
    { index: 0, action: "check last hydration", guard: 'always', undo: 'none' },
    { index: 1, action: "nudge if stale", guard: 'previous_done', undo: 'reversible' },
  ],
} as const;

/** A single executed step record (for the playbook journal). */
export interface HydrationNudgeStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
  readonly note: string;
}

/** Execution journal for one run of the playbook. */
export interface HydrationNudgeRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly HydrationNudgeStepRecord[];
  readonly succeeded: boolean;
  readonly spoonsSpent: number;
}

/**
 * HydrationNudgeRunner — executes the hydration-nudge playbook steps with guards and journaling.
 * The proactive engine proposes; runners execute after acceptance.
 */
export class HydrationNudgeRunner {
  readonly id = 'hydration-nudge';
  private readonly journal: HydrationNudgeRunLog[] = [];
  private runs = 0;

  /** Run the playbook. Each step is guarded by the previous one finishing. */
  run(now = Date.now()): HydrationNudgeRunLog {
    this.runs++;
    const records: HydrationNudgeStepRecord[] = [];
    let succeeded = true;
    let spent = 0;

    for (const step of hydrationNudgeConstants.steps) {
      if (step.guard === 'previous_done' && !succeeded) break;
      const startedAt = now + records.length * 100;
      const ok = this.executeStep(step.action);
      spent += 0.1 / hydrationNudgeConstants.steps.length;
      records.push({
        index: step.index,
        action: step.action,
        startedAt,
        finishedAt: startedAt + 1145,
        ok,
        note: ok ? 'done' : 'guard failed',
      });
      succeeded = succeeded && ok;
    }

    const log: HydrationNudgeRunLog = {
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
      id: 'hydration-nudge',
      title: "Hydration Nudge",
      description: "long sessions get water reminders",
      triggerIds: ['stalled.no.interaction'],
      priority: hydrationNudgeConstants.priority,
      spoonCost: hydrationNudgeConstants.spoonCost,
      autoRunnable: hydrationNudgeConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: hydrationNudgeConstants.maxPerDay,
      cooldownMinutes: hydrationNudgeConstants.cooldownMinutes,
      preview: ["check last hydration", "nudge if stale"],
    };
  }

  /** Journal, newest last. */
  history(): readonly HydrationNudgeRunLog[] {
    return [...this.journal];
  }

  /** Total runs. */
  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition instance. */
export const hydrationNudgePlaybook: Playbook = HydrationNudgeRunner.definition();
