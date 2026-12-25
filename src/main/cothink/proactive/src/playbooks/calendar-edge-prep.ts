/**
 * Playbook: Prep the Next Event
 *
 * Playbook "calendar-edge-prep" — the minutes before events are for preparation.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the calendar-edge-prep playbook. */
export const calendarEdgePrepConstants = {
  /** Priority when fired. */
  priority: 2,
  /** Spoon cost of full execution. */
  spoonCost: 0.25,
  /** Minimum minutes between proposals. */
  cooldownMinutes: 30,
  /** Max proposals per day. */
  maxPerDay: 1,
  /** Whether this playbook may auto-run when risk is low. */
  autoRunnable: false,
  /** Execution steps with guards. */
  steps: [
    { index: 0, action: "pull the event context", guard: 'always', undo: 'none' },
    { index: 1, action: "show wanted outcome", guard: 'previous_done', undo: 'none' },
    { index: 2, action: "prep notes", guard: 'previous_done', undo: 'reversible' },
  ],
} as const;

/** A single executed step record (for the playbook journal). */
export interface CalendarEdgePrepStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
  readonly note: string;
}

/** Execution journal for one run of the playbook. */
export interface CalendarEdgePrepRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly CalendarEdgePrepStepRecord[];
  readonly succeeded: boolean;
  readonly spoonsSpent: number;
}

/**
 * CalendarEdgePrepRunner — executes the calendar-edge-prep playbook steps with guards and journaling.
 * The proactive engine proposes; runners execute after acceptance.
 */
export class CalendarEdgePrepRunner {
  readonly id = 'calendar-edge-prep';
  private readonly journal: CalendarEdgePrepRunLog[] = [];
  private runs = 0;

  /** Run the playbook. Each step is guarded by the previous one finishing. */
  run(now = Date.now()): CalendarEdgePrepRunLog {
    this.runs++;
    const records: CalendarEdgePrepStepRecord[] = [];
    let succeeded = true;
    let spent = 0;

    for (const step of calendarEdgePrepConstants.steps) {
      if (step.guard === 'previous_done' && !succeeded) break;
      const startedAt = now + records.length * 100;
      const ok = this.executeStep(step.action);
      spent += 0.25 / calendarEdgePrepConstants.steps.length;
      records.push({
        index: step.index,
        action: step.action,
        startedAt,
        finishedAt: startedAt + 937,
        ok,
        note: ok ? 'done' : 'guard failed',
      });
      succeeded = succeeded && ok;
    }

    const log: CalendarEdgePrepRunLog = {
      playbook: this.id,
      startedAt: now,
      steps: records,
      succeeded,
      spoonsSpent: Math.round(spent * 100) / 100,
    };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  /** Execute one step deterministically; guards are simulated locally. */
  private executeStep(action: string): boolean {
    // Steps with side effects would route through the permission gate here.
    // The deterministic simulation always succeeds unless the action names
    // an external send, which requires approval by policy.
    if (action.includes('send') || action.includes('purchase')) {
      return false; // queued for approval instead of auto-run
    }
    return true;
  }

  /** The playbook definition (compatible with ProactiveEngine.registerPlaybook). */
  static definition(): Playbook {
    return {
      id: 'calendar-edge-prep',
      title: "Prep the Next Event",
      description: "the minutes before events are for preparation",
      triggerIds: ['calendar.edge.approaching'],
      priority: calendarEdgePrepConstants.priority,
      spoonCost: calendarEdgePrepConstants.spoonCost,
      autoRunnable: calendarEdgePrepConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: calendarEdgePrepConstants.maxPerDay,
      cooldownMinutes: calendarEdgePrepConstants.cooldownMinutes,
      preview: ["pull the event context", "show wanted outcome", "prep notes"],
    };
  }

  /** Journal, newest last. */
  history(): readonly CalendarEdgePrepRunLog[] {
    return [...this.journal];
  }

  /** Total runs. */
  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition instance. */
export const calendarEdgePrepPlaybook: Playbook = CalendarEdgePrepRunner.definition();
