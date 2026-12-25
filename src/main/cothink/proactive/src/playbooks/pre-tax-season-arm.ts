/**
 * Playbook: Pre Tax Season Arm
 *
 * Playbook "pre-tax-season-arm" — audits a recurring cycle and hands the findings to the review queue.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the pre-tax-season-arm playbook. */
export const preTaxSeasonArmConstants = {
  priority: 3,
  spoonCost: 1.12,
  cooldownMinutes: 198,
  maxPerDay: 1,
  autoRunnable: false,
} as const;

/** One executed step record. */
export interface PreTaxSeasonArmStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface PreTaxSeasonArmRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly PreTaxSeasonArmStepRecord[];
  readonly succeeded: boolean;
}

/**
 * PreTaxSeasonArmRunner — audits a recurring cycle and hands the findings to the review queue
 */
export class PreTaxSeasonArmRunner {
  readonly id = 'pre-tax-season-arm';
  private readonly journal: PreTaxSeasonArmRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): PreTaxSeasonArmRunLog {
    this.runs++;
    const records: PreTaxSeasonArmStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 1396, ok });
      succeeded = succeeded && ok;
    }
    const log: PreTaxSeasonArmRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'pre-tax-season-arm',
      title: "Pre Tax Season Arm",
      description: "audits a recurring cycle and hands the findings to the review queue",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: preTaxSeasonArmConstants.priority,
      spoonCost: preTaxSeasonArmConstants.spoonCost,
      autoRunnable: preTaxSeasonArmConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: preTaxSeasonArmConstants.maxPerDay,
      cooldownMinutes: preTaxSeasonArmConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly PreTaxSeasonArmRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const preTaxSeasonArmPlaybook: Playbook = PreTaxSeasonArmRunner.definition();
