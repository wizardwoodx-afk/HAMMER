/**
 * Playbook: Posture Cue
 *
 * Playbook "posture-cue" — long desk sessions get a posture cue.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the posture-cue playbook. */
export const postureCueConstants = {
  /** Priority when fired. */
  priority: 5,
  /** Spoon cost of full execution. */
  spoonCost: 0.1,
  /** Minimum minutes between proposals. */
  cooldownMinutes: 90,
  /** Max proposals per day. */
  maxPerDay: 3,
  /** Whether this playbook may auto-run when risk is low. */
  autoRunnable: true,
  /** Execution steps with guards. */
  steps: [
    { index: 0, action: "detect long session", guard: 'always', undo: 'none' },
    { index: 1, action: "cue the reset", guard: 'previous_done', undo: 'reversible' },
  ],
} as const;

/** A single executed step record (for the playbook journal). */
export interface PostureCueStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
  readonly note: string;
}

/** Execution journal for one run of the playbook. */
export interface PostureCueRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly PostureCueStepRecord[];
  readonly succeeded: boolean;
  readonly spoonsSpent: number;
}

/**
 * PostureCueRunner — executes the posture-cue playbook steps with guards and journaling.
 * The proactive engine proposes; runners execute after acceptance.
 */
export class PostureCueRunner {
  readonly id = 'posture-cue';
  private readonly journal: PostureCueRunLog[] = [];
  private runs = 0;

  /** Run the playbook. Each step is guarded by the previous one finishing. */
  run(now = Date.now()): PostureCueRunLog {
    this.runs++;
    const records: PostureCueStepRecord[] = [];
    let succeeded = true;
    let spent = 0;

    for (const step of postureCueConstants.steps) {
      if (step.guard === 'previous_done' && !succeeded) break;
      const startedAt = now + records.length * 100;
      const ok = this.executeStep(step.action);
      spent += 0.1 / postureCueConstants.steps.length;
      records.push({
        index: step.index,
        action: step.action,
        startedAt,
        finishedAt: startedAt + 1220,
        ok,
        note: ok ? 'done' : 'guard failed',
      });
      succeeded = succeeded && ok;
    }

    const log: PostureCueRunLog = {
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
      id: 'posture-cue',
      title: "Posture Cue",
      description: "long desk sessions get a posture cue",
      triggerIds: ['stalled.no.interaction'],
      priority: postureCueConstants.priority,
      spoonCost: postureCueConstants.spoonCost,
      autoRunnable: postureCueConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: postureCueConstants.maxPerDay,
      cooldownMinutes: postureCueConstants.cooldownMinutes,
      preview: ["detect long session", "cue the reset"],
    };
  }

  /** Journal, newest last. */
  history(): readonly PostureCueRunLog[] {
    return [...this.journal];
  }

  /** Total runs. */
  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition instance. */
export const postureCuePlaybook: Playbook = PostureCueRunner.definition();
