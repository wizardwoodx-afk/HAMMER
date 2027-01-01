/**
 * Playbook: Job Open Onboarding
 *
 * Playbook "job-open-onboarding" — assembles the right artifacts and reminders for a known season.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the job-open-onboarding playbook. */
export const jobOpenOnboardingConstants = {
  priority: 2,
  spoonCost: 0.45,
  cooldownMinutes: 1126,
  maxPerDay: 1,
  autoRunnable: true,
} as const;

/** One executed step record. */
export interface JobOpenOnboardingStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface JobOpenOnboardingRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly JobOpenOnboardingStepRecord[];
  readonly succeeded: boolean;
}

/**
 * JobOpenOnboardingRunner — assembles the right artifacts and reminders for a known season
 */
export class JobOpenOnboardingRunner {
  readonly id = 'job-open-onboarding';
  private readonly journal: JobOpenOnboardingRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): JobOpenOnboardingRunLog {
    this.runs++;
    const records: JobOpenOnboardingStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 1403, ok });
      succeeded = succeeded && ok;
    }
    const log: JobOpenOnboardingRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'job-open-onboarding',
      title: "Job Open Onboarding",
      description: "assembles the right artifacts and reminders for a known season",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: jobOpenOnboardingConstants.priority,
      spoonCost: jobOpenOnboardingConstants.spoonCost,
      autoRunnable: jobOpenOnboardingConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: jobOpenOnboardingConstants.maxPerDay,
      cooldownMinutes: jobOpenOnboardingConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly JobOpenOnboardingRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const jobOpenOnboardingPlaybook: Playbook = JobOpenOnboardingRunner.definition();
