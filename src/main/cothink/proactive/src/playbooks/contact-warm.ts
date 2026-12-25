/**
 * Playbook: Warm a Cold Contact
 *
 * Playbook "contact-warm" — one cold contact per week gets a ping.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the contact-warm playbook. */
export const contactWarmConstants = {
  /** Priority when fired. */
  priority: 4,
  /** Spoon cost of full execution. */
  spoonCost: 0.25,
  /** Minimum minutes between proposals. */
  cooldownMinutes: 1440,
  /** Max proposals per day. */
  maxPerDay: 1,
  /** Whether this playbook may auto-run when risk is low. */
  autoRunnable: true,
  /** Execution steps with guards. */
  steps: [
    { index: 0, action: "pick the coldest contact", guard: 'always', undo: 'none' },
    { index: 1, action: "draft the ping", guard: 'previous_done', undo: 'none' },
    { index: 2, action: "send after approval", guard: 'previous_done', undo: 'reversible' },
  ],
} as const;

/** A single executed step record (for the playbook journal). */
export interface ContactWarmStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
  readonly note: string;
}

/** Execution journal for one run of the playbook. */
export interface ContactWarmRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly ContactWarmStepRecord[];
  readonly succeeded: boolean;
  readonly spoonsSpent: number;
}

/**
 * ContactWarmRunner — executes the contact-warm playbook steps with guards and journaling.
 * The proactive engine proposes; runners execute after acceptance.
 */
export class ContactWarmRunner {
  readonly id = 'contact-warm';
  private readonly journal: ContactWarmRunLog[] = [];
  private runs = 0;

  /** Run the playbook. Each step is guarded by the previous one finishing. */
  run(now = Date.now()): ContactWarmRunLog {
    this.runs++;
    const records: ContactWarmStepRecord[] = [];
    let succeeded = true;
    let spent = 0;

    for (const step of contactWarmConstants.steps) {
      if (step.guard === 'previous_done' && !succeeded) break;
      const startedAt = now + records.length * 100;
      const ok = this.executeStep(step.action);
      spent += 0.25 / contactWarmConstants.steps.length;
      records.push({
        index: step.index,
        action: step.action,
        startedAt,
        finishedAt: startedAt + 1466,
        ok,
        note: ok ? 'done' : 'guard failed',
      });
      succeeded = succeeded && ok;
    }

    const log: ContactWarmRunLog = {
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
      id: 'contact-warm',
      title: "Warm a Cold Contact",
      description: "one cold contact per week gets a ping",
      triggerIds: ['stalled.no.interaction'],
      priority: contactWarmConstants.priority,
      spoonCost: contactWarmConstants.spoonCost,
      autoRunnable: contactWarmConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: contactWarmConstants.maxPerDay,
      cooldownMinutes: contactWarmConstants.cooldownMinutes,
      preview: ["pick the coldest contact", "draft the ping", "send after approval"],
    };
  }

  /** Journal, newest last. */
  history(): readonly ContactWarmRunLog[] {
    return [...this.journal];
  }

  /** Total runs. */
  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition instance. */
export const contactWarmPlaybook: Playbook = ContactWarmRunner.definition();
