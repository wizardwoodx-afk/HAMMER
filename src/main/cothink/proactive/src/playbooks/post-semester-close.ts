/**
 * Playbook: Post Semester Close
 *
 * Playbook "post-semester-close" — runs a structured decompression sequence after a high-stakes moment.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the post-semester-close playbook. */
export const postSemesterCloseConstants = {
  priority: 5,
  spoonCost: 1.07,
  cooldownMinutes: 875,
  maxPerDay: 3,
  autoRunnable: false,
} as const;

/** One executed step record. */
export interface PostSemesterCloseStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface PostSemesterCloseRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly PostSemesterCloseStepRecord[];
  readonly succeeded: boolean;
}

/**
 * PostSemesterCloseRunner — runs a structured decompression sequence after a high-stakes moment
 */
export class PostSemesterCloseRunner {
  readonly id = 'post-semester-close';
  private readonly journal: PostSemesterCloseRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): PostSemesterCloseRunLog {
    this.runs++;
    const records: PostSemesterCloseStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 1783, ok });
      succeeded = succeeded && ok;
    }
    const log: PostSemesterCloseRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'post-semester-close',
      title: "Post Semester Close",
      description: "runs a structured decompression sequence after a high-stakes moment",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: postSemesterCloseConstants.priority,
      spoonCost: postSemesterCloseConstants.spoonCost,
      autoRunnable: postSemesterCloseConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: postSemesterCloseConstants.maxPerDay,
      cooldownMinutes: postSemesterCloseConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly PostSemesterCloseRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const postSemesterClosePlaybook: Playbook = PostSemesterCloseRunner.definition();
