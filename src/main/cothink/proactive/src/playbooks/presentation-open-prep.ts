/**
 * Playbook: Presentation Open Prep
 *
 * Playbook "presentation-open-prep" — assembles the right artifacts and reminders for a known season.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the presentation-open-prep playbook. */
export const presentationOpenPrepConstants = {
  priority: 3,
  spoonCost: 1.48,
  cooldownMinutes: 81,
  maxPerDay: 1,
  autoRunnable: true,
} as const;

/** One executed step record. */
export interface PresentationOpenPrepStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface PresentationOpenPrepRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly PresentationOpenPrepStepRecord[];
  readonly succeeded: boolean;
}

/**
 * PresentationOpenPrepRunner — assembles the right artifacts and reminders for a known season
 */
export class PresentationOpenPrepRunner {
  readonly id = 'presentation-open-prep';
  private readonly journal: PresentationOpenPrepRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): PresentationOpenPrepRunLog {
    this.runs++;
    const records: PresentationOpenPrepStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 548, ok });
      succeeded = succeeded && ok;
    }
    const log: PresentationOpenPrepRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'presentation-open-prep',
      title: "Presentation Open Prep",
      description: "assembles the right artifacts and reminders for a known season",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: presentationOpenPrepConstants.priority,
      spoonCost: presentationOpenPrepConstants.spoonCost,
      autoRunnable: presentationOpenPrepConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: presentationOpenPrepConstants.maxPerDay,
      cooldownMinutes: presentationOpenPrepConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly PresentationOpenPrepRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const presentationOpenPrepPlaybook: Playbook = PresentationOpenPrepRunner.definition();
