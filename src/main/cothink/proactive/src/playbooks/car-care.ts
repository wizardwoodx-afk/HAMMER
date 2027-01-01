/**
 * Playbook: Car Care
 *
 * Playbook "car-care" — the car gets its interval check.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the car-care playbook. */
export const carCareConstants = {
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
    { index: 0, action: "check the logbook", guard: 'always', undo: 'none' },
    { index: 1, action: "schedule the service", guard: 'previous_done', undo: 'reversible' },
  ],
} as const;

/** A single executed step record (for the playbook journal). */
export interface CarCareStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
  readonly note: string;
}

/** Execution journal for one run of the playbook. */
export interface CarCareRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly CarCareStepRecord[];
  readonly succeeded: boolean;
  readonly spoonsSpent: number;
}

/**
 * CarCareRunner — executes the car-care playbook steps with guards and journaling.
 * The proactive engine proposes; runners execute after acceptance.
 */
export class CarCareRunner {
  readonly id = 'car-care';
  private readonly journal: CarCareRunLog[] = [];
  private runs = 0;

  /** Run the playbook. Each step is guarded by the previous one finishing. */
  run(now = Date.now()): CarCareRunLog {
    this.runs++;
    const records: CarCareStepRecord[] = [];
    let succeeded = true;
    let spent = 0;

    for (const step of carCareConstants.steps) {
      if (step.guard === 'previous_done' && !succeeded) break;
      const startedAt = now + records.length * 100;
      const ok = this.executeStep(step.action);
      spent += 0.5 / carCareConstants.steps.length;
      records.push({
        index: step.index,
        action: step.action,
        startedAt,
        finishedAt: startedAt + 666,
        ok,
        note: ok ? 'done' : 'guard failed',
      });
      succeeded = succeeded && ok;
    }

    const log: CarCareRunLog = {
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
      id: 'car-care',
      title: "Car Care",
      description: "the car gets its interval check",
      triggerIds: ['midweek.cadence'],
      priority: carCareConstants.priority,
      spoonCost: carCareConstants.spoonCost,
      autoRunnable: carCareConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: carCareConstants.maxPerDay,
      cooldownMinutes: carCareConstants.cooldownMinutes,
      preview: ["check the logbook", "schedule the service"],
    };
  }

  /** Journal, newest last. */
  history(): readonly CarCareRunLog[] {
    return [...this.journal];
  }

  /** Total runs. */
  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition instance. */
export const carCarePlaybook: Playbook = CarCareRunner.definition();
