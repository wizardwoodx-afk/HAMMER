/**
 * Playbook: Pre Review Season Arm
 *
 * Playbook "pre-review-season-arm" — audits a recurring cycle and hands the findings to the review queue.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the pre-review-season-arm playbook. */
export const preReviewSeasonArmConstants = {
  priority: 2,
  spoonCost: 0.47,
  cooldownMinutes: 329,
  maxPerDay: 1,
  autoRunnable: true,
} as const;

/** One executed step record. */
export interface PreReviewSeasonArmStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface PreReviewSeasonArmRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly PreReviewSeasonArmStepRecord[];
  readonly succeeded: boolean;
}

/**
 * PreReviewSeasonArmRunner — audits a recurring cycle and hands the findings to the review queue
 */
export class PreReviewSeasonArmRunner {
  readonly id = 'pre-review-season-arm';
  private readonly journal: PreReviewSeasonArmRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): PreReviewSeasonArmRunLog {
    this.runs++;
    const records: PreReviewSeasonArmStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 1757, ok });
      succeeded = succeeded && ok;
    }
    const log: PreReviewSeasonArmRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'pre-review-season-arm',
      title: "Pre Review Season Arm",
      description: "audits a recurring cycle and hands the findings to the review queue",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: preReviewSeasonArmConstants.priority,
      spoonCost: preReviewSeasonArmConstants.spoonCost,
      autoRunnable: preReviewSeasonArmConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: preReviewSeasonArmConstants.maxPerDay,
      cooldownMinutes: preReviewSeasonArmConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly PreReviewSeasonArmRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const preReviewSeasonArmPlaybook: Playbook = PreReviewSeasonArmRunner.definition();
