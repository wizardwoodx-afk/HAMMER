/**
 * Playbook: Medication Refill
 *
 * Playbook "medication-refill" — prescriptions get refilled before they run out.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the medication-refill playbook. */
export const medicationRefillConstants = {
  /** Priority when fired. */
  priority: 2,
  /** Spoon cost of full execution. */
  spoonCost: 0.25,
  /** Minimum minutes between proposals. */
  cooldownMinutes: 1440,
  /** Max proposals per day. */
  maxPerDay: 1,
  /** Whether this playbook may auto-run when risk is low. */
  autoRunnable: false,
  /** Execution steps with guards. */
  steps: [
    { index: 0, action: "check supply", guard: 'always', undo: 'none' },
    { index: 1, action: "prompt the refill", guard: 'previous_done', undo: 'reversible' },
  ],
} as const;

/** A single executed step record (for the playbook journal). */
export interface MedicationRefillStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
  readonly note: string;
}

/** Execution journal for one run of the playbook. */
export interface MedicationRefillRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly MedicationRefillStepRecord[];
  readonly succeeded: boolean;
  readonly spoonsSpent: number;
}

/**
 * MedicationRefillRunner — executes the medication-refill playbook steps with guards and journaling.
 * The proactive engine proposes; runners execute after acceptance.
 */
export class MedicationRefillRunner {
  readonly id = 'medication-refill';
  private readonly journal: MedicationRefillRunLog[] = [];
  private runs = 0;

  /** Run the playbook. Each step is guarded by the previous one finishing. */
  run(now = Date.now()): MedicationRefillRunLog {
    this.runs++;
    const records: MedicationRefillStepRecord[] = [];
    let succeeded = true;
    let spent = 0;

    for (const step of medicationRefillConstants.steps) {
      if (step.guard === 'previous_done' && !succeeded) break;
      const startedAt = now + records.length * 100;
      const ok = this.executeStep(step.action);
      spent += 0.25 / medicationRefillConstants.steps.length;
      records.push({
        index: step.index,
        action: step.action,
        startedAt,
        finishedAt: startedAt + 1031,
        ok,
        note: ok ? 'done' : 'guard failed',
      });
      succeeded = succeeded && ok;
    }

    const log: MedicationRefillRunLog = {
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
      id: 'medication-refill',
      title: "Medication Refill",
      description: "prescriptions get refilled before they run out",
      triggerIds: ['morning.brief.window'],
      priority: medicationRefillConstants.priority,
      spoonCost: medicationRefillConstants.spoonCost,
      autoRunnable: medicationRefillConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: medicationRefillConstants.maxPerDay,
      cooldownMinutes: medicationRefillConstants.cooldownMinutes,
      preview: ["check supply", "prompt the refill"],
    };
  }

  /** Journal, newest last. */
  history(): readonly MedicationRefillRunLog[] {
    return [...this.journal];
  }

  /** Total runs. */
  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition instance. */
export const medicationRefillPlaybook: Playbook = MedicationRefillRunner.definition();
