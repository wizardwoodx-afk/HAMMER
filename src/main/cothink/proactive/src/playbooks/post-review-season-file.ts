/**
 * Playbook: Post Review Season File
 *
 * Playbook "post-review-season-file" — runs a focused preparation sequence before a predictable high-stakes moment.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the post-review-season-file playbook. */
export const postReviewSeasonFileConstants = {
  priority: 3,
  spoonCost: 1.48,
  cooldownMinutes: 96,
  maxPerDay: 2,
  autoRunnable: true,
} as const;

/** One executed step record. */
export interface PostReviewSeasonFileStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface PostReviewSeasonFileRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly PostReviewSeasonFileStepRecord[];
  readonly succeeded: boolean;
}

/**
 * PostReviewSeasonFileRunner — runs a focused preparation sequence before a predictable high-stakes moment
 */
export class PostReviewSeasonFileRunner {
  readonly id = 'post-review-season-file';
  private readonly journal: PostReviewSeasonFileRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): PostReviewSeasonFileRunLog {
    this.runs++;
    const records: PostReviewSeasonFileStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 596, ok });
      succeeded = succeeded && ok;
    }
    const log: PostReviewSeasonFileRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'post-review-season-file',
      title: "Post Review Season File",
      description: "runs a focused preparation sequence before a predictable high-stakes moment",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: postReviewSeasonFileConstants.priority,
      spoonCost: postReviewSeasonFileConstants.spoonCost,
      autoRunnable: postReviewSeasonFileConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: postReviewSeasonFileConstants.maxPerDay,
      cooldownMinutes: postReviewSeasonFileConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly PostReviewSeasonFileRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const postReviewSeasonFilePlaybook: Playbook = PostReviewSeasonFileRunner.definition();
