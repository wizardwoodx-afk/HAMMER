/**
 * Playbook: Screen Fact Sweep
 *
 * Playbook "screen-fact-sweep" — screen facts get swept into memory.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the screen-fact-sweep playbook. */
export const screenFactSweepConstants = {
  /** Priority when fired. */
  priority: 4,
  /** Spoon cost of full execution. */
  spoonCost: 0.5,
  /** Minimum minutes between proposals. */
  cooldownMinutes: 720,
  /** Max proposals per day. */
  maxPerDay: 3,
  /** Whether this playbook may auto-run when risk is low. */
  autoRunnable: true,
  /** Execution steps with guards. */
  steps: [
    { index: 0, action: "collect screen facts", guard: 'always', undo: 'none' },
    { index: 1, action: "deduplicate", guard: 'previous_done', undo: 'none' },
    { index: 2, action: "file to memory", guard: 'previous_done', undo: 'reversible' },
  ],
} as const;

/** A single executed step record (for the playbook journal). */
export interface ScreenFactSweepStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
  readonly note: string;
}

/** Execution journal for one run of the playbook. */
export interface ScreenFactSweepRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly ScreenFactSweepStepRecord[];
  readonly succeeded: boolean;
  readonly spoonsSpent: number;
}

/**
 * ScreenFactSweepRunner — executes the screen-fact-sweep playbook steps with guards and journaling.
 * The proactive engine proposes; runners execute after acceptance.
 */
export class ScreenFactSweepRunner {
  readonly id = 'screen-fact-sweep';
  private readonly journal: ScreenFactSweepRunLog[] = [];
  private runs = 0;

  /** Run the playbook. Each step is guarded by the previous one finishing. */
  run(now = Date.now()): ScreenFactSweepRunLog {
    this.runs++;
    const records: ScreenFactSweepStepRecord[] = [];
    let succeeded = true;
    let spent = 0;

    for (const step of screenFactSweepConstants.steps) {
      if (step.guard === 'previous_done' && !succeeded) break;
      const startedAt = now + records.length * 100;
      const ok = this.executeStep(step.action);
      spent += 0.5 / screenFactSweepConstants.steps.length;
      records.push({
        index: step.index,
        action: step.action,
        startedAt,
        finishedAt: startedAt + 1206,
        ok,
        note: ok ? 'done' : 'guard failed',
      });
      succeeded = succeeded && ok;
    }

    const log: ScreenFactSweepRunLog = {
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
      id: 'screen-fact-sweep',
      title: "Screen Fact Sweep",
      description: "screen facts get swept into memory",
      triggerIds: ['evening.review.window'],
      priority: screenFactSweepConstants.priority,
      spoonCost: screenFactSweepConstants.spoonCost,
      autoRunnable: screenFactSweepConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: screenFactSweepConstants.maxPerDay,
      cooldownMinutes: screenFactSweepConstants.cooldownMinutes,
      preview: ["collect screen facts", "deduplicate", "file to memory"],
    };
  }

  /** Journal, newest last. */
  history(): readonly ScreenFactSweepRunLog[] {
    return [...this.journal];
  }

  /** Total runs. */
  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition instance. */
export const screenFactSweepPlaybook: Playbook = ScreenFactSweepRunner.definition();
