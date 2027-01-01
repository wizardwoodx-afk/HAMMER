/**
 * Playbook: Quarter Open Deck
 *
 * Playbook "quarter-open-deck" — runs a focused preparation sequence before a predictable high-stakes moment.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the quarter-open-deck playbook. */
export const quarterOpenDeckConstants = {
  priority: 2,
  spoonCost: 1.02,
  cooldownMinutes: 171,
  maxPerDay: 3,
  autoRunnable: false,
} as const;

/** One executed step record. */
export interface QuarterOpenDeckStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface QuarterOpenDeckRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly QuarterOpenDeckStepRecord[];
  readonly succeeded: boolean;
}

/**
 * QuarterOpenDeckRunner — runs a focused preparation sequence before a predictable high-stakes moment
 */
export class QuarterOpenDeckRunner {
  readonly id = 'quarter-open-deck';
  private readonly journal: QuarterOpenDeckRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): QuarterOpenDeckRunLog {
    this.runs++;
    const records: QuarterOpenDeckStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 1945, ok });
      succeeded = succeeded && ok;
    }
    const log: QuarterOpenDeckRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'quarter-open-deck',
      title: "Quarter Open Deck",
      description: "runs a focused preparation sequence before a predictable high-stakes moment",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: quarterOpenDeckConstants.priority,
      spoonCost: quarterOpenDeckConstants.spoonCost,
      autoRunnable: quarterOpenDeckConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: quarterOpenDeckConstants.maxPerDay,
      cooldownMinutes: quarterOpenDeckConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly QuarterOpenDeckRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const quarterOpenDeckPlaybook: Playbook = QuarterOpenDeckRunner.definition();
