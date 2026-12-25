/**
 * Playbook: Arm Quiet Hours
 *
 * Playbook "quiet-hours-arm" — nights get quiet hours armed.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the quiet-hours-arm playbook. */
export const quietHoursArmConstants = {
  /** Priority when fired. */
  priority: 2,
  /** Spoon cost of full execution. */
  spoonCost: 0.1,
  /** Minimum minutes between proposals. */
  cooldownMinutes: 720,
  /** Max proposals per day. */
  maxPerDay: 3,
  /** Whether this playbook may auto-run when risk is low. */
  autoRunnable: false,
  /** Execution steps with guards. */
  steps: [
    { index: 0, action: "arm quiet hours", guard: 'always', undo: 'none' },
    { index: 1, action: "mute non-critical", guard: 'previous_done', undo: 'reversible' },
  ],
} as const;

/** A single executed step record (for the playbook journal). */
export interface QuietHoursArmStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
  readonly note: string;
}

/** Execution journal for one run of the playbook. */
export interface QuietHoursArmRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly QuietHoursArmStepRecord[];
  readonly succeeded: boolean;
  readonly spoonsSpent: number;
}

/**
 * QuietHoursArmRunner — executes the quiet-hours-arm playbook steps with guards and journaling.
 * The proactive engine proposes; runners execute after acceptance.
 */
export class QuietHoursArmRunner {
  readonly id = 'quiet-hours-arm';
  private readonly journal: QuietHoursArmRunLog[] = [];
  private runs = 0;

  /** Run the playbook. Each step is guarded by the previous one finishing. */
  run(now = Date.now()): QuietHoursArmRunLog {
    this.runs++;
    const records: QuietHoursArmStepRecord[] = [];
    let succeeded = true;
    let spent = 0;

    for (const step of quietHoursArmConstants.steps) {
      if (step.guard === 'previous_done' && !succeeded) break;
      const startedAt = now + records.length * 100;
      const ok = this.executeStep(step.action);
      spent += 0.1 / quietHoursArmConstants.steps.length;
      records.push({
        index: step.index,
        action: step.action,
        startedAt,
        finishedAt: startedAt + 668,
        ok,
        note: ok ? 'done' : 'guard failed',
      });
      succeeded = succeeded && ok;
    }

    const log: QuietHoursArmRunLog = {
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
      id: 'quiet-hours-arm',
      title: "Arm Quiet Hours",
      description: "nights get quiet hours armed",
      triggerIds: ['evening.review.window'],
      priority: quietHoursArmConstants.priority,
      spoonCost: quietHoursArmConstants.spoonCost,
      autoRunnable: quietHoursArmConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: quietHoursArmConstants.maxPerDay,
      cooldownMinutes: quietHoursArmConstants.cooldownMinutes,
      preview: ["arm quiet hours", "mute non-critical"],
    };
  }

  /** Journal, newest last. */
  history(): readonly QuietHoursArmRunLog[] {
    return [...this.journal];
  }

  /** Total runs. */
  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition instance. */
export const quietHoursArmPlaybook: Playbook = QuietHoursArmRunner.definition();
