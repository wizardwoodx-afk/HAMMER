/**
 * Playbook: Pre Doctor Visit
 *
 * Playbook "pre-doctor-visit" — protects a transition day from being scheduled like a normal day.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the pre-doctor-visit playbook. */
export const preDoctorVisitConstants = {
  priority: 4,
  spoonCost: 1.71,
  cooldownMinutes: 842,
  maxPerDay: 2,
  autoRunnable: true,
} as const;

/** One executed step record. */
export interface PreDoctorVisitStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface PreDoctorVisitRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly PreDoctorVisitStepRecord[];
  readonly succeeded: boolean;
}

/**
 * PreDoctorVisitRunner — protects a transition day from being scheduled like a normal day
 */
export class PreDoctorVisitRunner {
  readonly id = 'pre-doctor-visit';
  private readonly journal: PreDoctorVisitRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): PreDoctorVisitRunLog {
    this.runs++;
    const records: PreDoctorVisitStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 1775, ok });
      succeeded = succeeded && ok;
    }
    const log: PreDoctorVisitRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'pre-doctor-visit',
      title: "Pre Doctor Visit",
      description: "protects a transition day from being scheduled like a normal day",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: preDoctorVisitConstants.priority,
      spoonCost: preDoctorVisitConstants.spoonCost,
      autoRunnable: preDoctorVisitConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: preDoctorVisitConstants.maxPerDay,
      cooldownMinutes: preDoctorVisitConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly PreDoctorVisitRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const preDoctorVisitPlaybook: Playbook = PreDoctorVisitRunner.definition();
