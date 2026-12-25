/**
 * Playbook: Post Holiday Reset
 *
 * Playbook "post-holiday-reset" — audits a recurring cycle and hands the findings to the review queue.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the post-holiday-reset playbook. */
export const postHolidayResetConstants = {
  priority: 5,
  spoonCost: 0.86,
  cooldownMinutes: 1179,
  maxPerDay: 3,
  autoRunnable: false,
} as const;

/** One executed step record. */
export interface PostHolidayResetStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface PostHolidayResetRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly PostHolidayResetStepRecord[];
  readonly succeeded: boolean;
}

/**
 * PostHolidayResetRunner — audits a recurring cycle and hands the findings to the review queue
 */
export class PostHolidayResetRunner {
  readonly id = 'post-holiday-reset';
  private readonly journal: PostHolidayResetRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): PostHolidayResetRunLog {
    this.runs++;
    const records: PostHolidayResetStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 377, ok });
      succeeded = succeeded && ok;
    }
    const log: PostHolidayResetRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'post-holiday-reset',
      title: "Post Holiday Reset",
      description: "audits a recurring cycle and hands the findings to the review queue",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: postHolidayResetConstants.priority,
      spoonCost: postHolidayResetConstants.spoonCost,
      autoRunnable: postHolidayResetConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: postHolidayResetConstants.maxPerDay,
      cooldownMinutes: postHolidayResetConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly PostHolidayResetRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const postHolidayResetPlaybook: Playbook = PostHolidayResetRunner.definition();
