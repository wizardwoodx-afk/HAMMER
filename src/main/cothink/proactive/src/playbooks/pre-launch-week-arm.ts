/**
 * Playbook: Pre Launch Week Arm
 *
 * Playbook "pre-launch-week-arm" — assembles the right artifacts and reminders for a known season.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the pre-launch-week-arm playbook. */
export const preLaunchWeekArmConstants = {
  priority: 2,
  spoonCost: 1.74,
  cooldownMinutes: 773,
  maxPerDay: 1,
  autoRunnable: false,
} as const;

/** One executed step record. */
export interface PreLaunchWeekArmStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface PreLaunchWeekArmRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly PreLaunchWeekArmStepRecord[];
  readonly succeeded: boolean;
}

/**
 * PreLaunchWeekArmRunner — assembles the right artifacts and reminders for a known season
 */
export class PreLaunchWeekArmRunner {
  readonly id = 'pre-launch-week-arm';
  private readonly journal: PreLaunchWeekArmRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): PreLaunchWeekArmRunLog {
    this.runs++;
    const records: PreLaunchWeekArmStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 201, ok });
      succeeded = succeeded && ok;
    }
    const log: PreLaunchWeekArmRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'pre-launch-week-arm',
      title: "Pre Launch Week Arm",
      description: "assembles the right artifacts and reminders for a known season",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: preLaunchWeekArmConstants.priority,
      spoonCost: preLaunchWeekArmConstants.spoonCost,
      autoRunnable: preLaunchWeekArmConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: preLaunchWeekArmConstants.maxPerDay,
      cooldownMinutes: preLaunchWeekArmConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly PreLaunchWeekArmRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const preLaunchWeekArmPlaybook: Playbook = PreLaunchWeekArmRunner.definition();
