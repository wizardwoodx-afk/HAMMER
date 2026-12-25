/**
 * Playbook: Exam Open Countdown
 *
 * Playbook "exam-open-countdown" — protects a transition day from being scheduled like a normal day.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the exam-open-countdown playbook. */
export const examOpenCountdownConstants = {
  priority: 2,
  spoonCost: 0.85,
  cooldownMinutes: 1203,
  maxPerDay: 2,
  autoRunnable: false,
} as const;

/** One executed step record. */
export interface ExamOpenCountdownStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface ExamOpenCountdownRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly ExamOpenCountdownStepRecord[];
  readonly succeeded: boolean;
}

/**
 * ExamOpenCountdownRunner — protects a transition day from being scheduled like a normal day
 */
export class ExamOpenCountdownRunner {
  readonly id = 'exam-open-countdown';
  private readonly journal: ExamOpenCountdownRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): ExamOpenCountdownRunLog {
    this.runs++;
    const records: ExamOpenCountdownStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 1039, ok });
      succeeded = succeeded && ok;
    }
    const log: ExamOpenCountdownRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'exam-open-countdown',
      title: "Exam Open Countdown",
      description: "protects a transition day from being scheduled like a normal day",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: examOpenCountdownConstants.priority,
      spoonCost: examOpenCountdownConstants.spoonCost,
      autoRunnable: examOpenCountdownConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: examOpenCountdownConstants.maxPerDay,
      cooldownMinutes: examOpenCountdownConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly ExamOpenCountdownRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const examOpenCountdownPlaybook: Playbook = ExamOpenCountdownRunner.definition();
