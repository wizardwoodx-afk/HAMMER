/**
 * Playbook: Project Close Retro
 *
 * Playbook "project-close-retro" — closes a season properly: files, lessons, and recovery in order.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the project-close-retro playbook. */
export const projectCloseRetroConstants = {
  priority: 1,
  spoonCost: 1.67,
  cooldownMinutes: 1373,
  maxPerDay: 2,
  autoRunnable: true,
} as const;

/** One executed step record. */
export interface ProjectCloseRetroStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface ProjectCloseRetroRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly ProjectCloseRetroStepRecord[];
  readonly succeeded: boolean;
}

/**
 * ProjectCloseRetroRunner — closes a season properly: files, lessons, and recovery in order
 */
export class ProjectCloseRetroRunner {
  readonly id = 'project-close-retro';
  private readonly journal: ProjectCloseRetroRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): ProjectCloseRetroRunLog {
    this.runs++;
    const records: ProjectCloseRetroStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 869, ok });
      succeeded = succeeded && ok;
    }
    const log: ProjectCloseRetroRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'project-close-retro',
      title: "Project Close Retro",
      description: "closes a season properly: files, lessons, and recovery in order",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: projectCloseRetroConstants.priority,
      spoonCost: projectCloseRetroConstants.spoonCost,
      autoRunnable: projectCloseRetroConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: projectCloseRetroConstants.maxPerDay,
      cooldownMinutes: projectCloseRetroConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly ProjectCloseRetroRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const projectCloseRetroPlaybook: Playbook = ProjectCloseRetroRunner.definition();
