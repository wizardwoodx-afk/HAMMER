/**
 * Playbook: Privacy Sweep
 *
 * Playbook "privacy-sweep" — capture retention gets enforced weekly.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the privacy-sweep playbook. */
export const privacySweepConstants = {
  /** Priority when fired. */
  priority: 3,
  /** Spoon cost of full execution. */
  spoonCost: 0.5,
  /** Minimum minutes between proposals. */
  cooldownMinutes: 10080,
  /** Max proposals per day. */
  maxPerDay: 2,
  /** Whether this playbook may auto-run when risk is low. */
  autoRunnable: false,
  /** Execution steps with guards. */
  steps: [
    { index: 0, action: "enforce retention", guard: 'always', undo: 'none' },
    { index: 1, action: "report drops", guard: 'previous_done', undo: 'none' },
    { index: 2, action: "confirm day deletes", guard: 'previous_done', undo: 'reversible' },
  ],
} as const;

/** A single executed step record (for the playbook journal). */
export interface PrivacySweepStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
  readonly note: string;
}

/** Execution journal for one run of the playbook. */
export interface PrivacySweepRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly PrivacySweepStepRecord[];
  readonly succeeded: boolean;
  readonly spoonsSpent: number;
}

/**
 * PrivacySweepRunner — executes the privacy-sweep playbook steps with guards and journaling.
 * The proactive engine proposes; runners execute after acceptance.
 */
export class PrivacySweepRunner {
  readonly id = 'privacy-sweep';
  private readonly journal: PrivacySweepRunLog[] = [];
  private runs = 0;

  /** Run the playbook. Each step is guarded by the previous one finishing. */
  run(now = Date.now()): PrivacySweepRunLog {
    this.runs++;
    const records: PrivacySweepStepRecord[] = [];
    let succeeded = true;
    let spent = 0;

    for (const step of privacySweepConstants.steps) {
      if (step.guard === 'previous_done' && !succeeded) break;
      const startedAt = now + records.length * 100;
      const ok = this.executeStep(step.action);
      spent += 0.5 / privacySweepConstants.steps.length;
      records.push({
        index: step.index,
        action: step.action,
        startedAt,
        finishedAt: startedAt + 1729,
        ok,
        note: ok ? 'done' : 'guard failed',
      });
      succeeded = succeeded && ok;
    }

    const log: PrivacySweepRunLog = {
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
      id: 'privacy-sweep',
      title: "Privacy Sweep",
      description: "capture retention gets enforced weekly",
      triggerIds: ['midweek.cadence'],
      priority: privacySweepConstants.priority,
      spoonCost: privacySweepConstants.spoonCost,
      autoRunnable: privacySweepConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: privacySweepConstants.maxPerDay,
      cooldownMinutes: privacySweepConstants.cooldownMinutes,
      preview: ["enforce retention", "report drops", "confirm day deletes"],
    };
  }

  /** Journal, newest last. */
  history(): readonly PrivacySweepRunLog[] {
    return [...this.journal];
  }

  /** Total runs. */
  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition instance. */
export const privacySweepPlaybook: Playbook = PrivacySweepRunner.definition();
