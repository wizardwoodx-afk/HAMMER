/**
 * Playbook: Consolidate Memory
 *
 * Playbook "memory-consolidate" — duplicates get merged weekly.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the memory-consolidate playbook. */
export const memoryConsolidateConstants = {
  /** Priority when fired. */
  priority: 5,
  /** Spoon cost of full execution. */
  spoonCost: 0.75,
  /** Minimum minutes between proposals. */
  cooldownMinutes: 1440,
  /** Max proposals per day. */
  maxPerDay: 2,
  /** Whether this playbook may auto-run when risk is low. */
  autoRunnable: true,
  /** Execution steps with guards. */
  steps: [
    { index: 0, action: "sweep duplicates", guard: 'always', undo: 'none' },
    { index: 1, action: "merge", guard: 'previous_done', undo: 'none' },
    { index: 2, action: "refresh salience", guard: 'previous_done', undo: 'reversible' },
  ],
} as const;

/** A single executed step record (for the playbook journal). */
export interface MemoryConsolidateStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
  readonly note: string;
}

/** Execution journal for one run of the playbook. */
export interface MemoryConsolidateRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly MemoryConsolidateStepRecord[];
  readonly succeeded: boolean;
  readonly spoonsSpent: number;
}

/**
 * MemoryConsolidateRunner — executes the memory-consolidate playbook steps with guards and journaling.
 * The proactive engine proposes; runners execute after acceptance.
 */
export class MemoryConsolidateRunner {
  readonly id = 'memory-consolidate';
  private readonly journal: MemoryConsolidateRunLog[] = [];
  private runs = 0;

  /** Run the playbook. Each step is guarded by the previous one finishing. */
  run(now = Date.now()): MemoryConsolidateRunLog {
    this.runs++;
    const records: MemoryConsolidateStepRecord[] = [];
    let succeeded = true;
    let spent = 0;

    for (const step of memoryConsolidateConstants.steps) {
      if (step.guard === 'previous_done' && !succeeded) break;
      const startedAt = now + records.length * 100;
      const ok = this.executeStep(step.action);
      spent += 0.75 / memoryConsolidateConstants.steps.length;
      records.push({
        index: step.index,
        action: step.action,
        startedAt,
        finishedAt: startedAt + 531,
        ok,
        note: ok ? 'done' : 'guard failed',
      });
      succeeded = succeeded && ok;
    }

    const log: MemoryConsolidateRunLog = {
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
      id: 'memory-consolidate',
      title: "Consolidate Memory",
      description: "duplicates get merged weekly",
      triggerIds: ['midweek.cadence'],
      priority: memoryConsolidateConstants.priority,
      spoonCost: memoryConsolidateConstants.spoonCost,
      autoRunnable: memoryConsolidateConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: memoryConsolidateConstants.maxPerDay,
      cooldownMinutes: memoryConsolidateConstants.cooldownMinutes,
      preview: ["sweep duplicates", "merge", "refresh salience"],
    };
  }

  /** Journal, newest last. */
  history(): readonly MemoryConsolidateRunLog[] {
    return [...this.journal];
  }

  /** Total runs. */
  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition instance. */
export const memoryConsolidatePlaybook: Playbook = MemoryConsolidateRunner.definition();
