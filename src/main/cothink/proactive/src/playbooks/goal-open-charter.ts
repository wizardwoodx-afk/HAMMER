/**
 * Playbook: Goal Open Charter
 *
 * Playbook "goal-open-charter" — closes a season properly: files, lessons, and recovery in order.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the goal-open-charter playbook. */
export const goalOpenCharterConstants = {
  priority: 4,
  spoonCost: 1.33,
  cooldownMinutes: 1115,
  maxPerDay: 2,
  autoRunnable: false,
} as const;

/** One executed step record. */
export interface GoalOpenCharterStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface GoalOpenCharterRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly GoalOpenCharterStepRecord[];
  readonly succeeded: boolean;
}

/**
 * GoalOpenCharterRunner — closes a season properly: files, lessons, and recovery in order
 */
export class GoalOpenCharterRunner {
  readonly id = 'goal-open-charter';
  private readonly journal: GoalOpenCharterRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): GoalOpenCharterRunLog {
    this.runs++;
    const records: GoalOpenCharterStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 1231, ok });
      succeeded = succeeded && ok;
    }
    const log: GoalOpenCharterRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'goal-open-charter',
      title: "Goal Open Charter",
      description: "closes a season properly: files, lessons, and recovery in order",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: goalOpenCharterConstants.priority,
      spoonCost: goalOpenCharterConstants.spoonCost,
      autoRunnable: goalOpenCharterConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: goalOpenCharterConstants.maxPerDay,
      cooldownMinutes: goalOpenCharterConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly GoalOpenCharterRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const goalOpenCharterPlaybook: Playbook = GoalOpenCharterRunner.definition();
