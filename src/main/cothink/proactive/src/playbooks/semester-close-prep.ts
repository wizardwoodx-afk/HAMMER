/**
 * Playbook: Semester Close Prep
 *
 * Playbook "semester-close-prep" — protects a transition day from being scheduled like a normal day.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the semester-close-prep playbook. */
export const semesterClosePrepConstants = {
  priority: 4,
  spoonCost: 1.25,
  cooldownMinutes: 620,
  maxPerDay: 3,
  autoRunnable: false,
} as const;

/** One executed step record. */
export interface SemesterClosePrepStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface SemesterClosePrepRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly SemesterClosePrepStepRecord[];
  readonly succeeded: boolean;
}

/**
 * SemesterClosePrepRunner — protects a transition day from being scheduled like a normal day
 */
export class SemesterClosePrepRunner {
  readonly id = 'semester-close-prep';
  private readonly journal: SemesterClosePrepRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): SemesterClosePrepRunLog {
    this.runs++;
    const records: SemesterClosePrepStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 400, ok });
      succeeded = succeeded && ok;
    }
    const log: SemesterClosePrepRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'semester-close-prep',
      title: "Semester Close Prep",
      description: "protects a transition day from being scheduled like a normal day",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: semesterClosePrepConstants.priority,
      spoonCost: semesterClosePrepConstants.spoonCost,
      autoRunnable: semesterClosePrepConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: semesterClosePrepConstants.maxPerDay,
      cooldownMinutes: semesterClosePrepConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly SemesterClosePrepRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const semesterClosePrepPlaybook: Playbook = SemesterClosePrepRunner.definition();
