/**
 * Playbook: Moving Open Prep
 *
 * Playbook "moving-open-prep" — audits a recurring cycle and hands the findings to the review queue.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the moving-open-prep playbook. */
export const movingOpenPrepConstants = {
  priority: 4,
  spoonCost: 0.35,
  cooldownMinutes: 449,
  maxPerDay: 3,
  autoRunnable: false,
} as const;

/** One executed step record. */
export interface MovingOpenPrepStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface MovingOpenPrepRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly MovingOpenPrepStepRecord[];
  readonly succeeded: boolean;
}

/**
 * MovingOpenPrepRunner — audits a recurring cycle and hands the findings to the review queue
 */
export class MovingOpenPrepRunner {
  readonly id = 'moving-open-prep';
  private readonly journal: MovingOpenPrepRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): MovingOpenPrepRunLog {
    this.runs++;
    const records: MovingOpenPrepStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 607, ok });
      succeeded = succeeded && ok;
    }
    const log: MovingOpenPrepRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'moving-open-prep',
      title: "Moving Open Prep",
      description: "audits a recurring cycle and hands the findings to the review queue",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: movingOpenPrepConstants.priority,
      spoonCost: movingOpenPrepConstants.spoonCost,
      autoRunnable: movingOpenPrepConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: movingOpenPrepConstants.maxPerDay,
      cooldownMinutes: movingOpenPrepConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly MovingOpenPrepRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const movingOpenPrepPlaybook: Playbook = MovingOpenPrepRunner.definition();
