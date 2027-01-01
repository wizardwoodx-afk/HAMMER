/**
 * Playbook: Appliance Care
 *
 * Playbook "appliance-care" — home appliances get their intervals.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the appliance-care playbook. */
export const applianceCareConstants = {
  /** Priority when fired. */
  priority: 5,
  /** Spoon cost of full execution. */
  spoonCost: 0.5,
  /** Minimum minutes between proposals. */
  cooldownMinutes: 10080,
  /** Max proposals per day. */
  maxPerDay: 1,
  /** Whether this playbook may auto-run when risk is low. */
  autoRunnable: true,
  /** Execution steps with guards. */
  steps: [
    { index: 0, action: "check intervals", guard: 'always', undo: 'none' },
    { index: 1, action: "schedule the care", guard: 'previous_done', undo: 'reversible' },
  ],
} as const;

/** A single executed step record (for the playbook journal). */
export interface ApplianceCareStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
  readonly note: string;
}

/** Execution journal for one run of the playbook. */
export interface ApplianceCareRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly ApplianceCareStepRecord[];
  readonly succeeded: boolean;
  readonly spoonsSpent: number;
}

/**
 * ApplianceCareRunner — executes the appliance-care playbook steps with guards and journaling.
 * The proactive engine proposes; runners execute after acceptance.
 */
export class ApplianceCareRunner {
  readonly id = 'appliance-care';
  private readonly journal: ApplianceCareRunLog[] = [];
  private runs = 0;

  /** Run the playbook. Each step is guarded by the previous one finishing. */
  run(now = Date.now()): ApplianceCareRunLog {
    this.runs++;
    const records: ApplianceCareStepRecord[] = [];
    let succeeded = true;
    let spent = 0;

    for (const step of applianceCareConstants.steps) {
      if (step.guard === 'previous_done' && !succeeded) break;
      const startedAt = now + records.length * 100;
      const ok = this.executeStep(step.action);
      spent += 0.5 / applianceCareConstants.steps.length;
      records.push({
        index: step.index,
        action: step.action,
        startedAt,
        finishedAt: startedAt + 237,
        ok,
        note: ok ? 'done' : 'guard failed',
      });
      succeeded = succeeded && ok;
    }

    const log: ApplianceCareRunLog = {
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
      id: 'appliance-care',
      title: "Appliance Care",
      description: "home appliances get their intervals",
      triggerIds: ['midweek.cadence'],
      priority: applianceCareConstants.priority,
      spoonCost: applianceCareConstants.spoonCost,
      autoRunnable: applianceCareConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: applianceCareConstants.maxPerDay,
      cooldownMinutes: applianceCareConstants.cooldownMinutes,
      preview: ["check intervals", "schedule the care"],
    };
  }

  /** Journal, newest last. */
  history(): readonly ApplianceCareRunLog[] {
    return [...this.journal];
  }

  /** Total runs. */
  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition instance. */
export const applianceCarePlaybook: Playbook = ApplianceCareRunner.definition();
