/**
 * Playbook: Habit Open Design
 *
 * Playbook "habit-open-design" — closes a season properly: files, lessons, and recovery in order.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the habit-open-design playbook. */
export const habitOpenDesignConstants = {
  priority: 5,
  spoonCost: 1.33,
  cooldownMinutes: 723,
  maxPerDay: 3,
  autoRunnable: true,
} as const;

/** One executed step record. */
export interface HabitOpenDesignStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface HabitOpenDesignRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly HabitOpenDesignStepRecord[];
  readonly succeeded: boolean;
}

/**
 * HabitOpenDesignRunner — closes a season properly: files, lessons, and recovery in order
 */
export class HabitOpenDesignRunner {
  readonly id = 'habit-open-design';
  private readonly journal: HabitOpenDesignRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): HabitOpenDesignRunLog {
    this.runs++;
    const records: HabitOpenDesignStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 1859, ok });
      succeeded = succeeded && ok;
    }
    const log: HabitOpenDesignRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'habit-open-design',
      title: "Habit Open Design",
      description: "closes a season properly: files, lessons, and recovery in order",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: habitOpenDesignConstants.priority,
      spoonCost: habitOpenDesignConstants.spoonCost,
      autoRunnable: habitOpenDesignConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: habitOpenDesignConstants.maxPerDay,
      cooldownMinutes: habitOpenDesignConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly HabitOpenDesignRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const habitOpenDesignPlaybook: Playbook = HabitOpenDesignRunner.definition();
