/**
 * Playbook: Month Close Review
 *
 * Playbook "month-close-review" — runs a focused preparation sequence before a predictable high-stakes moment.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the month-close-review playbook. */
export const monthCloseReviewConstants = {
  priority: 5,
  spoonCost: 1.35,
  cooldownMinutes: 1077,
  maxPerDay: 2,
  autoRunnable: true,
} as const;

/** One executed step record. */
export interface MonthCloseReviewStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface MonthCloseReviewRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly MonthCloseReviewStepRecord[];
  readonly succeeded: boolean;
}

/**
 * MonthCloseReviewRunner — runs a focused preparation sequence before a predictable high-stakes moment
 */
export class MonthCloseReviewRunner {
  readonly id = 'month-close-review';
  private readonly journal: MonthCloseReviewRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): MonthCloseReviewRunLog {
    this.runs++;
    const records: MonthCloseReviewStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 828, ok });
      succeeded = succeeded && ok;
    }
    const log: MonthCloseReviewRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'month-close-review',
      title: "Month Close Review",
      description: "runs a focused preparation sequence before a predictable high-stakes moment",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: monthCloseReviewConstants.priority,
      spoonCost: monthCloseReviewConstants.spoonCost,
      autoRunnable: monthCloseReviewConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: monthCloseReviewConstants.maxPerDay,
      cooldownMinutes: monthCloseReviewConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly MonthCloseReviewRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const monthCloseReviewPlaybook: Playbook = MonthCloseReviewRunner.definition();
