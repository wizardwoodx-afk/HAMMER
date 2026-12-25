/**
 * Playbook: Course Close Review
 *
 * Playbook "course-close-review" — closes a season properly: files, lessons, and recovery in order.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the course-close-review playbook. */
export const courseCloseReviewConstants = {
  priority: 2,
  spoonCost: 0.3,
  cooldownMinutes: 1243,
  maxPerDay: 3,
  autoRunnable: false,
} as const;

/** One executed step record. */
export interface CourseCloseReviewStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface CourseCloseReviewRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly CourseCloseReviewStepRecord[];
  readonly succeeded: boolean;
}

/**
 * CourseCloseReviewRunner — closes a season properly: files, lessons, and recovery in order
 */
export class CourseCloseReviewRunner {
  readonly id = 'course-close-review';
  private readonly journal: CourseCloseReviewRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): CourseCloseReviewRunLog {
    this.runs++;
    const records: CourseCloseReviewStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 1722, ok });
      succeeded = succeeded && ok;
    }
    const log: CourseCloseReviewRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'course-close-review',
      title: "Course Close Review",
      description: "closes a season properly: files, lessons, and recovery in order",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: courseCloseReviewConstants.priority,
      spoonCost: courseCloseReviewConstants.spoonCost,
      autoRunnable: courseCloseReviewConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: courseCloseReviewConstants.maxPerDay,
      cooldownMinutes: courseCloseReviewConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly CourseCloseReviewRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const courseCloseReviewPlaybook: Playbook = CourseCloseReviewRunner.definition();
