/**
 * Playbook: Post Doctor Followup
 *
 * Playbook "post-doctor-followup" — closes a season properly: files, lessons, and recovery in order.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the post-doctor-followup playbook. */
export const postDoctorFollowupConstants = {
  priority: 2,
  spoonCost: 0.31,
  cooldownMinutes: 818,
  maxPerDay: 3,
  autoRunnable: true,
} as const;

/** One executed step record. */
export interface PostDoctorFollowupStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface PostDoctorFollowupRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly PostDoctorFollowupStepRecord[];
  readonly succeeded: boolean;
}

/**
 * PostDoctorFollowupRunner — closes a season properly: files, lessons, and recovery in order
 */
export class PostDoctorFollowupRunner {
  readonly id = 'post-doctor-followup';
  private readonly journal: PostDoctorFollowupRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): PostDoctorFollowupRunLog {
    this.runs++;
    const records: PostDoctorFollowupStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 459, ok });
      succeeded = succeeded && ok;
    }
    const log: PostDoctorFollowupRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'post-doctor-followup',
      title: "Post Doctor Followup",
      description: "closes a season properly: files, lessons, and recovery in order",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: postDoctorFollowupConstants.priority,
      spoonCost: postDoctorFollowupConstants.spoonCost,
      autoRunnable: postDoctorFollowupConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: postDoctorFollowupConstants.maxPerDay,
      cooldownMinutes: postDoctorFollowupConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly PostDoctorFollowupRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const postDoctorFollowupPlaybook: Playbook = PostDoctorFollowupRunner.definition();
