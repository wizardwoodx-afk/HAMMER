/**
 * Playbook: Pre Holiday Hosting Arm
 *
 * Playbook "pre-holiday-hosting-arm" — protects a transition day from being scheduled like a normal day.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the pre-holiday-hosting-arm playbook. */
export const preHolidayHostingArmConstants = {
  priority: 2,
  spoonCost: 0.92,
  cooldownMinutes: 610,
  maxPerDay: 1,
  autoRunnable: false,
} as const;

/** One executed step record. */
export interface PreHolidayHostingArmStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface PreHolidayHostingArmRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly PreHolidayHostingArmStepRecord[];
  readonly succeeded: boolean;
}

/**
 * PreHolidayHostingArmRunner — protects a transition day from being scheduled like a normal day
 */
export class PreHolidayHostingArmRunner {
  readonly id = 'pre-holiday-hosting-arm';
  private readonly journal: PreHolidayHostingArmRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): PreHolidayHostingArmRunLog {
    this.runs++;
    const records: PreHolidayHostingArmStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 450, ok });
      succeeded = succeeded && ok;
    }
    const log: PreHolidayHostingArmRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'pre-holiday-hosting-arm',
      title: "Pre Holiday Hosting Arm",
      description: "protects a transition day from being scheduled like a normal day",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: preHolidayHostingArmConstants.priority,
      spoonCost: preHolidayHostingArmConstants.spoonCost,
      autoRunnable: preHolidayHostingArmConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: preHolidayHostingArmConstants.maxPerDay,
      cooldownMinutes: preHolidayHostingArmConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly PreHolidayHostingArmRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const preHolidayHostingArmPlaybook: Playbook = PreHolidayHostingArmRunner.definition();
