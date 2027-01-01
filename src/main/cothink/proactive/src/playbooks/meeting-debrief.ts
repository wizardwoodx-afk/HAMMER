/**
 * Playbook: Meeting Debrief
 *
 * Playbook "meeting-debrief" — meetings get a sixty-second debrief.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the meeting-debrief playbook. */
export const meetingDebriefConstants = {
  /** Priority when fired. */
  priority: 3,
  /** Spoon cost of full execution. */
  spoonCost: 0.5,
  /** Minimum minutes between proposals. */
  cooldownMinutes: 60,
  /** Max proposals per day. */
  maxPerDay: 2,
  /** Whether this playbook may auto-run when risk is low. */
  autoRunnable: false,
  /** Execution steps with guards. */
  steps: [
    { index: 0, action: "extract decisions", guard: 'always', undo: 'none' },
    { index: 1, action: "extract action items", guard: 'previous_done', undo: 'none' },
    { index: 2, action: "file to memory", guard: 'previous_done', undo: 'reversible' },
  ],
} as const;

/** A single executed step record (for the playbook journal). */
export interface MeetingDebriefStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
  readonly note: string;
}

/** Execution journal for one run of the playbook. */
export interface MeetingDebriefRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly MeetingDebriefStepRecord[];
  readonly succeeded: boolean;
  readonly spoonsSpent: number;
}

/**
 * MeetingDebriefRunner — executes the meeting-debrief playbook steps with guards and journaling.
 * The proactive engine proposes; runners execute after acceptance.
 */
export class MeetingDebriefRunner {
  readonly id = 'meeting-debrief';
  private readonly journal: MeetingDebriefRunLog[] = [];
  private runs = 0;

  /** Run the playbook. Each step is guarded by the previous one finishing. */
  run(now = Date.now()): MeetingDebriefRunLog {
    this.runs++;
    const records: MeetingDebriefStepRecord[] = [];
    let succeeded = true;
    let spent = 0;

    for (const step of meetingDebriefConstants.steps) {
      if (step.guard === 'previous_done' && !succeeded) break;
      const startedAt = now + records.length * 100;
      const ok = this.executeStep(step.action);
      spent += 0.5 / meetingDebriefConstants.steps.length;
      records.push({
        index: step.index,
        action: step.action,
        startedAt,
        finishedAt: startedAt + 1740,
        ok,
        note: ok ? 'done' : 'guard failed',
      });
      succeeded = succeeded && ok;
    }

    const log: MeetingDebriefRunLog = {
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
      id: 'meeting-debrief',
      title: "Meeting Debrief",
      description: "meetings get a sixty-second debrief",
      triggerIds: ['calendar.edge.approaching'],
      priority: meetingDebriefConstants.priority,
      spoonCost: meetingDebriefConstants.spoonCost,
      autoRunnable: meetingDebriefConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: meetingDebriefConstants.maxPerDay,
      cooldownMinutes: meetingDebriefConstants.cooldownMinutes,
      preview: ["extract decisions", "extract action items", "file to memory"],
    };
  }

  /** Journal, newest last. */
  history(): readonly MeetingDebriefRunLog[] {
    return [...this.journal];
  }

  /** Total runs. */
  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition instance. */
export const meetingDebriefPlaybook: Playbook = MeetingDebriefRunner.definition();
