/**
 * Playbook: Mood Check-in
 *
 * Playbook "mood-check-in" — moods get a thirty-second check daily.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the mood-check-in playbook. */
export const moodCheckInConstants = {
  /** Priority when fired. */
  priority: 4,
  /** Spoon cost of full execution. */
  spoonCost: 0.25,
  /** Minimum minutes between proposals. */
  cooldownMinutes: 720,
  /** Max proposals per day. */
  maxPerDay: 3,
  /** Whether this playbook may auto-run when risk is low. */
  autoRunnable: true,
  /** Execution steps with guards. */
  steps: [
    { index: 0, action: "prompt the rating", guard: 'always', undo: 'none' },
    { index: 1, action: "record", guard: 'previous_done', undo: 'none' },
    { index: 2, action: "watch volatility", guard: 'previous_done', undo: 'reversible' },
  ],
} as const;

/** A single executed step record (for the playbook journal). */
export interface MoodCheckInStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
  readonly note: string;
}

/** Execution journal for one run of the playbook. */
export interface MoodCheckInRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly MoodCheckInStepRecord[];
  readonly succeeded: boolean;
  readonly spoonsSpent: number;
}

/**
 * MoodCheckInRunner — executes the mood-check-in playbook steps with guards and journaling.
 * The proactive engine proposes; runners execute after acceptance.
 */
export class MoodCheckInRunner {
  readonly id = 'mood-check-in';
  private readonly journal: MoodCheckInRunLog[] = [];
  private runs = 0;

  /** Run the playbook. Each step is guarded by the previous one finishing. */
  run(now = Date.now()): MoodCheckInRunLog {
    this.runs++;
    const records: MoodCheckInStepRecord[] = [];
    let succeeded = true;
    let spent = 0;

    for (const step of moodCheckInConstants.steps) {
      if (step.guard === 'previous_done' && !succeeded) break;
      const startedAt = now + records.length * 100;
      const ok = this.executeStep(step.action);
      spent += 0.25 / moodCheckInConstants.steps.length;
      records.push({
        index: step.index,
        action: step.action,
        startedAt,
        finishedAt: startedAt + 1797,
        ok,
        note: ok ? 'done' : 'guard failed',
      });
      succeeded = succeeded && ok;
    }

    const log: MoodCheckInRunLog = {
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
      id: 'mood-check-in',
      title: "Mood Check-in",
      description: "moods get a thirty-second check daily",
      triggerIds: ['morning.brief.window'],
      priority: moodCheckInConstants.priority,
      spoonCost: moodCheckInConstants.spoonCost,
      autoRunnable: moodCheckInConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: moodCheckInConstants.maxPerDay,
      cooldownMinutes: moodCheckInConstants.cooldownMinutes,
      preview: ["prompt the rating", "record", "watch volatility"],
    };
  }

  /** Journal, newest last. */
  history(): readonly MoodCheckInRunLog[] {
    return [...this.journal];
  }

  /** Total runs. */
  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition instance. */
export const moodCheckInPlaybook: Playbook = MoodCheckInRunner.definition();
