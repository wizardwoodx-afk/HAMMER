/**
 * Playbook: Post First Week Review
 *
 * Playbook "post-first-week-review" — runs a structured decompression sequence after a high-stakes moment.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the post-first-week-review playbook. */
export const postFirstWeekReviewConstants = {
  priority: 3,
  spoonCost: 1.35,
  cooldownMinutes: 283,
  maxPerDay: 1,
  autoRunnable: false,
} as const;

/** One executed step record. */
export interface PostFirstWeekReviewStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface PostFirstWeekReviewRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly PostFirstWeekReviewStepRecord[];
  readonly succeeded: boolean;
}

/**
 * PostFirstWeekReviewRunner — runs a structured decompression sequence after a high-stakes moment
 */
export class PostFirstWeekReviewRunner {
  readonly id = 'post-first-week-review';
  private readonly journal: PostFirstWeekReviewRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): PostFirstWeekReviewRunLog {
    this.runs++;
    const records: PostFirstWeekReviewStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 1841, ok });
      succeeded = succeeded && ok;
    }
    const log: PostFirstWeekReviewRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'post-first-week-review',
      title: "Post First Week Review",
      description: "runs a structured decompression sequence after a high-stakes moment",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: postFirstWeekReviewConstants.priority,
      spoonCost: postFirstWeekReviewConstants.spoonCost,
      autoRunnable: postFirstWeekReviewConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: postFirstWeekReviewConstants.maxPerDay,
      cooldownMinutes: postFirstWeekReviewConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly PostFirstWeekReviewRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const postFirstWeekReviewPlaybook: Playbook = PostFirstWeekReviewRunner.definition();
