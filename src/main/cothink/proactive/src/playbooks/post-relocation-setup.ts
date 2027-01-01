/**
 * Playbook: Post Relocation Setup
 *
 * Playbook "post-relocation-setup" — protects a transition day from being scheduled like a normal day.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the post-relocation-setup playbook. */
export const postRelocationSetupConstants = {
  priority: 4,
  spoonCost: 0.88,
  cooldownMinutes: 618,
  maxPerDay: 2,
  autoRunnable: true,
} as const;

/** One executed step record. */
export interface PostRelocationSetupStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface PostRelocationSetupRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly PostRelocationSetupStepRecord[];
  readonly succeeded: boolean;
}

/**
 * PostRelocationSetupRunner — protects a transition day from being scheduled like a normal day
 */
export class PostRelocationSetupRunner {
  readonly id = 'post-relocation-setup';
  private readonly journal: PostRelocationSetupRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): PostRelocationSetupRunLog {
    this.runs++;
    const records: PostRelocationSetupStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 1870, ok });
      succeeded = succeeded && ok;
    }
    const log: PostRelocationSetupRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'post-relocation-setup',
      title: "Post Relocation Setup",
      description: "protects a transition day from being scheduled like a normal day",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: postRelocationSetupConstants.priority,
      spoonCost: postRelocationSetupConstants.spoonCost,
      autoRunnable: postRelocationSetupConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: postRelocationSetupConstants.maxPerDay,
      cooldownMinutes: postRelocationSetupConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly PostRelocationSetupRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const postRelocationSetupPlaybook: Playbook = PostRelocationSetupRunner.definition();
