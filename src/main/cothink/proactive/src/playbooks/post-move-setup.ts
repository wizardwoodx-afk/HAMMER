/**
 * Playbook: Post Move Setup
 *
 * Playbook "post-move-setup" — audits a recurring cycle and hands the findings to the review queue.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the post-move-setup playbook. */
export const postMoveSetupConstants = {
  priority: 3,
  spoonCost: 1.34,
  cooldownMinutes: 424,
  maxPerDay: 3,
  autoRunnable: true,
} as const;

/** One executed step record. */
export interface PostMoveSetupStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface PostMoveSetupRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly PostMoveSetupStepRecord[];
  readonly succeeded: boolean;
}

/**
 * PostMoveSetupRunner — audits a recurring cycle and hands the findings to the review queue
 */
export class PostMoveSetupRunner {
  readonly id = 'post-move-setup';
  private readonly journal: PostMoveSetupRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): PostMoveSetupRunLog {
    this.runs++;
    const records: PostMoveSetupStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 992, ok });
      succeeded = succeeded && ok;
    }
    const log: PostMoveSetupRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'post-move-setup',
      title: "Post Move Setup",
      description: "audits a recurring cycle and hands the findings to the review queue",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: postMoveSetupConstants.priority,
      spoonCost: postMoveSetupConstants.spoonCost,
      autoRunnable: postMoveSetupConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: postMoveSetupConstants.maxPerDay,
      cooldownMinutes: postMoveSetupConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly PostMoveSetupRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const postMoveSetupPlaybook: Playbook = PostMoveSetupRunner.definition();
