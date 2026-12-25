/**
 * Playbook: Arm the Wind-Down
 *
 * Playbook "sleep-routine-arm" — evenings get the wind-down armed.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the sleep-routine-arm playbook. */
export const sleepRoutineArmConstants = {
  /** Priority when fired. */
  priority: 3,
  /** Spoon cost of full execution. */
  spoonCost: 0.25,
  /** Minimum minutes between proposals. */
  cooldownMinutes: 720,
  /** Max proposals per day. */
  maxPerDay: 2,
  /** Whether this playbook may auto-run when risk is low. */
  autoRunnable: false,
  /** Execution steps with guards. */
  steps: [
    { index: 0, action: "compute bedtime", guard: 'always', undo: 'none' },
    { index: 1, action: "arm the routine", guard: 'previous_done', undo: 'none' },
    { index: 2, action: "dim the nudges", guard: 'previous_done', undo: 'reversible' },
  ],
} as const;

/** A single executed step record (for the playbook journal). */
export interface SleepRoutineArmStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
  readonly note: string;
}

/** Execution journal for one run of the playbook. */
export interface SleepRoutineArmRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly SleepRoutineArmStepRecord[];
  readonly succeeded: boolean;
  readonly spoonsSpent: number;
}

/**
 * SleepRoutineArmRunner — executes the sleep-routine-arm playbook steps with guards and journaling.
 * The proactive engine proposes; runners execute after acceptance.
 */
export class SleepRoutineArmRunner {
  readonly id = 'sleep-routine-arm';
  private readonly journal: SleepRoutineArmRunLog[] = [];
  private runs = 0;

  /** Run the playbook. Each step is guarded by the previous one finishing. */
  run(now = Date.now()): SleepRoutineArmRunLog {
    this.runs++;
    const records: SleepRoutineArmStepRecord[] = [];
    let succeeded = true;
    let spent = 0;

    for (const step of sleepRoutineArmConstants.steps) {
      if (step.guard === 'previous_done' && !succeeded) break;
      const startedAt = now + records.length * 100;
      const ok = this.executeStep(step.action);
      spent += 0.25 / sleepRoutineArmConstants.steps.length;
      records.push({
        index: step.index,
        action: step.action,
        startedAt,
        finishedAt: startedAt + 674,
        ok,
        note: ok ? 'done' : 'guard failed',
      });
      succeeded = succeeded && ok;
    }

    const log: SleepRoutineArmRunLog = {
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
      id: 'sleep-routine-arm',
      title: "Arm the Wind-Down",
      description: "evenings get the wind-down armed",
      triggerIds: ['evening.review.window'],
      priority: sleepRoutineArmConstants.priority,
      spoonCost: sleepRoutineArmConstants.spoonCost,
      autoRunnable: sleepRoutineArmConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: sleepRoutineArmConstants.maxPerDay,
      cooldownMinutes: sleepRoutineArmConstants.cooldownMinutes,
      preview: ["compute bedtime", "arm the routine", "dim the nudges"],
    };
  }

  /** Journal, newest last. */
  history(): readonly SleepRoutineArmRunLog[] {
    return [...this.journal];
  }

  /** Total runs. */
  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition instance. */
export const sleepRoutineArmPlaybook: Playbook = SleepRoutineArmRunner.definition();
