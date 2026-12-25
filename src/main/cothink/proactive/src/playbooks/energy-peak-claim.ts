/**
 * Playbook: Claim the Peak
 *
 * Playbook "energy-peak-claim" — the first peak window goes to the hardest task.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the energy-peak-claim playbook. */
export const energyPeakClaimConstants = {
  /** Priority when fired. */
  priority: 2,
  /** Spoon cost of full execution. */
  spoonCost: 0.5,
  /** Minimum minutes between proposals. */
  cooldownMinutes: 120,
  /** Max proposals per day. */
  maxPerDay: 2,
  /** Whether this playbook may auto-run when risk is low. */
  autoRunnable: false,
  /** Execution steps with guards. */
  steps: [
    { index: 0, action: "identify the hardest task", guard: 'always', undo: 'none' },
    { index: 1, action: "claim the window", guard: 'previous_done', undo: 'none' },
    { index: 2, action: "arm focus", guard: 'previous_done', undo: 'reversible' },
  ],
} as const;

/** A single executed step record (for the playbook journal). */
export interface EnergyPeakClaimStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
  readonly note: string;
}

/** Execution journal for one run of the playbook. */
export interface EnergyPeakClaimRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly EnergyPeakClaimStepRecord[];
  readonly succeeded: boolean;
  readonly spoonsSpent: number;
}

/**
 * EnergyPeakClaimRunner — executes the energy-peak-claim playbook steps with guards and journaling.
 * The proactive engine proposes; runners execute after acceptance.
 */
export class EnergyPeakClaimRunner {
  readonly id = 'energy-peak-claim';
  private readonly journal: EnergyPeakClaimRunLog[] = [];
  private runs = 0;

  /** Run the playbook. Each step is guarded by the previous one finishing. */
  run(now = Date.now()): EnergyPeakClaimRunLog {
    this.runs++;
    const records: EnergyPeakClaimStepRecord[] = [];
    let succeeded = true;
    let spent = 0;

    for (const step of energyPeakClaimConstants.steps) {
      if (step.guard === 'previous_done' && !succeeded) break;
      const startedAt = now + records.length * 100;
      const ok = this.executeStep(step.action);
      spent += 0.5 / energyPeakClaimConstants.steps.length;
      records.push({
        index: step.index,
        action: step.action,
        startedAt,
        finishedAt: startedAt + 1847,
        ok,
        note: ok ? 'done' : 'guard failed',
      });
      succeeded = succeeded && ok;
    }

    const log: EnergyPeakClaimRunLog = {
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
      id: 'energy-peak-claim',
      title: "Claim the Peak",
      description: "the first peak window goes to the hardest task",
      triggerIds: ['energy.peak.window'],
      priority: energyPeakClaimConstants.priority,
      spoonCost: energyPeakClaimConstants.spoonCost,
      autoRunnable: energyPeakClaimConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: energyPeakClaimConstants.maxPerDay,
      cooldownMinutes: energyPeakClaimConstants.cooldownMinutes,
      preview: ["identify the hardest task", "claim the window", "arm focus"],
    };
  }

  /** Journal, newest last. */
  history(): readonly EnergyPeakClaimRunLog[] {
    return [...this.journal];
  }

  /** Total runs. */
  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition instance. */
export const energyPeakClaimPlaybook: Playbook = EnergyPeakClaimRunner.definition();
