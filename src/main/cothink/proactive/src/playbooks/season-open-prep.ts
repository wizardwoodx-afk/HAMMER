/**
 * Playbook: Season Open Prep
 *
 * Playbook "season-open-prep" — rebuilds momentum after a disruption with one guaranteed win.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the season-open-prep playbook. */
export const seasonOpenPrepConstants = {
  priority: 5,
  spoonCost: 1.13,
  cooldownMinutes: 885,
  maxPerDay: 2,
  autoRunnable: false,
} as const;

/** One executed step record. */
export interface SeasonOpenPrepStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface SeasonOpenPrepRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly SeasonOpenPrepStepRecord[];
  readonly succeeded: boolean;
}

/**
 * SeasonOpenPrepRunner — rebuilds momentum after a disruption with one guaranteed win
 */
export class SeasonOpenPrepRunner {
  readonly id = 'season-open-prep';
  private readonly journal: SeasonOpenPrepRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): SeasonOpenPrepRunLog {
    this.runs++;
    const records: SeasonOpenPrepStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 347, ok });
      succeeded = succeeded && ok;
    }
    const log: SeasonOpenPrepRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'season-open-prep',
      title: "Season Open Prep",
      description: "rebuilds momentum after a disruption with one guaranteed win",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: seasonOpenPrepConstants.priority,
      spoonCost: seasonOpenPrepConstants.spoonCost,
      autoRunnable: seasonOpenPrepConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: seasonOpenPrepConstants.maxPerDay,
      cooldownMinutes: seasonOpenPrepConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly SeasonOpenPrepRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const seasonOpenPrepPlaybook: Playbook = SeasonOpenPrepRunner.definition();
