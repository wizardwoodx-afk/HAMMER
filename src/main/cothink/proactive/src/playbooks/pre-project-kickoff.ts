/**
 * Playbook: Pre Project Kickoff
 *
 * Playbook "pre-project-kickoff" — runs a focused preparation sequence before a predictable high-stakes moment.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the pre-project-kickoff playbook. */
export const preProjectKickoffConstants = {
  priority: 4,
  spoonCost: 0.9,
  cooldownMinutes: 259,
  maxPerDay: 3,
  autoRunnable: false,
} as const;

/** One executed step record. */
export interface PreProjectKickoffStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface PreProjectKickoffRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly PreProjectKickoffStepRecord[];
  readonly succeeded: boolean;
}

/**
 * PreProjectKickoffRunner — runs a focused preparation sequence before a predictable high-stakes moment
 */
export class PreProjectKickoffRunner {
  readonly id = 'pre-project-kickoff';
  private readonly journal: PreProjectKickoffRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): PreProjectKickoffRunLog {
    this.runs++;
    const records: PreProjectKickoffStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 567, ok });
      succeeded = succeeded && ok;
    }
    const log: PreProjectKickoffRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'pre-project-kickoff',
      title: "Pre Project Kickoff",
      description: "runs a focused preparation sequence before a predictable high-stakes moment",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: preProjectKickoffConstants.priority,
      spoonCost: preProjectKickoffConstants.spoonCost,
      autoRunnable: preProjectKickoffConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: preProjectKickoffConstants.maxPerDay,
      cooldownMinutes: preProjectKickoffConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly PreProjectKickoffRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const preProjectKickoffPlaybook: Playbook = PreProjectKickoffRunner.definition();
