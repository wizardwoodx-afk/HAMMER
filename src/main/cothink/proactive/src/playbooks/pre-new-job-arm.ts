/**
 * Playbook: Pre New Job Arm
 *
 * Playbook "pre-new-job-arm" — protects a transition day from being scheduled like a normal day.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the pre-new-job-arm playbook. */
export const preNewJobArmConstants = {
  priority: 2,
  spoonCost: 1.93,
  cooldownMinutes: 491,
  maxPerDay: 2,
  autoRunnable: false,
} as const;

/** One executed step record. */
export interface PreNewJobArmStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface PreNewJobArmRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly PreNewJobArmStepRecord[];
  readonly succeeded: boolean;
}

/**
 * PreNewJobArmRunner — protects a transition day from being scheduled like a normal day
 */
export class PreNewJobArmRunner {
  readonly id = 'pre-new-job-arm';
  private readonly journal: PreNewJobArmRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): PreNewJobArmRunLog {
    this.runs++;
    const records: PreNewJobArmStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 636, ok });
      succeeded = succeeded && ok;
    }
    const log: PreNewJobArmRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'pre-new-job-arm',
      title: "Pre New Job Arm",
      description: "protects a transition day from being scheduled like a normal day",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: preNewJobArmConstants.priority,
      spoonCost: preNewJobArmConstants.spoonCost,
      autoRunnable: preNewJobArmConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: preNewJobArmConstants.maxPerDay,
      cooldownMinutes: preNewJobArmConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly PreNewJobArmRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const preNewJobArmPlaybook: Playbook = PreNewJobArmRunner.definition();
