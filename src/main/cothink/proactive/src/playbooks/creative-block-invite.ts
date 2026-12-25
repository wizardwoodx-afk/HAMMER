/**
 * Playbook: Creative Block Invite
 *
 * Playbook "creative-block-invite" — creative projects get their block.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the creative-block-invite playbook. */
export const creativeBlockInviteConstants = {
  /** Priority when fired. */
  priority: 4,
  /** Spoon cost of full execution. */
  spoonCost: 0.5,
  /** Minimum minutes between proposals. */
  cooldownMinutes: 720,
  /** Max proposals per day. */
  maxPerDay: 3,
  /** Whether this playbook may auto-run when risk is low. */
  autoRunnable: true,
  /** Execution steps with guards. */
  steps: [
    { index: 0, action: "find the project", guard: 'always', undo: 'none' },
    { index: 1, action: "invite the block", guard: 'previous_done', undo: 'reversible' },
  ],
} as const;

/** A single executed step record (for the playbook journal). */
export interface CreativeBlockInviteStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
  readonly note: string;
}

/** Execution journal for one run of the playbook. */
export interface CreativeBlockInviteRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly CreativeBlockInviteStepRecord[];
  readonly succeeded: boolean;
  readonly spoonsSpent: number;
}

/**
 * CreativeBlockInviteRunner — executes the creative-block-invite playbook steps with guards and journaling.
 * The proactive engine proposes; runners execute after acceptance.
 */
export class CreativeBlockInviteRunner {
  readonly id = 'creative-block-invite';
  private readonly journal: CreativeBlockInviteRunLog[] = [];
  private runs = 0;

  /** Run the playbook. Each step is guarded by the previous one finishing. */
  run(now = Date.now()): CreativeBlockInviteRunLog {
    this.runs++;
    const records: CreativeBlockInviteStepRecord[] = [];
    let succeeded = true;
    let spent = 0;

    for (const step of creativeBlockInviteConstants.steps) {
      if (step.guard === 'previous_done' && !succeeded) break;
      const startedAt = now + records.length * 100;
      const ok = this.executeStep(step.action);
      spent += 0.5 / creativeBlockInviteConstants.steps.length;
      records.push({
        index: step.index,
        action: step.action,
        startedAt,
        finishedAt: startedAt + 353,
        ok,
        note: ok ? 'done' : 'guard failed',
      });
      succeeded = succeeded && ok;
    }

    const log: CreativeBlockInviteRunLog = {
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
      id: 'creative-block-invite',
      title: "Creative Block Invite",
      description: "creative projects get their block",
      triggerIds: ['energy.peak.window'],
      priority: creativeBlockInviteConstants.priority,
      spoonCost: creativeBlockInviteConstants.spoonCost,
      autoRunnable: creativeBlockInviteConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: creativeBlockInviteConstants.maxPerDay,
      cooldownMinutes: creativeBlockInviteConstants.cooldownMinutes,
      preview: ["find the project", "invite the block"],
    };
  }

  /** Journal, newest last. */
  history(): readonly CreativeBlockInviteRunLog[] {
    return [...this.journal];
  }

  /** Total runs. */
  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition instance. */
export const creativeBlockInvitePlaybook: Playbook = CreativeBlockInviteRunner.definition();
