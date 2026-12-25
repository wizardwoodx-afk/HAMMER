/**
 * Playbook: Post Launch Review
 *
 * Playbook "post-launch-review" — rebuilds momentum after a disruption with one guaranteed win.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the post-launch-review playbook. */
export const postLaunchReviewConstants = {
  priority: 4,
  spoonCost: 0.25,
  cooldownMinutes: 229,
  maxPerDay: 3,
  autoRunnable: false,
} as const;

/** One executed step record. */
export interface PostLaunchReviewStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface PostLaunchReviewRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly PostLaunchReviewStepRecord[];
  readonly succeeded: boolean;
}

/**
 * PostLaunchReviewRunner — rebuilds momentum after a disruption with one guaranteed win
 */
export class PostLaunchReviewRunner {
  readonly id = 'post-launch-review';
  private readonly journal: PostLaunchReviewRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): PostLaunchReviewRunLog {
    this.runs++;
    const records: PostLaunchReviewStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 1922, ok });
      succeeded = succeeded && ok;
    }
    const log: PostLaunchReviewRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'post-launch-review',
      title: "Post Launch Review",
      description: "rebuilds momentum after a disruption with one guaranteed win",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: postLaunchReviewConstants.priority,
      spoonCost: postLaunchReviewConstants.spoonCost,
      autoRunnable: postLaunchReviewConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: postLaunchReviewConstants.maxPerDay,
      cooldownMinutes: postLaunchReviewConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly PostLaunchReviewRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const postLaunchReviewPlaybook: Playbook = PostLaunchReviewRunner.definition();
