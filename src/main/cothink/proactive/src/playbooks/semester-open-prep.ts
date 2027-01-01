/**
 * Playbook: Semester Open Prep
 *
 * Playbook "semester-open-prep" — runs a focused preparation sequence before a predictable high-stakes moment.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the semester-open-prep playbook. */
export const semesterOpenPrepConstants = {
  priority: 3,
  spoonCost: 1.6,
  cooldownMinutes: 1147,
  maxPerDay: 2,
  autoRunnable: true,
} as const;

/** One executed step record. */
export interface SemesterOpenPrepStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface SemesterOpenPrepRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly SemesterOpenPrepStepRecord[];
  readonly succeeded: boolean;
}

/**
 * SemesterOpenPrepRunner — runs a focused preparation sequence before a predictable high-stakes moment
 */
export class SemesterOpenPrepRunner {
  readonly id = 'semester-open-prep';
  private readonly journal: SemesterOpenPrepRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): SemesterOpenPrepRunLog {
    this.runs++;
    const records: SemesterOpenPrepStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 1070, ok });
      succeeded = succeeded && ok;
    }
    const log: SemesterOpenPrepRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'semester-open-prep',
      title: "Semester Open Prep",
      description: "runs a focused preparation sequence before a predictable high-stakes moment",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: semesterOpenPrepConstants.priority,
      spoonCost: semesterOpenPrepConstants.spoonCost,
      autoRunnable: semesterOpenPrepConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: semesterOpenPrepConstants.maxPerDay,
      cooldownMinutes: semesterOpenPrepConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly SemesterOpenPrepRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const semesterOpenPrepPlaybook: Playbook = SemesterOpenPrepRunner.definition();
