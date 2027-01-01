/**
 * Playbook: Offer a Focus Block
 *
 * Playbook "focus-block-offer" — after a block ends, momentum gets an offer.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the focus-block-offer playbook. */
export const focusBlockOfferConstants = {
  /** Priority when fired. */
  priority: 3,
  /** Spoon cost of full execution. */
  spoonCost: 0.5,
  /** Minimum minutes between proposals. */
  cooldownMinutes: 90,
  /** Max proposals per day. */
  maxPerDay: 3,
  /** Whether this playbook may auto-run when risk is low. */
  autoRunnable: false,
  /** Execution steps with guards. */
  steps: [
    { index: 0, action: "check energy", guard: 'always', undo: 'none' },
    { index: 1, action: "offer the next block", guard: 'previous_done', undo: 'none' },
    { index: 2, action: "arm if accepted", guard: 'previous_done', undo: 'reversible' },
  ],
} as const;

/** A single executed step record (for the playbook journal). */
export interface FocusBlockOfferStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
  readonly note: string;
}

/** Execution journal for one run of the playbook. */
export interface FocusBlockOfferRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly FocusBlockOfferStepRecord[];
  readonly succeeded: boolean;
  readonly spoonsSpent: number;
}

/**
 * FocusBlockOfferRunner — executes the focus-block-offer playbook steps with guards and journaling.
 * The proactive engine proposes; runners execute after acceptance.
 */
export class FocusBlockOfferRunner {
  readonly id = 'focus-block-offer';
  private readonly journal: FocusBlockOfferRunLog[] = [];
  private runs = 0;

  /** Run the playbook. Each step is guarded by the previous one finishing. */
  run(now = Date.now()): FocusBlockOfferRunLog {
    this.runs++;
    const records: FocusBlockOfferStepRecord[] = [];
    let succeeded = true;
    let spent = 0;

    for (const step of focusBlockOfferConstants.steps) {
      if (step.guard === 'previous_done' && !succeeded) break;
      const startedAt = now + records.length * 100;
      const ok = this.executeStep(step.action);
      spent += 0.5 / focusBlockOfferConstants.steps.length;
      records.push({
        index: step.index,
        action: step.action,
        startedAt,
        finishedAt: startedAt + 1259,
        ok,
        note: ok ? 'done' : 'guard failed',
      });
      succeeded = succeeded && ok;
    }

    const log: FocusBlockOfferRunLog = {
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
      id: 'focus-block-offer',
      title: "Offer a Focus Block",
      description: "after a block ends, momentum gets an offer",
      triggerIds: ['focus.block.ended'],
      priority: focusBlockOfferConstants.priority,
      spoonCost: focusBlockOfferConstants.spoonCost,
      autoRunnable: focusBlockOfferConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: focusBlockOfferConstants.maxPerDay,
      cooldownMinutes: focusBlockOfferConstants.cooldownMinutes,
      preview: ["check energy", "offer the next block", "arm if accepted"],
    };
  }

  /** Journal, newest last. */
  history(): readonly FocusBlockOfferRunLog[] {
    return [...this.journal];
  }

  /** Total runs. */
  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition instance. */
export const focusBlockOfferPlaybook: Playbook = FocusBlockOfferRunner.definition();
