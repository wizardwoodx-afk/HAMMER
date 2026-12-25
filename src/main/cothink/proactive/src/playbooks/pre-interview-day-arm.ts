/**
 * Playbook: Pre Interview Day Arm
 *
 * Playbook "pre-interview-day-arm" — assembles the right artifacts and reminders for a known season.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the pre-interview-day-arm playbook. */
export const preInterviewDayArmConstants = {
  priority: 4,
  spoonCost: 0.73,
  cooldownMinutes: 993,
  maxPerDay: 3,
  autoRunnable: false,
} as const;

/** One executed step record. */
export interface PreInterviewDayArmStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface PreInterviewDayArmRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly PreInterviewDayArmStepRecord[];
  readonly succeeded: boolean;
}

/**
 * PreInterviewDayArmRunner — assembles the right artifacts and reminders for a known season
 */
export class PreInterviewDayArmRunner {
  readonly id = 'pre-interview-day-arm';
  private readonly journal: PreInterviewDayArmRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): PreInterviewDayArmRunLog {
    this.runs++;
    const records: PreInterviewDayArmStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 243, ok });
      succeeded = succeeded && ok;
    }
    const log: PreInterviewDayArmRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'pre-interview-day-arm',
      title: "Pre Interview Day Arm",
      description: "assembles the right artifacts and reminders for a known season",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: preInterviewDayArmConstants.priority,
      spoonCost: preInterviewDayArmConstants.spoonCost,
      autoRunnable: preInterviewDayArmConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: preInterviewDayArmConstants.maxPerDay,
      cooldownMinutes: preInterviewDayArmConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly PreInterviewDayArmRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const preInterviewDayArmPlaybook: Playbook = PreInterviewDayArmRunner.definition();
