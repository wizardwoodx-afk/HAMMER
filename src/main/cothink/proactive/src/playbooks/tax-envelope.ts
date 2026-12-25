/**
 * Playbook: Tax Envelope
 *
 * Playbook "tax-envelope" — tax documents get filed as they arrive.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the tax-envelope playbook. */
export const taxEnvelopeConstants = {
  /** Priority when fired. */
  priority: 4,
  /** Spoon cost of full execution. */
  spoonCost: 0.5,
  /** Minimum minutes between proposals. */
  cooldownMinutes: 10080,
  /** Max proposals per day. */
  maxPerDay: 3,
  /** Whether this playbook may auto-run when risk is low. */
  autoRunnable: true,
  /** Execution steps with guards. */
  steps: [
    { index: 0, action: "check the envelope", guard: 'always', undo: 'none' },
    { index: 1, action: "prompt filing", guard: 'previous_done', undo: 'reversible' },
  ],
} as const;

/** A single executed step record (for the playbook journal). */
export interface TaxEnvelopeStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
  readonly note: string;
}

/** Execution journal for one run of the playbook. */
export interface TaxEnvelopeRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly TaxEnvelopeStepRecord[];
  readonly succeeded: boolean;
  readonly spoonsSpent: number;
}

/**
 * TaxEnvelopeRunner — executes the tax-envelope playbook steps with guards and journaling.
 * The proactive engine proposes; runners execute after acceptance.
 */
export class TaxEnvelopeRunner {
  readonly id = 'tax-envelope';
  private readonly journal: TaxEnvelopeRunLog[] = [];
  private runs = 0;

  /** Run the playbook. Each step is guarded by the previous one finishing. */
  run(now = Date.now()): TaxEnvelopeRunLog {
    this.runs++;
    const records: TaxEnvelopeStepRecord[] = [];
    let succeeded = true;
    let spent = 0;

    for (const step of taxEnvelopeConstants.steps) {
      if (step.guard === 'previous_done' && !succeeded) break;
      const startedAt = now + records.length * 100;
      const ok = this.executeStep(step.action);
      spent += 0.5 / taxEnvelopeConstants.steps.length;
      records.push({
        index: step.index,
        action: step.action,
        startedAt,
        finishedAt: startedAt + 1970,
        ok,
        note: ok ? 'done' : 'guard failed',
      });
      succeeded = succeeded && ok;
    }

    const log: TaxEnvelopeRunLog = {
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
      id: 'tax-envelope',
      title: "Tax Envelope",
      description: "tax documents get filed as they arrive",
      triggerIds: ['midweek.cadence'],
      priority: taxEnvelopeConstants.priority,
      spoonCost: taxEnvelopeConstants.spoonCost,
      autoRunnable: taxEnvelopeConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: taxEnvelopeConstants.maxPerDay,
      cooldownMinutes: taxEnvelopeConstants.cooldownMinutes,
      preview: ["check the envelope", "prompt filing"],
    };
  }

  /** Journal, newest last. */
  history(): readonly TaxEnvelopeRunLog[] {
    return [...this.journal];
  }

  /** Total runs. */
  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition instance. */
export const taxEnvelopePlaybook: Playbook = TaxEnvelopeRunner.definition();
