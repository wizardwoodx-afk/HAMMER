/**
 * Playbook: Month Open Brief
 *
 * Playbook "month-open-brief" — assembles the right artifacts and reminders for a known season.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the month-open-brief playbook. */
export const monthOpenBriefConstants = {
  priority: 2,
  spoonCost: 1.25,
  cooldownMinutes: 1017,
  maxPerDay: 1,
  autoRunnable: false,
} as const;

/** One executed step record. */
export interface MonthOpenBriefStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface MonthOpenBriefRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly MonthOpenBriefStepRecord[];
  readonly succeeded: boolean;
}

/**
 * MonthOpenBriefRunner — assembles the right artifacts and reminders for a known season
 */
export class MonthOpenBriefRunner {
  readonly id = 'month-open-brief';
  private readonly journal: MonthOpenBriefRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): MonthOpenBriefRunLog {
    this.runs++;
    const records: MonthOpenBriefStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 1973, ok });
      succeeded = succeeded && ok;
    }
    const log: MonthOpenBriefRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'month-open-brief',
      title: "Month Open Brief",
      description: "assembles the right artifacts and reminders for a known season",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: monthOpenBriefConstants.priority,
      spoonCost: monthOpenBriefConstants.spoonCost,
      autoRunnable: monthOpenBriefConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: monthOpenBriefConstants.maxPerDay,
      cooldownMinutes: monthOpenBriefConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly MonthOpenBriefRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const monthOpenBriefPlaybook: Playbook = MonthOpenBriefRunner.definition();
