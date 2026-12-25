/**
 * Playbook: Pre Semester Arm
 *
 * Playbook "pre-semester-arm" — runs a focused preparation sequence before a predictable high-stakes moment.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the pre-semester-arm playbook. */
export const preSemesterArmConstants = {
  priority: 3,
  spoonCost: 0.8,
  cooldownMinutes: 1376,
  maxPerDay: 2,
  autoRunnable: true,
} as const;

/** One executed step record. */
export interface PreSemesterArmStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface PreSemesterArmRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly PreSemesterArmStepRecord[];
  readonly succeeded: boolean;
}

/**
 * PreSemesterArmRunner — runs a focused preparation sequence before a predictable high-stakes moment
 */
export class PreSemesterArmRunner {
  readonly id = 'pre-semester-arm';
  private readonly journal: PreSemesterArmRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): PreSemesterArmRunLog {
    this.runs++;
    const records: PreSemesterArmStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 1062, ok });
      succeeded = succeeded && ok;
    }
    const log: PreSemesterArmRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'pre-semester-arm',
      title: "Pre Semester Arm",
      description: "runs a focused preparation sequence before a predictable high-stakes moment",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: preSemesterArmConstants.priority,
      spoonCost: preSemesterArmConstants.spoonCost,
      autoRunnable: preSemesterArmConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: preSemesterArmConstants.maxPerDay,
      cooldownMinutes: preSemesterArmConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly PreSemesterArmRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const preSemesterArmPlaybook: Playbook = PreSemesterArmRunner.definition();
