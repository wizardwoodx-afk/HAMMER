/**
 * Playbook: Habit Close Audit
 *
 * Playbook "habit-close-audit" — runs a focused preparation sequence before a predictable high-stakes moment.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the habit-close-audit playbook. */
export const habitCloseAuditConstants = {
  priority: 1,
  spoonCost: 0.3,
  cooldownMinutes: 117,
  maxPerDay: 1,
  autoRunnable: false,
} as const;

/** One executed step record. */
export interface HabitCloseAuditStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface HabitCloseAuditRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly HabitCloseAuditStepRecord[];
  readonly succeeded: boolean;
}

/**
 * HabitCloseAuditRunner — runs a focused preparation sequence before a predictable high-stakes moment
 */
export class HabitCloseAuditRunner {
  readonly id = 'habit-close-audit';
  private readonly journal: HabitCloseAuditRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): HabitCloseAuditRunLog {
    this.runs++;
    const records: HabitCloseAuditStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 1962, ok });
      succeeded = succeeded && ok;
    }
    const log: HabitCloseAuditRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'habit-close-audit',
      title: "Habit Close Audit",
      description: "runs a focused preparation sequence before a predictable high-stakes moment",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: habitCloseAuditConstants.priority,
      spoonCost: habitCloseAuditConstants.spoonCost,
      autoRunnable: habitCloseAuditConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: habitCloseAuditConstants.maxPerDay,
      cooldownMinutes: habitCloseAuditConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly HabitCloseAuditRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const habitCloseAuditPlaybook: Playbook = HabitCloseAuditRunner.definition();
