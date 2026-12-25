/**
 * Playbook: Post Moving Sale
 *
 * Playbook "post-moving-sale" — runs a focused preparation sequence before a predictable high-stakes moment.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the post-moving-sale playbook. */
export const postMovingSaleConstants = {
  priority: 2,
  spoonCost: 1.04,
  cooldownMinutes: 355,
  maxPerDay: 1,
  autoRunnable: true,
} as const;

/** One executed step record. */
export interface PostMovingSaleStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface PostMovingSaleRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly PostMovingSaleStepRecord[];
  readonly succeeded: boolean;
}

/**
 * PostMovingSaleRunner — runs a focused preparation sequence before a predictable high-stakes moment
 */
export class PostMovingSaleRunner {
  readonly id = 'post-moving-sale';
  private readonly journal: PostMovingSaleRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): PostMovingSaleRunLog {
    this.runs++;
    const records: PostMovingSaleStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 1377, ok });
      succeeded = succeeded && ok;
    }
    const log: PostMovingSaleRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'post-moving-sale',
      title: "Post Moving Sale",
      description: "runs a focused preparation sequence before a predictable high-stakes moment",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: postMovingSaleConstants.priority,
      spoonCost: postMovingSaleConstants.spoonCost,
      autoRunnable: postMovingSaleConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: postMovingSaleConstants.maxPerDay,
      cooldownMinutes: postMovingSaleConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly PostMovingSaleRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const postMovingSalePlaybook: Playbook = PostMovingSaleRunner.definition();
