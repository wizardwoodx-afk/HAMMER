/**
 * Playbook: Post Therapy Integration
 *
 * Playbook "post-therapy-integration" — audits a recurring cycle and hands the findings to the review queue.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the post-therapy-integration playbook. */
export const postTherapyIntegrationConstants = {
  priority: 1,
  spoonCost: 1.09,
  cooldownMinutes: 803,
  maxPerDay: 3,
  autoRunnable: false,
} as const;

/** One executed step record. */
export interface PostTherapyIntegrationStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface PostTherapyIntegrationRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly PostTherapyIntegrationStepRecord[];
  readonly succeeded: boolean;
}

/**
 * PostTherapyIntegrationRunner — audits a recurring cycle and hands the findings to the review queue
 */
export class PostTherapyIntegrationRunner {
  readonly id = 'post-therapy-integration';
  private readonly journal: PostTherapyIntegrationRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): PostTherapyIntegrationRunLog {
    this.runs++;
    const records: PostTherapyIntegrationStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 867, ok });
      succeeded = succeeded && ok;
    }
    const log: PostTherapyIntegrationRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'post-therapy-integration',
      title: "Post Therapy Integration",
      description: "audits a recurring cycle and hands the findings to the review queue",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: postTherapyIntegrationConstants.priority,
      spoonCost: postTherapyIntegrationConstants.spoonCost,
      autoRunnable: postTherapyIntegrationConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: postTherapyIntegrationConstants.maxPerDay,
      cooldownMinutes: postTherapyIntegrationConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly PostTherapyIntegrationRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const postTherapyIntegrationPlaybook: Playbook = PostTherapyIntegrationRunner.definition();
