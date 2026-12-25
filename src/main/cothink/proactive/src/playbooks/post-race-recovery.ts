/**
 * Playbook: Post Race Recovery
 *
 * Playbook "post-race-recovery" — runs a structured decompression sequence after a high-stakes moment.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the post-race-recovery playbook. */
export const postRaceRecoveryConstants = {
  priority: 5,
  spoonCost: 0.68,
  cooldownMinutes: 183,
  maxPerDay: 1,
  autoRunnable: true,
} as const;

/** One executed step record. */
export interface PostRaceRecoveryStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface PostRaceRecoveryRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly PostRaceRecoveryStepRecord[];
  readonly succeeded: boolean;
}

/**
 * PostRaceRecoveryRunner — runs a structured decompression sequence after a high-stakes moment
 */
export class PostRaceRecoveryRunner {
  readonly id = 'post-race-recovery';
  private readonly journal: PostRaceRecoveryRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): PostRaceRecoveryRunLog {
    this.runs++;
    const records: PostRaceRecoveryStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 1098, ok });
      succeeded = succeeded && ok;
    }
    const log: PostRaceRecoveryRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'post-race-recovery',
      title: "Post Race Recovery",
      description: "runs a structured decompression sequence after a high-stakes moment",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: postRaceRecoveryConstants.priority,
      spoonCost: postRaceRecoveryConstants.spoonCost,
      autoRunnable: postRaceRecoveryConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: postRaceRecoveryConstants.maxPerDay,
      cooldownMinutes: postRaceRecoveryConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly PostRaceRecoveryRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const postRaceRecoveryPlaybook: Playbook = PostRaceRecoveryRunner.definition();
