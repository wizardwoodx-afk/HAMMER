/**
 * Playbook: Post Trip Recovery
 *
 * Playbook "post-trip-recovery" — runs a structured decompression sequence after a high-stakes moment.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the post-trip-recovery playbook. */
export const postTripRecoveryConstants = {
  priority: 3,
  spoonCost: 1.89,
  cooldownMinutes: 319,
  maxPerDay: 2,
  autoRunnable: false,
} as const;

/** One executed step record. */
export interface PostTripRecoveryStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface PostTripRecoveryRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly PostTripRecoveryStepRecord[];
  readonly succeeded: boolean;
}

/**
 * PostTripRecoveryRunner — runs a structured decompression sequence after a high-stakes moment
 */
export class PostTripRecoveryRunner {
  readonly id = 'post-trip-recovery';
  private readonly journal: PostTripRecoveryRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): PostTripRecoveryRunLog {
    this.runs++;
    const records: PostTripRecoveryStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 1329, ok });
      succeeded = succeeded && ok;
    }
    const log: PostTripRecoveryRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'post-trip-recovery',
      title: "Post Trip Recovery",
      description: "runs a structured decompression sequence after a high-stakes moment",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: postTripRecoveryConstants.priority,
      spoonCost: postTripRecoveryConstants.spoonCost,
      autoRunnable: postTripRecoveryConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: postTripRecoveryConstants.maxPerDay,
      cooldownMinutes: postTripRecoveryConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly PostTripRecoveryRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const postTripRecoveryPlaybook: Playbook = PostTripRecoveryRunner.definition();
