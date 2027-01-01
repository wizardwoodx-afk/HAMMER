/**
 * Playbook: Year Close Letter
 *
 * Playbook "year-close-letter" — runs a structured decompression sequence after a high-stakes moment.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the year-close-letter playbook. */
export const yearCloseLetterConstants = {
  priority: 2,
  spoonCost: 1.15,
  cooldownMinutes: 1274,
  maxPerDay: 1,
  autoRunnable: true,
} as const;

/** One executed step record. */
export interface YearCloseLetterStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface YearCloseLetterRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly YearCloseLetterStepRecord[];
  readonly succeeded: boolean;
}

/**
 * YearCloseLetterRunner — runs a structured decompression sequence after a high-stakes moment
 */
export class YearCloseLetterRunner {
  readonly id = 'year-close-letter';
  private readonly journal: YearCloseLetterRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): YearCloseLetterRunLog {
    this.runs++;
    const records: YearCloseLetterStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 1678, ok });
      succeeded = succeeded && ok;
    }
    const log: YearCloseLetterRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'year-close-letter',
      title: "Year Close Letter",
      description: "runs a structured decompression sequence after a high-stakes moment",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: yearCloseLetterConstants.priority,
      spoonCost: yearCloseLetterConstants.spoonCost,
      autoRunnable: yearCloseLetterConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: yearCloseLetterConstants.maxPerDay,
      cooldownMinutes: yearCloseLetterConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly YearCloseLetterRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const yearCloseLetterPlaybook: Playbook = YearCloseLetterRunner.definition();
