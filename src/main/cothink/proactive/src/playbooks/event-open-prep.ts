/**
 * Playbook: Event Open Prep
 *
 * Playbook "event-open-prep" — audits a recurring cycle and hands the findings to the review queue.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the event-open-prep playbook. */
export const eventOpenPrepConstants = {
  priority: 5,
  spoonCost: 1.25,
  cooldownMinutes: 1372,
  maxPerDay: 2,
  autoRunnable: true,
} as const;

/** One executed step record. */
export interface EventOpenPrepStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface EventOpenPrepRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly EventOpenPrepStepRecord[];
  readonly succeeded: boolean;
}

/**
 * EventOpenPrepRunner — audits a recurring cycle and hands the findings to the review queue
 */
export class EventOpenPrepRunner {
  readonly id = 'event-open-prep';
  private readonly journal: EventOpenPrepRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): EventOpenPrepRunLog {
    this.runs++;
    const records: EventOpenPrepStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 1504, ok });
      succeeded = succeeded && ok;
    }
    const log: EventOpenPrepRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'event-open-prep',
      title: "Event Open Prep",
      description: "audits a recurring cycle and hands the findings to the review queue",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: eventOpenPrepConstants.priority,
      spoonCost: eventOpenPrepConstants.spoonCost,
      autoRunnable: eventOpenPrepConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: eventOpenPrepConstants.maxPerDay,
      cooldownMinutes: eventOpenPrepConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly EventOpenPrepRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const eventOpenPrepPlaybook: Playbook = EventOpenPrepRunner.definition();
