/**
 * Playbook: Week Start Lite
 *
 * Playbook "week-start-lite" — closes a season properly: files, lessons, and recovery in order.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the week-start-lite playbook. */
export const weekStartLiteConstants = {
  priority: 5,
  spoonCost: 1.43,
  cooldownMinutes: 522,
  maxPerDay: 3,
  autoRunnable: true,
} as const;

/** One executed step record. */
export interface WeekStartLiteStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface WeekStartLiteRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly WeekStartLiteStepRecord[];
  readonly succeeded: boolean;
}

/**
 * WeekStartLiteRunner — closes a season properly: files, lessons, and recovery in order
 */
export class WeekStartLiteRunner {
  readonly id = 'week-start-lite';
  private readonly journal: WeekStartLiteRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): WeekStartLiteRunLog {
    this.runs++;
    const records: WeekStartLiteStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 291, ok });
      succeeded = succeeded && ok;
    }
    const log: WeekStartLiteRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'week-start-lite',
      title: "Week Start Lite",
      description: "closes a season properly: files, lessons, and recovery in order",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: weekStartLiteConstants.priority,
      spoonCost: weekStartLiteConstants.spoonCost,
      autoRunnable: weekStartLiteConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: weekStartLiteConstants.maxPerDay,
      cooldownMinutes: weekStartLiteConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly WeekStartLiteRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const weekStartLitePlaybook: Playbook = WeekStartLiteRunner.definition();
