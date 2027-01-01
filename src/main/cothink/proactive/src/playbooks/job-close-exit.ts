/**
 * Playbook: Job Close Exit
 *
 * Playbook "job-close-exit" — runs a structured decompression sequence after a high-stakes moment.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the job-close-exit playbook. */
export const jobCloseExitConstants = {
  priority: 1,
  spoonCost: 1.68,
  cooldownMinutes: 87,
  maxPerDay: 1,
  autoRunnable: true,
} as const;

/** One executed step record. */
export interface JobCloseExitStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface JobCloseExitRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly JobCloseExitStepRecord[];
  readonly succeeded: boolean;
}

/**
 * JobCloseExitRunner — runs a structured decompression sequence after a high-stakes moment
 */
export class JobCloseExitRunner {
  readonly id = 'job-close-exit';
  private readonly journal: JobCloseExitRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): JobCloseExitRunLog {
    this.runs++;
    const records: JobCloseExitStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 1874, ok });
      succeeded = succeeded && ok;
    }
    const log: JobCloseExitRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'job-close-exit',
      title: "Job Close Exit",
      description: "runs a structured decompression sequence after a high-stakes moment",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: jobCloseExitConstants.priority,
      spoonCost: jobCloseExitConstants.spoonCost,
      autoRunnable: jobCloseExitConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: jobCloseExitConstants.maxPerDay,
      cooldownMinutes: jobCloseExitConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly JobCloseExitRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const jobCloseExitPlaybook: Playbook = JobCloseExitRunner.definition();
