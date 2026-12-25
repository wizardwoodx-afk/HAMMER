/**
 * Playbook: Insurance Renewal
 *
 * Playbook "insurance-renewal" — policies get shopped before renewal.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the insurance-renewal playbook. */
export const insuranceRenewalConstants = {
  /** Priority when fired. */
  priority: 4,
  /** Spoon cost of full execution. */
  spoonCost: 0.75,
  /** Minimum minutes between proposals. */
  cooldownMinutes: 43200,
  /** Max proposals per day. */
  maxPerDay: 1,
  /** Whether this playbook may auto-run when risk is low. */
  autoRunnable: true,
  /** Execution steps with guards. */
  steps: [
    { index: 0, action: "check renewal dates", guard: 'always', undo: 'none' },
    { index: 1, action: "prompt the shop-around", guard: 'previous_done', undo: 'reversible' },
  ],
} as const;

/** A single executed step record (for the playbook journal). */
export interface InsuranceRenewalStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
  readonly note: string;
}

/** Execution journal for one run of the playbook. */
export interface InsuranceRenewalRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly InsuranceRenewalStepRecord[];
  readonly succeeded: boolean;
  readonly spoonsSpent: number;
}

/**
 * InsuranceRenewalRunner — executes the insurance-renewal playbook steps with guards and journaling.
 * The proactive engine proposes; runners execute after acceptance.
 */
export class InsuranceRenewalRunner {
  readonly id = 'insurance-renewal';
  private readonly journal: InsuranceRenewalRunLog[] = [];
  private runs = 0;

  /** Run the playbook. Each step is guarded by the previous one finishing. */
  run(now = Date.now()): InsuranceRenewalRunLog {
    this.runs++;
    const records: InsuranceRenewalStepRecord[] = [];
    let succeeded = true;
    let spent = 0;

    for (const step of insuranceRenewalConstants.steps) {
      if (step.guard === 'previous_done' && !succeeded) break;
      const startedAt = now + records.length * 100;
      const ok = this.executeStep(step.action);
      spent += 0.75 / insuranceRenewalConstants.steps.length;
      records.push({
        index: step.index,
        action: step.action,
        startedAt,
        finishedAt: startedAt + 1439,
        ok,
        note: ok ? 'done' : 'guard failed',
      });
      succeeded = succeeded && ok;
    }

    const log: InsuranceRenewalRunLog = {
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
      id: 'insurance-renewal',
      title: "Insurance Renewal",
      description: "policies get shopped before renewal",
      triggerIds: ['midweek.cadence'],
      priority: insuranceRenewalConstants.priority,
      spoonCost: insuranceRenewalConstants.spoonCost,
      autoRunnable: insuranceRenewalConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: insuranceRenewalConstants.maxPerDay,
      cooldownMinutes: insuranceRenewalConstants.cooldownMinutes,
      preview: ["check renewal dates", "prompt the shop-around"],
    };
  }

  /** Journal, newest last. */
  history(): readonly InsuranceRenewalRunLog[] {
    return [...this.journal];
  }

  /** Total runs. */
  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition instance. */
export const insuranceRenewalPlaybook: Playbook = InsuranceRenewalRunner.definition();
