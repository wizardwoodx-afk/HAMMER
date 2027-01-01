/**
 * Playbook: Gentle Check-in
 *
 * Playbook "stalled-user-checkin" — a silent day gets one kind check-in.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the stalled-user-checkin playbook. */
export const stalledUserCheckinConstants = {
  /** Priority when fired. */
  priority: 4,
  /** Spoon cost of full execution. */
  spoonCost: 0.25,
  /** Minimum minutes between proposals. */
  cooldownMinutes: 720,
  /** Max proposals per day. */
  maxPerDay: 1,
  /** Whether this playbook may auto-run when risk is low. */
  autoRunnable: true,
  /** Execution steps with guards. */
  steps: [
    { index: 0, action: "compose a gentle check-in", guard: 'always', undo: 'none' },
    { index: 1, action: "offer one small thing", guard: 'previous_done', undo: 'reversible' },
  ],
} as const;

/** A single executed step record (for the playbook journal). */
export interface StalledUserCheckinStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
  readonly note: string;
}

/** Execution journal for one run of the playbook. */
export interface StalledUserCheckinRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly StalledUserCheckinStepRecord[];
  readonly succeeded: boolean;
  readonly spoonsSpent: number;
}

/**
 * StalledUserCheckinRunner — executes the stalled-user-checkin playbook steps with guards and journaling.
 * The proactive engine proposes; runners execute after acceptance.
 */
export class StalledUserCheckinRunner {
  readonly id = 'stalled-user-checkin';
  private readonly journal: StalledUserCheckinRunLog[] = [];
  private runs = 0;

  /** Run the playbook. Each step is guarded by the previous one finishing. */
  run(now = Date.now()): StalledUserCheckinRunLog {
    this.runs++;
    const records: StalledUserCheckinStepRecord[] = [];
    let succeeded = true;
    let spent = 0;

    for (const step of stalledUserCheckinConstants.steps) {
      if (step.guard === 'previous_done' && !succeeded) break;
      const startedAt = now + records.length * 100;
      const ok = this.executeStep(step.action);
      spent += 0.25 / stalledUserCheckinConstants.steps.length;
      records.push({
        index: step.index,
        action: step.action,
        startedAt,
        finishedAt: startedAt + 861,
        ok,
        note: ok ? 'done' : 'guard failed',
      });
      succeeded = succeeded && ok;
    }

    const log: StalledUserCheckinRunLog = {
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
      id: 'stalled-user-checkin',
      title: "Gentle Check-in",
      description: "a silent day gets one kind check-in",
      triggerIds: ['stalled.no.interaction'],
      priority: stalledUserCheckinConstants.priority,
      spoonCost: stalledUserCheckinConstants.spoonCost,
      autoRunnable: stalledUserCheckinConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: stalledUserCheckinConstants.maxPerDay,
      cooldownMinutes: stalledUserCheckinConstants.cooldownMinutes,
      preview: ["compose a gentle check-in", "offer one small thing"],
    };
  }

  /** Journal, newest last. */
  history(): readonly StalledUserCheckinRunLog[] {
    return [...this.journal];
  }

  /** Total runs. */
  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition instance. */
export const stalledUserCheckinPlaybook: Playbook = StalledUserCheckinRunner.definition();
