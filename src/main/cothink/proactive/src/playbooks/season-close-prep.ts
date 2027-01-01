/**
 * Playbook: Season Close Prep
 *
 * Playbook "season-close-prep" — runs a focused preparation sequence before a predictable high-stakes moment.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the season-close-prep playbook. */
export const seasonClosePrepConstants = {
  priority: 1,
  spoonCost: 1,
  cooldownMinutes: 1230,
  maxPerDay: 2,
  autoRunnable: true,
} as const;

/** One executed step record. */
export interface SeasonClosePrepStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface SeasonClosePrepRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly SeasonClosePrepStepRecord[];
  readonly succeeded: boolean;
}

/**
 * SeasonClosePrepRunner — runs a focused preparation sequence before a predictable high-stakes moment
 */
export class SeasonClosePrepRunner {
  readonly id = 'season-close-prep';
  private readonly journal: SeasonClosePrepRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): SeasonClosePrepRunLog {
    this.runs++;
    const records: SeasonClosePrepStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 200, ok });
      succeeded = succeeded && ok;
    }
    const log: SeasonClosePrepRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'season-close-prep',
      title: "Season Close Prep",
      description: "runs a focused preparation sequence before a predictable high-stakes moment",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: seasonClosePrepConstants.priority,
      spoonCost: seasonClosePrepConstants.spoonCost,
      autoRunnable: seasonClosePrepConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: seasonClosePrepConstants.maxPerDay,
      cooldownMinutes: seasonClosePrepConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly SeasonClosePrepRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const seasonClosePrepPlaybook: Playbook = SeasonClosePrepRunner.definition();
