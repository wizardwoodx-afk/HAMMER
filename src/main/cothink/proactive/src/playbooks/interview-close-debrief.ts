/**
 * Playbook: Interview Close Debrief
 *
 * Playbook "interview-close-debrief" — audits a recurring cycle and hands the findings to the review queue.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the interview-close-debrief playbook. */
export const interviewCloseDebriefConstants = {
  priority: 3,
  spoonCost: 0.3,
  cooldownMinutes: 147,
  maxPerDay: 3,
  autoRunnable: false,
} as const;

/** One executed step record. */
export interface InterviewCloseDebriefStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface InterviewCloseDebriefRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly InterviewCloseDebriefStepRecord[];
  readonly succeeded: boolean;
}

/**
 * InterviewCloseDebriefRunner — audits a recurring cycle and hands the findings to the review queue
 */
export class InterviewCloseDebriefRunner {
  readonly id = 'interview-close-debrief';
  private readonly journal: InterviewCloseDebriefRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): InterviewCloseDebriefRunLog {
    this.runs++;
    const records: InterviewCloseDebriefStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 337, ok });
      succeeded = succeeded && ok;
    }
    const log: InterviewCloseDebriefRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'interview-close-debrief',
      title: "Interview Close Debrief",
      description: "audits a recurring cycle and hands the findings to the review queue",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: interviewCloseDebriefConstants.priority,
      spoonCost: interviewCloseDebriefConstants.spoonCost,
      autoRunnable: interviewCloseDebriefConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: interviewCloseDebriefConstants.maxPerDay,
      cooldownMinutes: interviewCloseDebriefConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly InterviewCloseDebriefRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const interviewCloseDebriefPlaybook: Playbook = InterviewCloseDebriefRunner.definition();
