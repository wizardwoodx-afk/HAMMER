/**
 * Playbook: Pre Move Week Arm
 *
 * Playbook "pre-move-week-arm" — runs a structured decompression sequence after a high-stakes moment.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the pre-move-week-arm playbook. */
export const preMoveWeekArmConstants = {
  priority: 4,
  spoonCost: 1.26,
  cooldownMinutes: 517,
  maxPerDay: 2,
  autoRunnable: true,
} as const;

/** One executed step record. */
export interface PreMoveWeekArmStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface PreMoveWeekArmRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly PreMoveWeekArmStepRecord[];
  readonly succeeded: boolean;
}

/**
 * PreMoveWeekArmRunner — runs a structured decompression sequence after a high-stakes moment
 */
export class PreMoveWeekArmRunner {
  readonly id = 'pre-move-week-arm';
  private readonly journal: PreMoveWeekArmRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): PreMoveWeekArmRunLog {
    this.runs++;
    const records: PreMoveWeekArmStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 432, ok });
      succeeded = succeeded && ok;
    }
    const log: PreMoveWeekArmRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'pre-move-week-arm',
      title: "Pre Move Week Arm",
      description: "runs a structured decompression sequence after a high-stakes moment",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: preMoveWeekArmConstants.priority,
      spoonCost: preMoveWeekArmConstants.spoonCost,
      autoRunnable: preMoveWeekArmConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: preMoveWeekArmConstants.maxPerDay,
      cooldownMinutes: preMoveWeekArmConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly PreMoveWeekArmRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const preMoveWeekArmPlaybook: Playbook = PreMoveWeekArmRunner.definition();
