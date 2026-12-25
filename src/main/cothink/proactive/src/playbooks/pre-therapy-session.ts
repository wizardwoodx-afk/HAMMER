/**
 * Playbook: Pre Therapy Session
 *
 * Playbook "pre-therapy-session" — runs a focused preparation sequence before a predictable high-stakes moment.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the pre-therapy-session playbook. */
export const preTherapySessionConstants = {
  priority: 4,
  spoonCost: 0.78,
  cooldownMinutes: 443,
  maxPerDay: 3,
  autoRunnable: false,
} as const;

/** One executed step record. */
export interface PreTherapySessionStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface PreTherapySessionRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly PreTherapySessionStepRecord[];
  readonly succeeded: boolean;
}

/**
 * PreTherapySessionRunner — runs a focused preparation sequence before a predictable high-stakes moment
 */
export class PreTherapySessionRunner {
  readonly id = 'pre-therapy-session';
  private readonly journal: PreTherapySessionRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): PreTherapySessionRunLog {
    this.runs++;
    const records: PreTherapySessionStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 1010, ok });
      succeeded = succeeded && ok;
    }
    const log: PreTherapySessionRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'pre-therapy-session',
      title: "Pre Therapy Session",
      description: "runs a focused preparation sequence before a predictable high-stakes moment",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: preTherapySessionConstants.priority,
      spoonCost: preTherapySessionConstants.spoonCost,
      autoRunnable: preTherapySessionConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: preTherapySessionConstants.maxPerDay,
      cooldownMinutes: preTherapySessionConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly PreTherapySessionRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const preTherapySessionPlaybook: Playbook = PreTherapySessionRunner.definition();
