/**
 * Playbook: Guardian Tune
 *
 * Playbook "guardian-tune" — guardian rules get their thresholds tuned.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the guardian-tune playbook. */
export const guardianTuneConstants = {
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
    { index: 0, action: "read rule fire rates", guard: 'always', undo: 'none' },
    { index: 1, action: "adjust thresholds", guard: 'previous_done', undo: 'none' },
    { index: 2, action: "log changes", guard: 'previous_done', undo: 'reversible' },
  ],
} as const;

/** A single executed step record (for the playbook journal). */
export interface GuardianTuneStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
  readonly note: string;
}

/** Execution journal for one run of the playbook. */
export interface GuardianTuneRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly GuardianTuneStepRecord[];
  readonly succeeded: boolean;
  readonly spoonsSpent: number;
}

/**
 * GuardianTuneRunner — executes the guardian-tune playbook steps with guards and journaling.
 * The proactive engine proposes; runners execute after acceptance.
 */
export class GuardianTuneRunner {
  readonly id = 'guardian-tune';
  private readonly journal: GuardianTuneRunLog[] = [];
  private runs = 0;

  /** Run the playbook. Each step is guarded by the previous one finishing. */
  run(now = Date.now()): GuardianTuneRunLog {
    this.runs++;
    const records: GuardianTuneStepRecord[] = [];
    let succeeded = true;
    let spent = 0;

    for (const step of guardianTuneConstants.steps) {
      if (step.guard === 'previous_done' && !succeeded) break;
      const startedAt = now + records.length * 100;
      const ok = this.executeStep(step.action);
      spent += 0.5 / guardianTuneConstants.steps.length;
      records.push({
        index: step.index,
        action: step.action,
        startedAt,
        finishedAt: startedAt + 1627,
        ok,
        note: ok ? 'done' : 'guard failed',
      });
      succeeded = succeeded && ok;
    }

    const log: GuardianTuneRunLog = {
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
      id: 'guardian-tune',
      title: "Guardian Tune",
      description: "guardian rules get their thresholds tuned",
      triggerIds: ['midweek.cadence'],
      priority: guardianTuneConstants.priority,
      spoonCost: guardianTuneConstants.spoonCost,
      autoRunnable: guardianTuneConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: guardianTuneConstants.maxPerDay,
      cooldownMinutes: guardianTuneConstants.cooldownMinutes,
      preview: ["read rule fire rates", "adjust thresholds", "log changes"],
    };
  }

  /** Journal, newest last. */
  history(): readonly GuardianTuneRunLog[] {
    return [...this.journal];
  }

  /** Total runs. */
  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition instance. */
export const guardianTunePlaybook: Playbook = GuardianTuneRunner.definition();
