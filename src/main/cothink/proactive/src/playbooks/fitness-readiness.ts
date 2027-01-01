/**
 * Playbook: Workout Readiness
 *
 * Playbook "fitness-readiness" — training days get a readiness check.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the fitness-readiness playbook. */
export const fitnessReadinessConstants = {
  /** Priority when fired. */
  priority: 3,
  /** Spoon cost of full execution. */
  spoonCost: 0.5,
  /** Minimum minutes between proposals. */
  cooldownMinutes: 720,
  /** Max proposals per day. */
  maxPerDay: 3,
  /** Whether this playbook may auto-run when risk is low. */
  autoRunnable: false,
  /** Execution steps with guards. */
  steps: [
    { index: 0, action: "read readiness", guard: 'always', undo: 'none' },
    { index: 1, action: "prescribe the session", guard: 'previous_done', undo: 'none' },
    { index: 2, action: "schedule it", guard: 'previous_done', undo: 'reversible' },
  ],
} as const;

/** A single executed step record (for the playbook journal). */
export interface FitnessReadinessStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
  readonly note: string;
}

/** Execution journal for one run of the playbook. */
export interface FitnessReadinessRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly FitnessReadinessStepRecord[];
  readonly succeeded: boolean;
  readonly spoonsSpent: number;
}

/**
 * FitnessReadinessRunner — executes the fitness-readiness playbook steps with guards and journaling.
 * The proactive engine proposes; runners execute after acceptance.
 */
export class FitnessReadinessRunner {
  readonly id = 'fitness-readiness';
  private readonly journal: FitnessReadinessRunLog[] = [];
  private runs = 0;

  /** Run the playbook. Each step is guarded by the previous one finishing. */
  run(now = Date.now()): FitnessReadinessRunLog {
    this.runs++;
    const records: FitnessReadinessStepRecord[] = [];
    let succeeded = true;
    let spent = 0;

    for (const step of fitnessReadinessConstants.steps) {
      if (step.guard === 'previous_done' && !succeeded) break;
      const startedAt = now + records.length * 100;
      const ok = this.executeStep(step.action);
      spent += 0.5 / fitnessReadinessConstants.steps.length;
      records.push({
        index: step.index,
        action: step.action,
        startedAt,
        finishedAt: startedAt + 1470,
        ok,
        note: ok ? 'done' : 'guard failed',
      });
      succeeded = succeeded && ok;
    }

    const log: FitnessReadinessRunLog = {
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
      id: 'fitness-readiness',
      title: "Workout Readiness",
      description: "training days get a readiness check",
      triggerIds: ['energy.peak.window'],
      priority: fitnessReadinessConstants.priority,
      spoonCost: fitnessReadinessConstants.spoonCost,
      autoRunnable: fitnessReadinessConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: fitnessReadinessConstants.maxPerDay,
      cooldownMinutes: fitnessReadinessConstants.cooldownMinutes,
      preview: ["read readiness", "prescribe the session", "schedule it"],
    };
  }

  /** Journal, newest last. */
  history(): readonly FitnessReadinessRunLog[] {
    return [...this.journal];
  }

  /** Total runs. */
  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition instance. */
export const fitnessReadinessPlaybook: Playbook = FitnessReadinessRunner.definition();
