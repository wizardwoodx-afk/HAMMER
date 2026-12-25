/**
 * Playbook: Moving Close Setup
 *
 * Playbook "moving-close-setup" — runs a structured decompression sequence after a high-stakes moment.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the moving-close-setup playbook. */
export const movingCloseSetupConstants = {
  priority: 4,
  spoonCost: 0.53,
  cooldownMinutes: 558,
  maxPerDay: 1,
  autoRunnable: true,
} as const;

/** One executed step record. */
export interface MovingCloseSetupStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface MovingCloseSetupRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly MovingCloseSetupStepRecord[];
  readonly succeeded: boolean;
}

/**
 * MovingCloseSetupRunner — runs a structured decompression sequence after a high-stakes moment
 */
export class MovingCloseSetupRunner {
  readonly id = 'moving-close-setup';
  private readonly journal: MovingCloseSetupRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): MovingCloseSetupRunLog {
    this.runs++;
    const records: MovingCloseSetupStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 1994, ok });
      succeeded = succeeded && ok;
    }
    const log: MovingCloseSetupRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'moving-close-setup',
      title: "Moving Close Setup",
      description: "runs a structured decompression sequence after a high-stakes moment",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: movingCloseSetupConstants.priority,
      spoonCost: movingCloseSetupConstants.spoonCost,
      autoRunnable: movingCloseSetupConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: movingCloseSetupConstants.maxPerDay,
      cooldownMinutes: movingCloseSetupConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly MovingCloseSetupRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const movingCloseSetupPlaybook: Playbook = MovingCloseSetupRunner.definition();
