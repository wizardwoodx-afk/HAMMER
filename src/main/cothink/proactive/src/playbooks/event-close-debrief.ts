/**
 * Playbook: Event Close Debrief
 *
 * Playbook "event-close-debrief" — protects a transition day from being scheduled like a normal day.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the event-close-debrief playbook. */
export const eventCloseDebriefConstants = {
  priority: 4,
  spoonCost: 0.37,
  cooldownMinutes: 1408,
  maxPerDay: 2,
  autoRunnable: true,
} as const;

/** One executed step record. */
export interface EventCloseDebriefStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface EventCloseDebriefRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly EventCloseDebriefStepRecord[];
  readonly succeeded: boolean;
}

/**
 * EventCloseDebriefRunner — protects a transition day from being scheduled like a normal day
 */
export class EventCloseDebriefRunner {
  readonly id = 'event-close-debrief';
  private readonly journal: EventCloseDebriefRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): EventCloseDebriefRunLog {
    this.runs++;
    const records: EventCloseDebriefStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 1418, ok });
      succeeded = succeeded && ok;
    }
    const log: EventCloseDebriefRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'event-close-debrief',
      title: "Event Close Debrief",
      description: "protects a transition day from being scheduled like a normal day",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: eventCloseDebriefConstants.priority,
      spoonCost: eventCloseDebriefConstants.spoonCost,
      autoRunnable: eventCloseDebriefConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: eventCloseDebriefConstants.maxPerDay,
      cooldownMinutes: eventCloseDebriefConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly EventCloseDebriefRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const eventCloseDebriefPlaybook: Playbook = EventCloseDebriefRunner.definition();
