/**
 * Playbook: Trip Close File
 *
 * Playbook "trip-close-file" — audits a recurring cycle and hands the findings to the review queue.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the trip-close-file playbook. */
export const tripCloseFileConstants = {
  priority: 4,
  spoonCost: 1.85,
  cooldownMinutes: 1180,
  maxPerDay: 3,
  autoRunnable: true,
} as const;

/** One executed step record. */
export interface TripCloseFileStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface TripCloseFileRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly TripCloseFileStepRecord[];
  readonly succeeded: boolean;
}

/**
 * TripCloseFileRunner — audits a recurring cycle and hands the findings to the review queue
 */
export class TripCloseFileRunner {
  readonly id = 'trip-close-file';
  private readonly journal: TripCloseFileRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): TripCloseFileRunLog {
    this.runs++;
    const records: TripCloseFileStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 625, ok });
      succeeded = succeeded && ok;
    }
    const log: TripCloseFileRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'trip-close-file',
      title: "Trip Close File",
      description: "audits a recurring cycle and hands the findings to the review queue",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: tripCloseFileConstants.priority,
      spoonCost: tripCloseFileConstants.spoonCost,
      autoRunnable: tripCloseFileConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: tripCloseFileConstants.maxPerDay,
      cooldownMinutes: tripCloseFileConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly TripCloseFileRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const tripCloseFilePlaybook: Playbook = TripCloseFileRunner.definition();
