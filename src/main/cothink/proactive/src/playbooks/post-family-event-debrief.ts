/**
 * Playbook: Post Family Event Debrief
 *
 * Playbook "post-family-event-debrief" — rebuilds momentum after a disruption with one guaranteed win.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the post-family-event-debrief playbook. */
export const postFamilyEventDebriefConstants = {
  priority: 3,
  spoonCost: 1.33,
  cooldownMinutes: 591,
  maxPerDay: 1,
  autoRunnable: true,
} as const;

/** One executed step record. */
export interface PostFamilyEventDebriefStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface PostFamilyEventDebriefRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly PostFamilyEventDebriefStepRecord[];
  readonly succeeded: boolean;
}

/**
 * PostFamilyEventDebriefRunner — rebuilds momentum after a disruption with one guaranteed win
 */
export class PostFamilyEventDebriefRunner {
  readonly id = 'post-family-event-debrief';
  private readonly journal: PostFamilyEventDebriefRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): PostFamilyEventDebriefRunLog {
    this.runs++;
    const records: PostFamilyEventDebriefStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 788, ok });
      succeeded = succeeded && ok;
    }
    const log: PostFamilyEventDebriefRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'post-family-event-debrief',
      title: "Post Family Event Debrief",
      description: "rebuilds momentum after a disruption with one guaranteed win",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: postFamilyEventDebriefConstants.priority,
      spoonCost: postFamilyEventDebriefConstants.spoonCost,
      autoRunnable: postFamilyEventDebriefConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: postFamilyEventDebriefConstants.maxPerDay,
      cooldownMinutes: postFamilyEventDebriefConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly PostFamilyEventDebriefRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const postFamilyEventDebriefPlaybook: Playbook = PostFamilyEventDebriefRunner.definition();
