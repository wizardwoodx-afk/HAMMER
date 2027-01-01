/**
 * Playbook: Subscription Scan
 *
 * Playbook "subscription-scan" — quarterly subscription waste check.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the subscription-scan playbook. */
export const subscriptionScanConstants = {
  /** Priority when fired. */
  priority: 4,
  /** Spoon cost of full execution. */
  spoonCost: 0.5,
  /** Minimum minutes between proposals. */
  cooldownMinutes: 10080,
  /** Max proposals per day. */
  maxPerDay: 3,
  /** Whether this playbook may auto-run when risk is low. */
  autoRunnable: true,
  /** Execution steps with guards. */
  steps: [
    { index: 0, action: "list recurring charges", guard: 'always', undo: 'none' },
    { index: 1, action: "flag unused", guard: 'previous_done', undo: 'none' },
    { index: 2, action: "propose cancels", guard: 'previous_done', undo: 'reversible' },
  ],
} as const;

/** A single executed step record (for the playbook journal). */
export interface SubscriptionScanStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
  readonly note: string;
}

/** Execution journal for one run of the playbook. */
export interface SubscriptionScanRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly SubscriptionScanStepRecord[];
  readonly succeeded: boolean;
  readonly spoonsSpent: number;
}

/**
 * SubscriptionScanRunner — executes the subscription-scan playbook steps with guards and journaling.
 * The proactive engine proposes; runners execute after acceptance.
 */
export class SubscriptionScanRunner {
  readonly id = 'subscription-scan';
  private readonly journal: SubscriptionScanRunLog[] = [];
  private runs = 0;

  /** Run the playbook. Each step is guarded by the previous one finishing. */
  run(now = Date.now()): SubscriptionScanRunLog {
    this.runs++;
    const records: SubscriptionScanStepRecord[] = [];
    let succeeded = true;
    let spent = 0;

    for (const step of subscriptionScanConstants.steps) {
      if (step.guard === 'previous_done' && !succeeded) break;
      const startedAt = now + records.length * 100;
      const ok = this.executeStep(step.action);
      spent += 0.5 / subscriptionScanConstants.steps.length;
      records.push({
        index: step.index,
        action: step.action,
        startedAt,
        finishedAt: startedAt + 910,
        ok,
        note: ok ? 'done' : 'guard failed',
      });
      succeeded = succeeded && ok;
    }

    const log: SubscriptionScanRunLog = {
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
      id: 'subscription-scan',
      title: "Subscription Scan",
      description: "quarterly subscription waste check",
      triggerIds: ['midweek.cadence'],
      priority: subscriptionScanConstants.priority,
      spoonCost: subscriptionScanConstants.spoonCost,
      autoRunnable: subscriptionScanConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: subscriptionScanConstants.maxPerDay,
      cooldownMinutes: subscriptionScanConstants.cooldownMinutes,
      preview: ["list recurring charges", "flag unused", "propose cancels"],
    };
  }

  /** Journal, newest last. */
  history(): readonly SubscriptionScanRunLog[] {
    return [...this.journal];
  }

  /** Total runs. */
  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition instance. */
export const subscriptionScanPlaybook: Playbook = SubscriptionScanRunner.definition();
