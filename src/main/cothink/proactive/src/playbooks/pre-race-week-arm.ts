/**
 * Playbook: Pre Race Week Arm
 *
 * Playbook "pre-race-week-arm" — audits a recurring cycle and hands the findings to the review queue.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the pre-race-week-arm playbook. */
export const preRaceWeekArmConstants = {
  priority: 4,
  spoonCost: 1.9,
  cooldownMinutes: 609,
  maxPerDay: 3,
  autoRunnable: true,
} as const;

/** One executed step record. */
export interface PreRaceWeekArmStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface PreRaceWeekArmRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly PreRaceWeekArmStepRecord[];
  readonly succeeded: boolean;
}

/**
 * PreRaceWeekArmRunner — audits a recurring cycle and hands the findings to the review queue
 */
export class PreRaceWeekArmRunner {
  readonly id = 'pre-race-week-arm';
  private readonly journal: PreRaceWeekArmRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): PreRaceWeekArmRunLog {
    this.runs++;
    const records: PreRaceWeekArmStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 1665, ok });
      succeeded = succeeded && ok;
    }
    const log: PreRaceWeekArmRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'pre-race-week-arm',
      title: "Pre Race Week Arm",
      description: "audits a recurring cycle and hands the findings to the review queue",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: preRaceWeekArmConstants.priority,
      spoonCost: preRaceWeekArmConstants.spoonCost,
      autoRunnable: preRaceWeekArmConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: preRaceWeekArmConstants.maxPerDay,
      cooldownMinutes: preRaceWeekArmConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly PreRaceWeekArmRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const preRaceWeekArmPlaybook: Playbook = PreRaceWeekArmRunner.definition();
