/**
 * Playbook: Book Open Plan
 *
 * Playbook "book-open-plan" — closes a season properly: files, lessons, and recovery in order.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the book-open-plan playbook. */
export const bookOpenPlanConstants = {
  priority: 2,
  spoonCost: 0.38,
  cooldownMinutes: 1315,
  maxPerDay: 2,
  autoRunnable: false,
} as const;

/** One executed step record. */
export interface BookOpenPlanStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface BookOpenPlanRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly BookOpenPlanStepRecord[];
  readonly succeeded: boolean;
}

/**
 * BookOpenPlanRunner — closes a season properly: files, lessons, and recovery in order
 */
export class BookOpenPlanRunner {
  readonly id = 'book-open-plan';
  private readonly journal: BookOpenPlanRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): BookOpenPlanRunLog {
    this.runs++;
    const records: BookOpenPlanStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 343, ok });
      succeeded = succeeded && ok;
    }
    const log: BookOpenPlanRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'book-open-plan',
      title: "Book Open Plan",
      description: "closes a season properly: files, lessons, and recovery in order",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: bookOpenPlanConstants.priority,
      spoonCost: bookOpenPlanConstants.spoonCost,
      autoRunnable: bookOpenPlanConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: bookOpenPlanConstants.maxPerDay,
      cooldownMinutes: bookOpenPlanConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly BookOpenPlanRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const bookOpenPlanPlaybook: Playbook = BookOpenPlanRunner.definition();
