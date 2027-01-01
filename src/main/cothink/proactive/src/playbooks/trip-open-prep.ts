/**
 * Playbook: Trip Open Prep
 *
 * Playbook "trip-open-prep" — runs a structured decompression sequence after a high-stakes moment.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the trip-open-prep playbook. */
export const tripOpenPrepConstants = {
  priority: 5,
  spoonCost: 1,
  cooldownMinutes: 1377,
  maxPerDay: 1,
  autoRunnable: false,
} as const;

/** One executed step record. */
export interface TripOpenPrepStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface TripOpenPrepRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly TripOpenPrepStepRecord[];
  readonly succeeded: boolean;
}

/**
 * TripOpenPrepRunner — runs a structured decompression sequence after a high-stakes moment
 */
export class TripOpenPrepRunner {
  readonly id = 'trip-open-prep';
  private readonly journal: TripOpenPrepRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): TripOpenPrepRunLog {
    this.runs++;
    const records: TripOpenPrepStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 1091, ok });
      succeeded = succeeded && ok;
    }
    const log: TripOpenPrepRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'trip-open-prep',
      title: "Trip Open Prep",
      description: "runs a structured decompression sequence after a high-stakes moment",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: tripOpenPrepConstants.priority,
      spoonCost: tripOpenPrepConstants.spoonCost,
      autoRunnable: tripOpenPrepConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: tripOpenPrepConstants.maxPerDay,
      cooldownMinutes: tripOpenPrepConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly TripOpenPrepRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const tripOpenPrepPlaybook: Playbook = TripOpenPrepRunner.definition();
