/**
 * Playbook: Mode Switch Ritual
 *
 * Playbook "mode-switch-ritual" — protects a transition day from being scheduled like a normal day.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the mode-switch-ritual playbook. */
export const modeSwitchRitualConstants = {
  priority: 3,
  spoonCost: 0.52,
  cooldownMinutes: 307,
  maxPerDay: 3,
  autoRunnable: false,
} as const;

/** One executed step record. */
export interface ModeSwitchRitualStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface ModeSwitchRitualRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly ModeSwitchRitualStepRecord[];
  readonly succeeded: boolean;
}

/**
 * ModeSwitchRitualRunner — protects a transition day from being scheduled like a normal day
 */
export class ModeSwitchRitualRunner {
  readonly id = 'mode-switch-ritual';
  private readonly journal: ModeSwitchRitualRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): ModeSwitchRitualRunLog {
    this.runs++;
    const records: ModeSwitchRitualStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 1489, ok });
      succeeded = succeeded && ok;
    }
    const log: ModeSwitchRitualRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'mode-switch-ritual',
      title: "Mode Switch Ritual",
      description: "protects a transition day from being scheduled like a normal day",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: modeSwitchRitualConstants.priority,
      spoonCost: modeSwitchRitualConstants.spoonCost,
      autoRunnable: modeSwitchRitualConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: modeSwitchRitualConstants.maxPerDay,
      cooldownMinutes: modeSwitchRitualConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly ModeSwitchRitualRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const modeSwitchRitualPlaybook: Playbook = ModeSwitchRitualRunner.definition();
