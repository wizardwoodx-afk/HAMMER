/**
 * Playbook: Year Open Letter
 *
 * Playbook "year-open-letter" — audits a recurring cycle and hands the findings to the review queue.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the year-open-letter playbook. */
export const yearOpenLetterConstants = {
  priority: 2,
  spoonCost: 0.97,
  cooldownMinutes: 164,
  maxPerDay: 1,
  autoRunnable: true,
} as const;

/** One executed step record. */
export interface YearOpenLetterStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface YearOpenLetterRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly YearOpenLetterStepRecord[];
  readonly succeeded: boolean;
}

/**
 * YearOpenLetterRunner — audits a recurring cycle and hands the findings to the review queue
 */
export class YearOpenLetterRunner {
  readonly id = 'year-open-letter';
  private readonly journal: YearOpenLetterRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): YearOpenLetterRunLog {
    this.runs++;
    const records: YearOpenLetterStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 986, ok });
      succeeded = succeeded && ok;
    }
    const log: YearOpenLetterRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'year-open-letter',
      title: "Year Open Letter",
      description: "audits a recurring cycle and hands the findings to the review queue",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: yearOpenLetterConstants.priority,
      spoonCost: yearOpenLetterConstants.spoonCost,
      autoRunnable: yearOpenLetterConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: yearOpenLetterConstants.maxPerDay,
      cooldownMinutes: yearOpenLetterConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly YearOpenLetterRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const yearOpenLetterPlaybook: Playbook = YearOpenLetterRunner.definition();
