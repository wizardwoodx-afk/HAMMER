/**
 * Playbook: Goal Close Eulogy
 *
 * Playbook "goal-close-eulogy" — audits a recurring cycle and hands the findings to the review queue.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the goal-close-eulogy playbook. */
export const goalCloseEulogyConstants = {
  priority: 4,
  spoonCost: 1.13,
  cooldownMinutes: 957,
  maxPerDay: 1,
  autoRunnable: true,
} as const;

/** One executed step record. */
export interface GoalCloseEulogyStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface GoalCloseEulogyRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly GoalCloseEulogyStepRecord[];
  readonly succeeded: boolean;
}

/**
 * GoalCloseEulogyRunner — audits a recurring cycle and hands the findings to the review queue
 */
export class GoalCloseEulogyRunner {
  readonly id = 'goal-close-eulogy';
  private readonly journal: GoalCloseEulogyRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): GoalCloseEulogyRunLog {
    this.runs++;
    const records: GoalCloseEulogyStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 1060, ok });
      succeeded = succeeded && ok;
    }
    const log: GoalCloseEulogyRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'goal-close-eulogy',
      title: "Goal Close Eulogy",
      description: "audits a recurring cycle and hands the findings to the review queue",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: goalCloseEulogyConstants.priority,
      spoonCost: goalCloseEulogyConstants.spoonCost,
      autoRunnable: goalCloseEulogyConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: goalCloseEulogyConstants.maxPerDay,
      cooldownMinutes: goalCloseEulogyConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly GoalCloseEulogyRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const goalCloseEulogyPlaybook: Playbook = GoalCloseEulogyRunner.definition();
