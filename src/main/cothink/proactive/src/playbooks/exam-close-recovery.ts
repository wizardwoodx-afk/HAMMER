/**
 * Playbook: Exam Close Recovery
 *
 * Playbook "exam-close-recovery" — audits a recurring cycle and hands the findings to the review queue.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the exam-close-recovery playbook. */
export const examCloseRecoveryConstants = {
  priority: 5,
  spoonCost: 1.49,
  cooldownMinutes: 695,
  maxPerDay: 1,
  autoRunnable: true,
} as const;

/** One executed step record. */
export interface ExamCloseRecoveryStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface ExamCloseRecoveryRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly ExamCloseRecoveryStepRecord[];
  readonly succeeded: boolean;
}

/**
 * ExamCloseRecoveryRunner — audits a recurring cycle and hands the findings to the review queue
 */
export class ExamCloseRecoveryRunner {
  readonly id = 'exam-close-recovery';
  private readonly journal: ExamCloseRecoveryRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): ExamCloseRecoveryRunLog {
    this.runs++;
    const records: ExamCloseRecoveryStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 1317, ok });
      succeeded = succeeded && ok;
    }
    const log: ExamCloseRecoveryRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'exam-close-recovery',
      title: "Exam Close Recovery",
      description: "audits a recurring cycle and hands the findings to the review queue",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: examCloseRecoveryConstants.priority,
      spoonCost: examCloseRecoveryConstants.spoonCost,
      autoRunnable: examCloseRecoveryConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: examCloseRecoveryConstants.maxPerDay,
      cooldownMinutes: examCloseRecoveryConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly ExamCloseRecoveryRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const examCloseRecoveryPlaybook: Playbook = ExamCloseRecoveryRunner.definition();
