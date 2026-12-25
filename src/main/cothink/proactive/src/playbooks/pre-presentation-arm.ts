/**
 * Playbook: Pre Presentation Arm
 *
 * Playbook "pre-presentation-arm" — runs a focused preparation sequence before a predictable high-stakes moment.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the pre-presentation-arm playbook. */
export const prePresentationArmConstants = {
  priority: 3,
  spoonCost: 0.85,
  cooldownMinutes: 1119,
  maxPerDay: 2,
  autoRunnable: true,
} as const;

/** One executed step record. */
export interface PrePresentationArmStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface PrePresentationArmRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly PrePresentationArmStepRecord[];
  readonly succeeded: boolean;
}

/**
 * PrePresentationArmRunner — runs a focused preparation sequence before a predictable high-stakes moment
 */
export class PrePresentationArmRunner {
  readonly id = 'pre-presentation-arm';
  private readonly journal: PrePresentationArmRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): PrePresentationArmRunLog {
    this.runs++;
    const records: PrePresentationArmStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 1411, ok });
      succeeded = succeeded && ok;
    }
    const log: PrePresentationArmRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'pre-presentation-arm',
      title: "Pre Presentation Arm",
      description: "runs a focused preparation sequence before a predictable high-stakes moment",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: prePresentationArmConstants.priority,
      spoonCost: prePresentationArmConstants.spoonCost,
      autoRunnable: prePresentationArmConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: prePresentationArmConstants.maxPerDay,
      cooldownMinutes: prePresentationArmConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly PrePresentationArmRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const prePresentationArmPlaybook: Playbook = PrePresentationArmRunner.definition();
