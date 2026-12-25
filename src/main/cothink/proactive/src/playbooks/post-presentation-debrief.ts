/**
 * Playbook: Post Presentation Debrief
 *
 * Playbook "post-presentation-debrief" — protects a transition day from being scheduled like a normal day.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the post-presentation-debrief playbook. */
export const postPresentationDebriefConstants = {
  priority: 1,
  spoonCost: 0.53,
  cooldownMinutes: 814,
  maxPerDay: 3,
  autoRunnable: false,
} as const;

/** One executed step record. */
export interface PostPresentationDebriefStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface PostPresentationDebriefRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly PostPresentationDebriefStepRecord[];
  readonly succeeded: boolean;
}

/**
 * PostPresentationDebriefRunner — protects a transition day from being scheduled like a normal day
 */
export class PostPresentationDebriefRunner {
  readonly id = 'post-presentation-debrief';
  private readonly journal: PostPresentationDebriefRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): PostPresentationDebriefRunLog {
    this.runs++;
    const records: PostPresentationDebriefStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 863, ok });
      succeeded = succeeded && ok;
    }
    const log: PostPresentationDebriefRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'post-presentation-debrief',
      title: "Post Presentation Debrief",
      description: "protects a transition day from being scheduled like a normal day",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: postPresentationDebriefConstants.priority,
      spoonCost: postPresentationDebriefConstants.spoonCost,
      autoRunnable: postPresentationDebriefConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: postPresentationDebriefConstants.maxPerDay,
      cooldownMinutes: postPresentationDebriefConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly PostPresentationDebriefRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const postPresentationDebriefPlaybook: Playbook = PostPresentationDebriefRunner.definition();
