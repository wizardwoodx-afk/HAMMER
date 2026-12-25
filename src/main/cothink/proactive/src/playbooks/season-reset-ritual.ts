/**
 * Playbook: Season Reset Ritual
 *
 * Playbook "season-reset-ritual" — closes a season properly: files, lessons, and recovery in order.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the season-reset-ritual playbook. */
export const seasonResetRitualConstants = {
  priority: 2,
  spoonCost: 1.6,
  cooldownMinutes: 669,
  maxPerDay: 2,
  autoRunnable: true,
} as const;

/** One executed step record. */
export interface SeasonResetRitualStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface SeasonResetRitualRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly SeasonResetRitualStepRecord[];
  readonly succeeded: boolean;
}

/**
 * SeasonResetRitualRunner — closes a season properly: files, lessons, and recovery in order
 */
export class SeasonResetRitualRunner {
  readonly id = 'season-reset-ritual';
  private readonly journal: SeasonResetRitualRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): SeasonResetRitualRunLog {
    this.runs++;
    const records: SeasonResetRitualStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 1671, ok });
      succeeded = succeeded && ok;
    }
    const log: SeasonResetRitualRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'season-reset-ritual',
      title: "Season Reset Ritual",
      description: "closes a season properly: files, lessons, and recovery in order",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: seasonResetRitualConstants.priority,
      spoonCost: seasonResetRitualConstants.spoonCost,
      autoRunnable: seasonResetRitualConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: seasonResetRitualConstants.maxPerDay,
      cooldownMinutes: seasonResetRitualConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly SeasonResetRitualRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const seasonResetRitualPlaybook: Playbook = SeasonResetRitualRunner.definition();
