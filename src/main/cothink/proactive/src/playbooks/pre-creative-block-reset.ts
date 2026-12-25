/**
 * Playbook: Pre Creative Block Reset
 *
 * Playbook "pre-creative-block-reset" — runs a focused preparation sequence before a predictable high-stakes moment.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the pre-creative-block-reset playbook. */
export const preCreativeBlockResetConstants = {
  priority: 2,
  spoonCost: 1.52,
  cooldownMinutes: 1219,
  maxPerDay: 1,
  autoRunnable: false,
} as const;

/** One executed step record. */
export interface PreCreativeBlockResetStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface PreCreativeBlockResetRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly PreCreativeBlockResetStepRecord[];
  readonly succeeded: boolean;
}

/**
 * PreCreativeBlockResetRunner — runs a focused preparation sequence before a predictable high-stakes moment
 */
export class PreCreativeBlockResetRunner {
  readonly id = 'pre-creative-block-reset';
  private readonly journal: PreCreativeBlockResetRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): PreCreativeBlockResetRunLog {
    this.runs++;
    const records: PreCreativeBlockResetStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 1015, ok });
      succeeded = succeeded && ok;
    }
    const log: PreCreativeBlockResetRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'pre-creative-block-reset',
      title: "Pre Creative Block Reset",
      description: "runs a focused preparation sequence before a predictable high-stakes moment",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: preCreativeBlockResetConstants.priority,
      spoonCost: preCreativeBlockResetConstants.spoonCost,
      autoRunnable: preCreativeBlockResetConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: preCreativeBlockResetConstants.maxPerDay,
      cooldownMinutes: preCreativeBlockResetConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly PreCreativeBlockResetRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const preCreativeBlockResetPlaybook: Playbook = PreCreativeBlockResetRunner.definition();
