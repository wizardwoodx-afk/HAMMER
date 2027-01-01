/**
 * Playbook: Guard the Project Block
 *
 * Playbook "project-block-guard" — side projects get their protected block.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the project-block-guard playbook. */
export const projectBlockGuardConstants = {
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
    { index: 0, action: "find the window", guard: 'always', undo: 'none' },
    { index: 1, action: "arm the block", guard: 'previous_done', undo: 'none' },
    { index: 2, action: "guard interruptions", guard: 'previous_done', undo: 'reversible' },
  ],
} as const;

/** A single executed step record (for the playbook journal). */
export interface ProjectBlockGuardStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
  readonly note: string;
}

/** Execution journal for one run of the playbook. */
export interface ProjectBlockGuardRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly ProjectBlockGuardStepRecord[];
  readonly succeeded: boolean;
  readonly spoonsSpent: number;
}

/**
 * ProjectBlockGuardRunner — executes the project-block-guard playbook steps with guards and journaling.
 * The proactive engine proposes; runners execute after acceptance.
 */
export class ProjectBlockGuardRunner {
  readonly id = 'project-block-guard';
  private readonly journal: ProjectBlockGuardRunLog[] = [];
  private runs = 0;

  /** Run the playbook. Each step is guarded by the previous one finishing. */
  run(now = Date.now()): ProjectBlockGuardRunLog {
    this.runs++;
    const records: ProjectBlockGuardStepRecord[] = [];
    let succeeded = true;
    let spent = 0;

    for (const step of projectBlockGuardConstants.steps) {
      if (step.guard === 'previous_done' && !succeeded) break;
      const startedAt = now + records.length * 100;
      const ok = this.executeStep(step.action);
      spent += 0.5 / projectBlockGuardConstants.steps.length;
      records.push({
        index: step.index,
        action: step.action,
        startedAt,
        finishedAt: startedAt + 1283,
        ok,
        note: ok ? 'done' : 'guard failed',
      });
      succeeded = succeeded && ok;
    }

    const log: ProjectBlockGuardRunLog = {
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
      id: 'project-block-guard',
      title: "Guard the Project Block",
      description: "side projects get their protected block",
      triggerIds: ['energy.peak.window'],
      priority: projectBlockGuardConstants.priority,
      spoonCost: projectBlockGuardConstants.spoonCost,
      autoRunnable: projectBlockGuardConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: projectBlockGuardConstants.maxPerDay,
      cooldownMinutes: projectBlockGuardConstants.cooldownMinutes,
      preview: ["find the window", "arm the block", "guard interruptions"],
    };
  }

  /** Journal, newest last. */
  history(): readonly ProjectBlockGuardRunLog[] {
    return [...this.journal];
  }

  /** Total runs. */
  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition instance. */
export const projectBlockGuardPlaybook: Playbook = ProjectBlockGuardRunner.definition();
