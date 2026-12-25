/**
 * Playbook: Deadline 72-Hour Watch
 *
 * Playbook "deadline-72h" — deadlines inside 72 hours get triage.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the deadline-72h playbook. */
export const deadline72hConstants = {
  /** Priority when fired. */
  priority: 2,
  /** Spoon cost of full execution. */
  spoonCost: 1,
  /** Minimum minutes between proposals. */
  cooldownMinutes: 720,
  /** Max proposals per day. */
  maxPerDay: 3,
  /** Whether this playbook may auto-run when risk is low. */
  autoRunnable: false,
  /** Execution steps with guards. */
  steps: [
    { index: 0, action: "list deadlines", guard: 'always', undo: 'none' },
    { index: 1, action: "triage scope", guard: 'previous_done', undo: 'none' },
    { index: 2, action: "propose cuts", guard: 'previous_done', undo: 'reversible' },
  ],
} as const;

/** A single executed step record (for the playbook journal). */
export interface Deadline72hStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
  readonly note: string;
}

/** Execution journal for one run of the playbook. */
export interface Deadline72hRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly Deadline72hStepRecord[];
  readonly succeeded: boolean;
  readonly spoonsSpent: number;
}

/**
 * Deadline72hRunner — executes the deadline-72h playbook steps with guards and journaling.
 * The proactive engine proposes; runners execute after acceptance.
 */
export class Deadline72hRunner {
  readonly id = 'deadline-72h';
  private readonly journal: Deadline72hRunLog[] = [];
  private runs = 0;

  /** Run the playbook. Each step is guarded by the previous one finishing. */
  run(now = Date.now()): Deadline72hRunLog {
    this.runs++;
    const records: Deadline72hStepRecord[] = [];
    let succeeded = true;
    let spent = 0;

    for (const step of deadline72hConstants.steps) {
      if (step.guard === 'previous_done' && !succeeded) break;
      const startedAt = now + records.length * 100;
      const ok = this.executeStep(step.action);
      spent += 1 / deadline72hConstants.steps.length;
      records.push({
        index: step.index,
        action: step.action,
        startedAt,
        finishedAt: startedAt + 998,
        ok,
        note: ok ? 'done' : 'guard failed',
      });
      succeeded = succeeded && ok;
    }

    const log: Deadline72hRunLog = {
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
      id: 'deadline-72h',
      title: "Deadline 72-Hour Watch",
      description: "deadlines inside 72 hours get triage",
      triggerIds: ['task.load.backlog'],
      priority: deadline72hConstants.priority,
      spoonCost: deadline72hConstants.spoonCost,
      autoRunnable: deadline72hConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: deadline72hConstants.maxPerDay,
      cooldownMinutes: deadline72hConstants.cooldownMinutes,
      preview: ["list deadlines", "triage scope", "propose cuts"],
    };
  }

  /** Journal, newest last. */
  history(): readonly Deadline72hRunLog[] {
    return [...this.journal];
  }

  /** Total runs. */
  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition instance. */
export const deadline72hPlaybook: Playbook = Deadline72hRunner.definition();
