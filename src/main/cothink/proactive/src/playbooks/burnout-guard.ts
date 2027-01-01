/**
 * Playbook: Burnout Guard
 *
 * Playbook "burnout-guard" — three heavy days trigger the circuit breaker.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the burnout-guard playbook. */
export const burnoutGuardConstants = {
  /** Priority when fired. */
  priority: 1,
  /** Spoon cost of full execution. */
  spoonCost: 0.5,
  /** Minimum minutes between proposals. */
  cooldownMinutes: 720,
  /** Max proposals per day. */
  maxPerDay: 2,
  /** Whether this playbook may auto-run when risk is low. */
  autoRunnable: false,
  /** Execution steps with guards. */
  steps: [
    { index: 0, action: "assess the pattern", guard: 'always', undo: 'none' },
    { index: 1, action: "prescribe recovery", guard: 'previous_done', undo: 'none' },
    { index: 2, action: "block the evening", guard: 'previous_done', undo: 'reversible' },
  ],
} as const;

/** A single executed step record (for the playbook journal). */
export interface BurnoutGuardStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
  readonly note: string;
}

/** Execution journal for one run of the playbook. */
export interface BurnoutGuardRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly BurnoutGuardStepRecord[];
  readonly succeeded: boolean;
  readonly spoonsSpent: number;
}

/**
 * BurnoutGuardRunner — executes the burnout-guard playbook steps with guards and journaling.
 * The proactive engine proposes; runners execute after acceptance.
 */
export class BurnoutGuardRunner {
  readonly id = 'burnout-guard';
  private readonly journal: BurnoutGuardRunLog[] = [];
  private runs = 0;

  /** Run the playbook. Each step is guarded by the previous one finishing. */
  run(now = Date.now()): BurnoutGuardRunLog {
    this.runs++;
    const records: BurnoutGuardStepRecord[] = [];
    let succeeded = true;
    let spent = 0;

    for (const step of burnoutGuardConstants.steps) {
      if (step.guard === 'previous_done' && !succeeded) break;
      const startedAt = now + records.length * 100;
      const ok = this.executeStep(step.action);
      spent += 0.5 / burnoutGuardConstants.steps.length;
      records.push({
        index: step.index,
        action: step.action,
        startedAt,
        finishedAt: startedAt + 1291,
        ok,
        note: ok ? 'done' : 'guard failed',
      });
      succeeded = succeeded && ok;
    }

    const log: BurnoutGuardRunLog = {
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
      id: 'burnout-guard',
      title: "Burnout Guard",
      description: "three heavy days trigger the circuit breaker",
      triggerIds: ['energy.low.warning'],
      priority: burnoutGuardConstants.priority,
      spoonCost: burnoutGuardConstants.spoonCost,
      autoRunnable: burnoutGuardConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: burnoutGuardConstants.maxPerDay,
      cooldownMinutes: burnoutGuardConstants.cooldownMinutes,
      preview: ["assess the pattern", "prescribe recovery", "block the evening"],
    };
  }

  /** Journal, newest last. */
  history(): readonly BurnoutGuardRunLog[] {
    return [...this.journal];
  }

  /** Total runs. */
  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition instance. */
export const burnoutGuardPlaybook: Playbook = BurnoutGuardRunner.definition();
