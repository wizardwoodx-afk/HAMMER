/**
 * Playbook: Pre Exam Week Arm
 *
 * Playbook "pre-exam-week-arm" — assembles the right artifacts and reminders for a known season.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the pre-exam-week-arm playbook. */
export const preExamWeekArmConstants = {
  priority: 4,
  spoonCost: 1.7,
  cooldownMinutes: 357,
  maxPerDay: 1,
  autoRunnable: false,
} as const;

/** One executed step record. */
export interface PreExamWeekArmStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface PreExamWeekArmRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly PreExamWeekArmStepRecord[];
  readonly succeeded: boolean;
}

/**
 * PreExamWeekArmRunner — assembles the right artifacts and reminders for a known season
 */
export class PreExamWeekArmRunner {
  readonly id = 'pre-exam-week-arm';
  private readonly journal: PreExamWeekArmRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): PreExamWeekArmRunLog {
    this.runs++;
    const records: PreExamWeekArmStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 1458, ok });
      succeeded = succeeded && ok;
    }
    const log: PreExamWeekArmRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'pre-exam-week-arm',
      title: "Pre Exam Week Arm",
      description: "assembles the right artifacts and reminders for a known season",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: preExamWeekArmConstants.priority,
      spoonCost: preExamWeekArmConstants.spoonCost,
      autoRunnable: preExamWeekArmConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: preExamWeekArmConstants.maxPerDay,
      cooldownMinutes: preExamWeekArmConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly PreExamWeekArmRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const preExamWeekArmPlaybook: Playbook = PreExamWeekArmRunner.definition();
