/**
 * Playbook: Interview Open Prep
 *
 * Playbook "interview-open-prep" — audits a recurring cycle and hands the findings to the review queue.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the interview-open-prep playbook. */
export const interviewOpenPrepConstants = {
  priority: 2,
  spoonCost: 1.77,
  cooldownMinutes: 769,
  maxPerDay: 1,
  autoRunnable: false,
} as const;

/** One executed step record. */
export interface InterviewOpenPrepStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface InterviewOpenPrepRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly InterviewOpenPrepStepRecord[];
  readonly succeeded: boolean;
}

/**
 * InterviewOpenPrepRunner — audits a recurring cycle and hands the findings to the review queue
 */
export class InterviewOpenPrepRunner {
  readonly id = 'interview-open-prep';
  private readonly journal: InterviewOpenPrepRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): InterviewOpenPrepRunLog {
    this.runs++;
    const records: InterviewOpenPrepStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 852, ok });
      succeeded = succeeded && ok;
    }
    const log: InterviewOpenPrepRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'interview-open-prep',
      title: "Interview Open Prep",
      description: "audits a recurring cycle and hands the findings to the review queue",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: interviewOpenPrepConstants.priority,
      spoonCost: interviewOpenPrepConstants.spoonCost,
      autoRunnable: interviewOpenPrepConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: interviewOpenPrepConstants.maxPerDay,
      cooldownMinutes: interviewOpenPrepConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly InterviewOpenPrepRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const interviewOpenPrepPlaybook: Playbook = InterviewOpenPrepRunner.definition();
