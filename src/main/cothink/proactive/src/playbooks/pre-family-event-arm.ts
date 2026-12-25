/**
 * Playbook: Pre Family Event Arm
 *
 * Playbook "pre-family-event-arm" — runs a structured decompression sequence after a high-stakes moment.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the pre-family-event-arm playbook. */
export const preFamilyEventArmConstants = {
  priority: 1,
  spoonCost: 1.89,
  cooldownMinutes: 505,
  maxPerDay: 3,
  autoRunnable: true,
} as const;

/** One executed step record. */
export interface PreFamilyEventArmStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface PreFamilyEventArmRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly PreFamilyEventArmStepRecord[];
  readonly succeeded: boolean;
}

/**
 * PreFamilyEventArmRunner — runs a structured decompression sequence after a high-stakes moment
 */
export class PreFamilyEventArmRunner {
  readonly id = 'pre-family-event-arm';
  private readonly journal: PreFamilyEventArmRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): PreFamilyEventArmRunLog {
    this.runs++;
    const records: PreFamilyEventArmStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 856, ok });
      succeeded = succeeded && ok;
    }
    const log: PreFamilyEventArmRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'pre-family-event-arm',
      title: "Pre Family Event Arm",
      description: "runs a structured decompression sequence after a high-stakes moment",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: preFamilyEventArmConstants.priority,
      spoonCost: preFamilyEventArmConstants.spoonCost,
      autoRunnable: preFamilyEventArmConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: preFamilyEventArmConstants.maxPerDay,
      cooldownMinutes: preFamilyEventArmConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly PreFamilyEventArmRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const preFamilyEventArmPlaybook: Playbook = PreFamilyEventArmRunner.definition();
