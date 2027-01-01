/**
 * Playbook: Organize Call Notes
 *
 * Playbook "call-notes-organize" — call transcripts get structured nightly.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the call-notes-organize playbook. */
export const callNotesOrganizeConstants = {
  /** Priority when fired. */
  priority: 3,
  /** Spoon cost of full execution. */
  spoonCost: 0.5,
  /** Minimum minutes between proposals. */
  cooldownMinutes: 720,
  /** Max proposals per day. */
  maxPerDay: 1,
  /** Whether this playbook may auto-run when risk is low. */
  autoRunnable: false,
  /** Execution steps with guards. */
  steps: [
    { index: 0, action: "segment the transcript", guard: 'always', undo: 'none' },
    { index: 1, action: "extract commitments", guard: 'previous_done', undo: 'none' },
    { index: 2, action: "link to people", guard: 'previous_done', undo: 'reversible' },
  ],
} as const;

/** A single executed step record (for the playbook journal). */
export interface CallNotesOrganizeStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
  readonly note: string;
}

/** Execution journal for one run of the playbook. */
export interface CallNotesOrganizeRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly CallNotesOrganizeStepRecord[];
  readonly succeeded: boolean;
  readonly spoonsSpent: number;
}

/**
 * CallNotesOrganizeRunner — executes the call-notes-organize playbook steps with guards and journaling.
 * The proactive engine proposes; runners execute after acceptance.
 */
export class CallNotesOrganizeRunner {
  readonly id = 'call-notes-organize';
  private readonly journal: CallNotesOrganizeRunLog[] = [];
  private runs = 0;

  /** Run the playbook. Each step is guarded by the previous one finishing. */
  run(now = Date.now()): CallNotesOrganizeRunLog {
    this.runs++;
    const records: CallNotesOrganizeStepRecord[] = [];
    let succeeded = true;
    let spent = 0;

    for (const step of callNotesOrganizeConstants.steps) {
      if (step.guard === 'previous_done' && !succeeded) break;
      const startedAt = now + records.length * 100;
      const ok = this.executeStep(step.action);
      spent += 0.5 / callNotesOrganizeConstants.steps.length;
      records.push({
        index: step.index,
        action: step.action,
        startedAt,
        finishedAt: startedAt + 1023,
        ok,
        note: ok ? 'done' : 'guard failed',
      });
      succeeded = succeeded && ok;
    }

    const log: CallNotesOrganizeRunLog = {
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
      id: 'call-notes-organize',
      title: "Organize Call Notes",
      description: "call transcripts get structured nightly",
      triggerIds: ['evening.review.window'],
      priority: callNotesOrganizeConstants.priority,
      spoonCost: callNotesOrganizeConstants.spoonCost,
      autoRunnable: callNotesOrganizeConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: callNotesOrganizeConstants.maxPerDay,
      cooldownMinutes: callNotesOrganizeConstants.cooldownMinutes,
      preview: ["segment the transcript", "extract commitments", "link to people"],
    };
  }

  /** Journal, newest last. */
  history(): readonly CallNotesOrganizeRunLog[] {
    return [...this.journal];
  }

  /** Total runs. */
  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition instance. */
export const callNotesOrganizePlaybook: Playbook = CallNotesOrganizeRunner.definition();
