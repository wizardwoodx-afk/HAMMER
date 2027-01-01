/**
 * Playbook: Project Open Kickoff
 *
 * Playbook "project-open-kickoff" — runs a focused preparation sequence before a predictable high-stakes moment.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the project-open-kickoff playbook. */
export const projectOpenKickoffConstants = {
  priority: 1,
  spoonCost: 1.89,
  cooldownMinutes: 1044,
  maxPerDay: 2,
  autoRunnable: false,
} as const;

/** One executed step record. */
export interface ProjectOpenKickoffStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface ProjectOpenKickoffRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly ProjectOpenKickoffStepRecord[];
  readonly succeeded: boolean;
}

/**
 * ProjectOpenKickoffRunner — runs a focused preparation sequence before a predictable high-stakes moment
 */
export class ProjectOpenKickoffRunner {
  readonly id = 'project-open-kickoff';
  private readonly journal: ProjectOpenKickoffRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): ProjectOpenKickoffRunLog {
    this.runs++;
    const records: ProjectOpenKickoffStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 1361, ok });
      succeeded = succeeded && ok;
    }
    const log: ProjectOpenKickoffRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'project-open-kickoff',
      title: "Project Open Kickoff",
      description: "runs a focused preparation sequence before a predictable high-stakes moment",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: projectOpenKickoffConstants.priority,
      spoonCost: projectOpenKickoffConstants.spoonCost,
      autoRunnable: projectOpenKickoffConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: projectOpenKickoffConstants.maxPerDay,
      cooldownMinutes: projectOpenKickoffConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly ProjectOpenKickoffRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const projectOpenKickoffPlaybook: Playbook = ProjectOpenKickoffRunner.definition();
