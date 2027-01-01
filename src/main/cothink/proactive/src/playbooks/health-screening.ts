/**
 * Playbook: Health Screening
 *
 * Playbook "health-screening" — screenings get their cadence.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the health-screening playbook. */
export const healthScreeningConstants = {
  /** Priority when fired. */
  priority: 3,
  /** Spoon cost of full execution. */
  spoonCost: 0.5,
  /** Minimum minutes between proposals. */
  cooldownMinutes: 43200,
  /** Max proposals per day. */
  maxPerDay: 3,
  /** Whether this playbook may auto-run when risk is low. */
  autoRunnable: false,
  /** Execution steps with guards. */
  steps: [
    { index: 0, action: "check the calendar", guard: 'always', undo: 'none' },
    { index: 1, action: "prompt the booking", guard: 'previous_done', undo: 'reversible' },
  ],
} as const;

/** A single executed step record (for the playbook journal). */
export interface HealthScreeningStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
  readonly note: string;
}

/** Execution journal for one run of the playbook. */
export interface HealthScreeningRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly HealthScreeningStepRecord[];
  readonly succeeded: boolean;
  readonly spoonsSpent: number;
}

/**
 * HealthScreeningRunner — executes the health-screening playbook steps with guards and journaling.
 * The proactive engine proposes; runners execute after acceptance.
 */
export class HealthScreeningRunner {
  readonly id = 'health-screening';
  private readonly journal: HealthScreeningRunLog[] = [];
  private runs = 0;

  /** Run the playbook. Each step is guarded by the previous one finishing. */
  run(now = Date.now()): HealthScreeningRunLog {
    this.runs++;
    const records: HealthScreeningStepRecord[] = [];
    let succeeded = true;
    let spent = 0;

    for (const step of healthScreeningConstants.steps) {
      if (step.guard === 'previous_done' && !succeeded) break;
      const startedAt = now + records.length * 100;
      const ok = this.executeStep(step.action);
      spent += 0.5 / healthScreeningConstants.steps.length;
      records.push({
        index: step.index,
        action: step.action,
        startedAt,
        finishedAt: startedAt + 633,
        ok,
        note: ok ? 'done' : 'guard failed',
      });
      succeeded = succeeded && ok;
    }

    const log: HealthScreeningRunLog = {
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
      id: 'health-screening',
      title: "Health Screening",
      description: "screenings get their cadence",
      triggerIds: ['midweek.cadence'],
      priority: healthScreeningConstants.priority,
      spoonCost: healthScreeningConstants.spoonCost,
      autoRunnable: healthScreeningConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: healthScreeningConstants.maxPerDay,
      cooldownMinutes: healthScreeningConstants.cooldownMinutes,
      preview: ["check the calendar", "prompt the booking"],
    };
  }

  /** Journal, newest last. */
  history(): readonly HealthScreeningRunLog[] {
    return [...this.journal];
  }

  /** Total runs. */
  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition instance. */
export const healthScreeningPlaybook: Playbook = HealthScreeningRunner.definition();
