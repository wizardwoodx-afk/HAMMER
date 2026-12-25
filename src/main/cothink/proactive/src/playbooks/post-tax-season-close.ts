/**
 * Playbook: Post Tax Season Close
 *
 * Playbook "post-tax-season-close" — closes a season properly: files, lessons, and recovery in order.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the post-tax-season-close playbook. */
export const postTaxSeasonCloseConstants = {
  priority: 3,
  spoonCost: 1.49,
  cooldownMinutes: 1361,
  maxPerDay: 3,
  autoRunnable: true,
} as const;

/** One executed step record. */
export interface PostTaxSeasonCloseStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface PostTaxSeasonCloseRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly PostTaxSeasonCloseStepRecord[];
  readonly succeeded: boolean;
}

/**
 * PostTaxSeasonCloseRunner — closes a season properly: files, lessons, and recovery in order
 */
export class PostTaxSeasonCloseRunner {
  readonly id = 'post-tax-season-close';
  private readonly journal: PostTaxSeasonCloseRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): PostTaxSeasonCloseRunLog {
    this.runs++;
    const records: PostTaxSeasonCloseStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 448, ok });
      succeeded = succeeded && ok;
    }
    const log: PostTaxSeasonCloseRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'post-tax-season-close',
      title: "Post Tax Season Close",
      description: "closes a season properly: files, lessons, and recovery in order",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: postTaxSeasonCloseConstants.priority,
      spoonCost: postTaxSeasonCloseConstants.spoonCost,
      autoRunnable: postTaxSeasonCloseConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: postTaxSeasonCloseConstants.maxPerDay,
      cooldownMinutes: postTaxSeasonCloseConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly PostTaxSeasonCloseRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const postTaxSeasonClosePlaybook: Playbook = PostTaxSeasonCloseRunner.definition();
