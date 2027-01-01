/**
 * Playbook: Post Deadline Recovery
 *
 * Playbook "post-deadline-recovery" — assembles the right artifacts and reminders for a known season.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the post-deadline-recovery playbook. */
export const postDeadlineRecoveryConstants = {
  priority: 3,
  spoonCost: 1.84,
  cooldownMinutes: 1114,
  maxPerDay: 3,
  autoRunnable: true,
} as const;

/** One executed step record. */
export interface PostDeadlineRecoveryStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface PostDeadlineRecoveryRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly PostDeadlineRecoveryStepRecord[];
  readonly succeeded: boolean;
}

/**
 * PostDeadlineRecoveryRunner — assembles the right artifacts and reminders for a known season
 */
export class PostDeadlineRecoveryRunner {
  readonly id = 'post-deadline-recovery';
  private readonly journal: PostDeadlineRecoveryRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): PostDeadlineRecoveryRunLog {
    this.runs++;
    const records: PostDeadlineRecoveryStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 1467, ok });
      succeeded = succeeded && ok;
    }
    const log: PostDeadlineRecoveryRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'post-deadline-recovery',
      title: "Post Deadline Recovery",
      description: "assembles the right artifacts and reminders for a known season",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: postDeadlineRecoveryConstants.priority,
      spoonCost: postDeadlineRecoveryConstants.spoonCost,
      autoRunnable: postDeadlineRecoveryConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: postDeadlineRecoveryConstants.maxPerDay,
      cooldownMinutes: postDeadlineRecoveryConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly PostDeadlineRecoveryRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const postDeadlineRecoveryPlaybook: Playbook = PostDeadlineRecoveryRunner.definition();
