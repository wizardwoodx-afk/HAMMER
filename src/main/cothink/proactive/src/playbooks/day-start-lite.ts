/**
 * Playbook: Day Start Lite
 *
 * Playbook "day-start-lite" — rebuilds momentum after a disruption with one guaranteed win.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the day-start-lite playbook. */
export const dayStartLiteConstants = {
  priority: 3,
  spoonCost: 1.54,
  cooldownMinutes: 307,
  maxPerDay: 3,
  autoRunnable: false,
} as const;

/** One executed step record. */
export interface DayStartLiteStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface DayStartLiteRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly DayStartLiteStepRecord[];
  readonly succeeded: boolean;
}

/**
 * DayStartLiteRunner — rebuilds momentum after a disruption with one guaranteed win
 */
export class DayStartLiteRunner {
  readonly id = 'day-start-lite';
  private readonly journal: DayStartLiteRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): DayStartLiteRunLog {
    this.runs++;
    const records: DayStartLiteStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 1284, ok });
      succeeded = succeeded && ok;
    }
    const log: DayStartLiteRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'day-start-lite',
      title: "Day Start Lite",
      description: "rebuilds momentum after a disruption with one guaranteed win",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: dayStartLiteConstants.priority,
      spoonCost: dayStartLiteConstants.spoonCost,
      autoRunnable: dayStartLiteConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: dayStartLiteConstants.maxPerDay,
      cooldownMinutes: dayStartLiteConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly DayStartLiteRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const dayStartLitePlaybook: Playbook = DayStartLiteRunner.definition();
