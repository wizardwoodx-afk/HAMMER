/**
 * Playbook: Spoon Check
 *
 * Playbook "spoon-check" — afternoons get a budget check before evening plans.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the spoon-check playbook. */
export const spoonCheckConstants = {
  /** Priority when fired. */
  priority: 3,
  /** Spoon cost of full execution. */
  spoonCost: 0.25,
  /** Minimum minutes between proposals. */
  cooldownMinutes: 240,
  /** Max proposals per day. */
  maxPerDay: 1,
  /** Whether this playbook may auto-run when risk is low. */
  autoRunnable: false,
  /** Execution steps with guards. */
  steps: [
    { index: 0, action: "compute remaining spoons", guard: 'always', undo: 'none' },
    { index: 1, action: "adjust evening plan", guard: 'previous_done', undo: 'reversible' },
  ],
} as const;

/** A single executed step record (for the playbook journal). */
export interface SpoonCheckStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
  readonly note: string;
}

/** Execution journal for one run of the playbook. */
export interface SpoonCheckRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly SpoonCheckStepRecord[];
  readonly succeeded: boolean;
  readonly spoonsSpent: number;
}

/**
 * SpoonCheckRunner — executes the spoon-check playbook steps with guards and journaling.
 * The proactive engine proposes; runners execute after acceptance.
 */
export class SpoonCheckRunner {
  readonly id = 'spoon-check';
  private readonly journal: SpoonCheckRunLog[] = [];
  private runs = 0;

  /** Run the playbook. Each step is guarded by the previous one finishing. */
  run(now = Date.now()): SpoonCheckRunLog {
    this.runs++;
    const records: SpoonCheckStepRecord[] = [];
    let succeeded = true;
    let spent = 0;

    for (const step of spoonCheckConstants.steps) {
      if (step.guard === 'previous_done' && !succeeded) break;
      const startedAt = now + records.length * 100;
      const ok = this.executeStep(step.action);
      spent += 0.25 / spoonCheckConstants.steps.length;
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

    const log: SpoonCheckRunLog = {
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
      id: 'spoon-check',
      title: "Spoon Check",
      description: "afternoons get a budget check before evening plans",
      triggerIds: ['energy.low.warning'],
      priority: spoonCheckConstants.priority,
      spoonCost: spoonCheckConstants.spoonCost,
      autoRunnable: spoonCheckConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: spoonCheckConstants.maxPerDay,
      cooldownMinutes: spoonCheckConstants.cooldownMinutes,
      preview: ["compute remaining spoons", "adjust evening plan"],
    };
  }

  /** Journal, newest last. */
  history(): readonly SpoonCheckRunLog[] {
    return [...this.journal];
  }

  /** Total runs. */
  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition instance. */
export const spoonCheckPlaybook: Playbook = SpoonCheckRunner.definition();
