/**
 * Playbook: Pre Deadline Week Arm
 *
 * Playbook "pre-deadline-week-arm" — rebuilds momentum after a disruption with one guaranteed win.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the pre-deadline-week-arm playbook. */
export const preDeadlineWeekArmConstants = {
  priority: 5,
  spoonCost: 0.45,
  cooldownMinutes: 825,
  maxPerDay: 1,
  autoRunnable: true,
} as const;

/** One executed step record. */
export interface PreDeadlineWeekArmStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface PreDeadlineWeekArmRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly PreDeadlineWeekArmStepRecord[];
  readonly succeeded: boolean;
}

/**
 * PreDeadlineWeekArmRunner — rebuilds momentum after a disruption with one guaranteed win
 */
export class PreDeadlineWeekArmRunner {
  readonly id = 'pre-deadline-week-arm';
  private readonly journal: PreDeadlineWeekArmRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): PreDeadlineWeekArmRunLog {
    this.runs++;
    const records: PreDeadlineWeekArmStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 624, ok });
      succeeded = succeeded && ok;
    }
    const log: PreDeadlineWeekArmRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'pre-deadline-week-arm',
      title: "Pre Deadline Week Arm",
      description: "rebuilds momentum after a disruption with one guaranteed win",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: preDeadlineWeekArmConstants.priority,
      spoonCost: preDeadlineWeekArmConstants.spoonCost,
      autoRunnable: preDeadlineWeekArmConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: preDeadlineWeekArmConstants.maxPerDay,
      cooldownMinutes: preDeadlineWeekArmConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly PreDeadlineWeekArmRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const preDeadlineWeekArmPlaybook: Playbook = PreDeadlineWeekArmRunner.definition();
