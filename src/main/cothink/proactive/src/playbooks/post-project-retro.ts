/**
 * Playbook: Post Project Retro
 *
 * Playbook "post-project-retro" — rebuilds momentum after a disruption with one guaranteed win.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the post-project-retro playbook. */
export const postProjectRetroConstants = {
  priority: 2,
  spoonCost: 0.54,
  cooldownMinutes: 1282,
  maxPerDay: 2,
  autoRunnable: true,
} as const;

/** One executed step record. */
export interface PostProjectRetroStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface PostProjectRetroRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly PostProjectRetroStepRecord[];
  readonly succeeded: boolean;
}

/**
 * PostProjectRetroRunner — rebuilds momentum after a disruption with one guaranteed win
 */
export class PostProjectRetroRunner {
  readonly id = 'post-project-retro';
  private readonly journal: PostProjectRetroRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): PostProjectRetroRunLog {
    this.runs++;
    const records: PostProjectRetroStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 1572, ok });
      succeeded = succeeded && ok;
    }
    const log: PostProjectRetroRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'post-project-retro',
      title: "Post Project Retro",
      description: "rebuilds momentum after a disruption with one guaranteed win",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: postProjectRetroConstants.priority,
      spoonCost: postProjectRetroConstants.spoonCost,
      autoRunnable: postProjectRetroConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: postProjectRetroConstants.maxPerDay,
      cooldownMinutes: postProjectRetroConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly PostProjectRetroRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const postProjectRetroPlaybook: Playbook = PostProjectRetroRunner.definition();
