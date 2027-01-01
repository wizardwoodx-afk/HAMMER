/**
 * Playbook: Post Conference Harvest
 *
 * Playbook "post-conference-harvest" — protects a transition day from being scheduled like a normal day.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the post-conference-harvest playbook. */
export const postConferenceHarvestConstants = {
  priority: 5,
  spoonCost: 1.55,
  cooldownMinutes: 385,
  maxPerDay: 3,
  autoRunnable: true,
} as const;

/** One executed step record. */
export interface PostConferenceHarvestStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface PostConferenceHarvestRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly PostConferenceHarvestStepRecord[];
  readonly succeeded: boolean;
}

/**
 * PostConferenceHarvestRunner — protects a transition day from being scheduled like a normal day
 */
export class PostConferenceHarvestRunner {
  readonly id = 'post-conference-harvest';
  private readonly journal: PostConferenceHarvestRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): PostConferenceHarvestRunLog {
    this.runs++;
    const records: PostConferenceHarvestStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 1920, ok });
      succeeded = succeeded && ok;
    }
    const log: PostConferenceHarvestRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'post-conference-harvest',
      title: "Post Conference Harvest",
      description: "protects a transition day from being scheduled like a normal day",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: postConferenceHarvestConstants.priority,
      spoonCost: postConferenceHarvestConstants.spoonCost,
      autoRunnable: postConferenceHarvestConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: postConferenceHarvestConstants.maxPerDay,
      cooldownMinutes: postConferenceHarvestConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly PostConferenceHarvestRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const postConferenceHarvestPlaybook: Playbook = PostConferenceHarvestRunner.definition();
