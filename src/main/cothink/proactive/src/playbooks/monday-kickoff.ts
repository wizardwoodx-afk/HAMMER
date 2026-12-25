/**
 * Playbook: Monday Kickoff
 *
 * Playbook "monday-kickoff" — mondays get a strong start.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the monday-kickoff playbook. */
export const mondayKickoffConstants = {
  /** Priority when fired. */
  priority: 2,
  /** Spoon cost of full execution. */
  spoonCost: 0.75,
  /** Minimum minutes between proposals. */
  cooldownMinutes: 10080,
  /** Max proposals per day. */
  maxPerDay: 3,
  /** Whether this playbook may auto-run when risk is low. */
  autoRunnable: false,
  /** Execution steps with guards. */
  steps: [
    { index: 0, action: "weekly plan recap", guard: 'always', undo: 'none' },
    { index: 1, action: "pick the big rock", guard: 'previous_done', undo: 'none' },
    { index: 2, action: "claim the first window", guard: 'previous_done', undo: 'reversible' },
  ],
} as const;

/** A single executed step record (for the playbook journal). */
export interface MondayKickoffStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
  readonly note: string;
}

/** Execution journal for one run of the playbook. */
export interface MondayKickoffRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly MondayKickoffStepRecord[];
  readonly succeeded: boolean;
  readonly spoonsSpent: number;
}

/**
 * MondayKickoffRunner — executes the monday-kickoff playbook steps with guards and journaling.
 * The proactive engine proposes; runners execute after acceptance.
 */
export class MondayKickoffRunner {
  readonly id = 'monday-kickoff';
  private readonly journal: MondayKickoffRunLog[] = [];
  private runs = 0;

  /** Run the playbook. Each step is guarded by the previous one finishing. */
  run(now = Date.now()): MondayKickoffRunLog {
    this.runs++;
    const records: MondayKickoffStepRecord[] = [];
    let succeeded = true;
    let spent = 0;

    for (const step of mondayKickoffConstants.steps) {
      if (step.guard === 'previous_done' && !succeeded) break;
      const startedAt = now + records.length * 100;
      const ok = this.executeStep(step.action);
      spent += 0.75 / mondayKickoffConstants.steps.length;
      records.push({
        index: step.index,
        action: step.action,
        startedAt,
        finishedAt: startedAt + 686,
        ok,
        note: ok ? 'done' : 'guard failed',
      });
      succeeded = succeeded && ok;
    }

    const log: MondayKickoffRunLog = {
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
      id: 'monday-kickoff',
      title: "Monday Kickoff",
      description: "mondays get a strong start",
      triggerIds: ['morning.brief.window'],
      priority: mondayKickoffConstants.priority,
      spoonCost: mondayKickoffConstants.spoonCost,
      autoRunnable: mondayKickoffConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: mondayKickoffConstants.maxPerDay,
      cooldownMinutes: mondayKickoffConstants.cooldownMinutes,
      preview: ["weekly plan recap", "pick the big rock", "claim the first window"],
    };
  }

  /** Journal, newest last. */
  history(): readonly MondayKickoffRunLog[] {
    return [...this.journal];
  }

  /** Total runs. */
  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition instance. */
export const mondayKickoffPlaybook: Playbook = MondayKickoffRunner.definition();
