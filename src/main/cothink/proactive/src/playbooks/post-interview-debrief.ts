/**
 * Playbook: Post Interview Debrief
 *
 * Playbook "post-interview-debrief" — audits a recurring cycle and hands the findings to the review queue.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the post-interview-debrief playbook. */
export const postInterviewDebriefConstants = {
  priority: 3,
  spoonCost: 1.43,
  cooldownMinutes: 648,
  maxPerDay: 1,
  autoRunnable: false,
} as const;

/** One executed step record. */
export interface PostInterviewDebriefStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface PostInterviewDebriefRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly PostInterviewDebriefStepRecord[];
  readonly succeeded: boolean;
}

/**
 * PostInterviewDebriefRunner — audits a recurring cycle and hands the findings to the review queue
 */
export class PostInterviewDebriefRunner {
  readonly id = 'post-interview-debrief';
  private readonly journal: PostInterviewDebriefRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): PostInterviewDebriefRunLog {
    this.runs++;
    const records: PostInterviewDebriefStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 1062, ok });
      succeeded = succeeded && ok;
    }
    const log: PostInterviewDebriefRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'post-interview-debrief',
      title: "Post Interview Debrief",
      description: "audits a recurring cycle and hands the findings to the review queue",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: postInterviewDebriefConstants.priority,
      spoonCost: postInterviewDebriefConstants.spoonCost,
      autoRunnable: postInterviewDebriefConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: postInterviewDebriefConstants.maxPerDay,
      cooldownMinutes: postInterviewDebriefConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly PostInterviewDebriefRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const postInterviewDebriefPlaybook: Playbook = PostInterviewDebriefRunner.definition();
