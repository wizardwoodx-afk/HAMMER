/**
 * Playbook: Book Close Notes
 *
 * Playbook "book-close-notes" — rebuilds momentum after a disruption with one guaranteed win.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the book-close-notes playbook. */
export const bookCloseNotesConstants = {
  priority: 1,
  spoonCost: 1.8,
  cooldownMinutes: 1256,
  maxPerDay: 1,
  autoRunnable: false,
} as const;

/** One executed step record. */
export interface BookCloseNotesStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface BookCloseNotesRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly BookCloseNotesStepRecord[];
  readonly succeeded: boolean;
}

/**
 * BookCloseNotesRunner — rebuilds momentum after a disruption with one guaranteed win
 */
export class BookCloseNotesRunner {
  readonly id = 'book-close-notes';
  private readonly journal: BookCloseNotesRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): BookCloseNotesRunLog {
    this.runs++;
    const records: BookCloseNotesStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 482, ok });
      succeeded = succeeded && ok;
    }
    const log: BookCloseNotesRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'book-close-notes',
      title: "Book Close Notes",
      description: "rebuilds momentum after a disruption with one guaranteed win",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: bookCloseNotesConstants.priority,
      spoonCost: bookCloseNotesConstants.spoonCost,
      autoRunnable: bookCloseNotesConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: bookCloseNotesConstants.maxPerDay,
      cooldownMinutes: bookCloseNotesConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly BookCloseNotesRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const bookCloseNotesPlaybook: Playbook = BookCloseNotesRunner.definition();
