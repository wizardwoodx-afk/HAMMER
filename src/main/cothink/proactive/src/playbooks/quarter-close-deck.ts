/**
 * Playbook: Quarter Close Deck
 *
 * Playbook "quarter-close-deck" — assembles the right artifacts and reminders for a known season.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the quarter-close-deck playbook. */
export const quarterCloseDeckConstants = {
  priority: 4,
  spoonCost: 0.73,
  cooldownMinutes: 1021,
  maxPerDay: 1,
  autoRunnable: true,
} as const;

/** One executed step record. */
export interface QuarterCloseDeckStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface QuarterCloseDeckRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly QuarterCloseDeckStepRecord[];
  readonly succeeded: boolean;
}

/**
 * QuarterCloseDeckRunner — assembles the right artifacts and reminders for a known season
 */
export class QuarterCloseDeckRunner {
  readonly id = 'quarter-close-deck';
  private readonly journal: QuarterCloseDeckRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): QuarterCloseDeckRunLog {
    this.runs++;
    const records: QuarterCloseDeckStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 464, ok });
      succeeded = succeeded && ok;
    }
    const log: QuarterCloseDeckRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'quarter-close-deck',
      title: "Quarter Close Deck",
      description: "assembles the right artifacts and reminders for a known season",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: quarterCloseDeckConstants.priority,
      spoonCost: quarterCloseDeckConstants.spoonCost,
      autoRunnable: quarterCloseDeckConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: quarterCloseDeckConstants.maxPerDay,
      cooldownMinutes: quarterCloseDeckConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly QuarterCloseDeckRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const quarterCloseDeckPlaybook: Playbook = QuarterCloseDeckRunner.definition();
