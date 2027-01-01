/**
 * Playbook: Pre Trip Checklist Run
 *
 * Playbook "pre-trip-checklist-run" — assembles the right artifacts and reminders for a known season.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the pre-trip-checklist-run playbook. */
export const preTripChecklistRunConstants = {
  priority: 1,
  spoonCost: 1.19,
  cooldownMinutes: 60,
  maxPerDay: 1,
  autoRunnable: false,
} as const;

/** One executed step record. */
export interface PreTripChecklistRunStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface PreTripChecklistRunRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly PreTripChecklistRunStepRecord[];
  readonly succeeded: boolean;
}

/**
 * PreTripChecklistRunRunner — assembles the right artifacts and reminders for a known season
 */
export class PreTripChecklistRunRunner {
  readonly id = 'pre-trip-checklist-run';
  private readonly journal: PreTripChecklistRunRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): PreTripChecklistRunRunLog {
    this.runs++;
    const records: PreTripChecklistRunStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 1723, ok });
      succeeded = succeeded && ok;
    }
    const log: PreTripChecklistRunRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'pre-trip-checklist-run',
      title: "Pre Trip Checklist Run",
      description: "assembles the right artifacts and reminders for a known season",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: preTripChecklistRunConstants.priority,
      spoonCost: preTripChecklistRunConstants.spoonCost,
      autoRunnable: preTripChecklistRunConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: preTripChecklistRunConstants.maxPerDay,
      cooldownMinutes: preTripChecklistRunConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly PreTripChecklistRunRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const preTripChecklistRunPlaybook: Playbook = PreTripChecklistRunRunner.definition();
