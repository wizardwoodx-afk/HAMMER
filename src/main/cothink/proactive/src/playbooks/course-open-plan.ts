/**
 * Playbook: Course Open Plan
 *
 * Playbook "course-open-plan" — audits a recurring cycle and hands the findings to the review queue.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the course-open-plan playbook. */
export const courseOpenPlanConstants = {
  priority: 2,
  spoonCost: 0.31,
  cooldownMinutes: 729,
  maxPerDay: 2,
  autoRunnable: false,
} as const;

/** One executed step record. */
export interface CourseOpenPlanStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface CourseOpenPlanRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly CourseOpenPlanStepRecord[];
  readonly succeeded: boolean;
}

/**
 * CourseOpenPlanRunner — audits a recurring cycle and hands the findings to the review queue
 */
export class CourseOpenPlanRunner {
  readonly id = 'course-open-plan';
  private readonly journal: CourseOpenPlanRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): CourseOpenPlanRunLog {
    this.runs++;
    const records: CourseOpenPlanStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 1277, ok });
      succeeded = succeeded && ok;
    }
    const log: CourseOpenPlanRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'course-open-plan',
      title: "Course Open Plan",
      description: "audits a recurring cycle and hands the findings to the review queue",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: courseOpenPlanConstants.priority,
      spoonCost: courseOpenPlanConstants.spoonCost,
      autoRunnable: courseOpenPlanConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: courseOpenPlanConstants.maxPerDay,
      cooldownMinutes: courseOpenPlanConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly CourseOpenPlanRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const courseOpenPlanPlaybook: Playbook = CourseOpenPlanRunner.definition();
