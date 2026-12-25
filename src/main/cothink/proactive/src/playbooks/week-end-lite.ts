/**
 * Playbook: Week End Lite
 *
 * Playbook "week-end-lite" — assembles the right artifacts and reminders for a known season.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the week-end-lite playbook. */
export const weekEndLiteConstants = {
  priority: 2,
  spoonCost: 1.42,
  cooldownMinutes: 170,
  maxPerDay: 3,
  autoRunnable: false,
} as const;

/** One executed step record. */
export interface WeekEndLiteStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface WeekEndLiteRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly WeekEndLiteStepRecord[];
  readonly succeeded: boolean;
}

/**
 * WeekEndLiteRunner — assembles the right artifacts and reminders for a known season
 */
export class WeekEndLiteRunner {
  readonly id = 'week-end-lite';
  private readonly journal: WeekEndLiteRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): WeekEndLiteRunLog {
    this.runs++;
    const records: WeekEndLiteStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 738, ok });
      succeeded = succeeded && ok;
    }
    const log: WeekEndLiteRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'week-end-lite',
      title: "Week End Lite",
      description: "assembles the right artifacts and reminders for a known season",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: weekEndLiteConstants.priority,
      spoonCost: weekEndLiteConstants.spoonCost,
      autoRunnable: weekEndLiteConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: weekEndLiteConstants.maxPerDay,
      cooldownMinutes: weekEndLiteConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly WeekEndLiteRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const weekEndLitePlaybook: Playbook = WeekEndLiteRunner.definition();
