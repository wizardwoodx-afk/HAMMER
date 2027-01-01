/**
 * Playbook: Pre Relocation Research
 *
 * Playbook "pre-relocation-research" — protects a transition day from being scheduled like a normal day.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the pre-relocation-research playbook. */
export const preRelocationResearchConstants = {
  priority: 2,
  spoonCost: 0.68,
  cooldownMinutes: 1432,
  maxPerDay: 3,
  autoRunnable: false,
} as const;

/** One executed step record. */
export interface PreRelocationResearchStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface PreRelocationResearchRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly PreRelocationResearchStepRecord[];
  readonly succeeded: boolean;
}

/**
 * PreRelocationResearchRunner — protects a transition day from being scheduled like a normal day
 */
export class PreRelocationResearchRunner {
  readonly id = 'pre-relocation-research';
  private readonly journal: PreRelocationResearchRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): PreRelocationResearchRunLog {
    this.runs++;
    const records: PreRelocationResearchStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 1295, ok });
      succeeded = succeeded && ok;
    }
    const log: PreRelocationResearchRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'pre-relocation-research',
      title: "Pre Relocation Research",
      description: "protects a transition day from being scheduled like a normal day",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: preRelocationResearchConstants.priority,
      spoonCost: preRelocationResearchConstants.spoonCost,
      autoRunnable: preRelocationResearchConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: preRelocationResearchConstants.maxPerDay,
      cooldownMinutes: preRelocationResearchConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly PreRelocationResearchRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const preRelocationResearchPlaybook: Playbook = PreRelocationResearchRunner.definition();
