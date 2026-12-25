/**
 * Playbook: Day End Lite
 *
 * Playbook "day-end-lite" — closes a season properly: files, lessons, and recovery in order.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the day-end-lite playbook. */
export const dayEndLiteConstants = {
  priority: 3,
  spoonCost: 1.93,
  cooldownMinutes: 741,
  maxPerDay: 1,
  autoRunnable: true,
} as const;

/** One executed step record. */
export interface DayEndLiteStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface DayEndLiteRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly DayEndLiteStepRecord[];
  readonly succeeded: boolean;
}

/**
 * DayEndLiteRunner — closes a season properly: files, lessons, and recovery in order
 */
export class DayEndLiteRunner {
  readonly id = 'day-end-lite';
  private readonly journal: DayEndLiteRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): DayEndLiteRunLog {
    this.runs++;
    const records: DayEndLiteStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 1956, ok });
      succeeded = succeeded && ok;
    }
    const log: DayEndLiteRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'day-end-lite',
      title: "Day End Lite",
      description: "closes a season properly: files, lessons, and recovery in order",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: dayEndLiteConstants.priority,
      spoonCost: dayEndLiteConstants.spoonCost,
      autoRunnable: dayEndLiteConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: dayEndLiteConstants.maxPerDay,
      cooldownMinutes: dayEndLiteConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly DayEndLiteRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const dayEndLitePlaybook: Playbook = DayEndLiteRunner.definition();
