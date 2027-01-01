/**
 * Playbook: Pre Moving Sale
 *
 * Playbook "pre-moving-sale" — assembles the right artifacts and reminders for a known season.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the pre-moving-sale playbook. */
export const preMovingSaleConstants = {
  priority: 3,
  spoonCost: 0.34,
  cooldownMinutes: 1374,
  maxPerDay: 1,
  autoRunnable: false,
} as const;

/** One executed step record. */
export interface PreMovingSaleStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface PreMovingSaleRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly PreMovingSaleStepRecord[];
  readonly succeeded: boolean;
}

/**
 * PreMovingSaleRunner — assembles the right artifacts and reminders for a known season
 */
export class PreMovingSaleRunner {
  readonly id = 'pre-moving-sale';
  private readonly journal: PreMovingSaleRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): PreMovingSaleRunLog {
    this.runs++;
    const records: PreMovingSaleStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 890, ok });
      succeeded = succeeded && ok;
    }
    const log: PreMovingSaleRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'pre-moving-sale',
      title: "Pre Moving Sale",
      description: "assembles the right artifacts and reminders for a known season",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: preMovingSaleConstants.priority,
      spoonCost: preMovingSaleConstants.spoonCost,
      autoRunnable: preMovingSaleConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: preMovingSaleConstants.maxPerDay,
      cooldownMinutes: preMovingSaleConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly PreMovingSaleRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const preMovingSalePlaybook: Playbook = PreMovingSaleRunner.definition();
