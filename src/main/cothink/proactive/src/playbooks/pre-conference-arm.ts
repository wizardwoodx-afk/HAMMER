/**
 * Playbook: Pre Conference Arm
 *
 * Playbook "pre-conference-arm" — runs a focused preparation sequence before a predictable high-stakes moment.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the pre-conference-arm playbook. */
export const preConferenceArmConstants = {
  priority: 1,
  spoonCost: 1.66,
  cooldownMinutes: 244,
  maxPerDay: 3,
  autoRunnable: true,
} as const;

/** One executed step record. */
export interface PreConferenceArmStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface PreConferenceArmRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly PreConferenceArmStepRecord[];
  readonly succeeded: boolean;
}

/**
 * PreConferenceArmRunner — runs a focused preparation sequence before a predictable high-stakes moment
 */
export class PreConferenceArmRunner {
  readonly id = 'pre-conference-arm';
  private readonly journal: PreConferenceArmRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): PreConferenceArmRunLog {
    this.runs++;
    const records: PreConferenceArmStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 835, ok });
      succeeded = succeeded && ok;
    }
    const log: PreConferenceArmRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'pre-conference-arm',
      title: "Pre Conference Arm",
      description: "runs a focused preparation sequence before a predictable high-stakes moment",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: preConferenceArmConstants.priority,
      spoonCost: preConferenceArmConstants.spoonCost,
      autoRunnable: preConferenceArmConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: preConferenceArmConstants.maxPerDay,
      cooldownMinutes: preConferenceArmConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly PreConferenceArmRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const preConferenceArmPlaybook: Playbook = PreConferenceArmRunner.definition();
