/**
 * Playbook: Meditation Invite
 *
 * Playbook "meditation-invite" — stress signals get a sit invitation.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the meditation-invite playbook. */
export const meditationInviteConstants = {
  /** Priority when fired. */
  priority: 4,
  /** Spoon cost of full execution. */
  spoonCost: 0.25,
  /** Minimum minutes between proposals. */
  cooldownMinutes: 720,
  /** Max proposals per day. */
  maxPerDay: 2,
  /** Whether this playbook may auto-run when risk is low. */
  autoRunnable: true,
  /** Execution steps with guards. */
  steps: [
    { index: 0, action: "detect stress signals", guard: 'always', undo: 'none' },
    { index: 1, action: "invite the sit", guard: 'previous_done', undo: 'reversible' },
  ],
} as const;

/** A single executed step record (for the playbook journal). */
export interface MeditationInviteStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
  readonly note: string;
}

/** Execution journal for one run of the playbook. */
export interface MeditationInviteRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly MeditationInviteStepRecord[];
  readonly succeeded: boolean;
  readonly spoonsSpent: number;
}

/**
 * MeditationInviteRunner — executes the meditation-invite playbook steps with guards and journaling.
 * The proactive engine proposes; runners execute after acceptance.
 */
export class MeditationInviteRunner {
  readonly id = 'meditation-invite';
  private readonly journal: MeditationInviteRunLog[] = [];
  private runs = 0;

  /** Run the playbook. Each step is guarded by the previous one finishing. */
  run(now = Date.now()): MeditationInviteRunLog {
    this.runs++;
    const records: MeditationInviteStepRecord[] = [];
    let succeeded = true;
    let spent = 0;

    for (const step of meditationInviteConstants.steps) {
      if (step.guard === 'previous_done' && !succeeded) break;
      const startedAt = now + records.length * 100;
      const ok = this.executeStep(step.action);
      spent += 0.25 / meditationInviteConstants.steps.length;
      records.push({
        index: step.index,
        action: step.action,
        startedAt,
        finishedAt: startedAt + 787,
        ok,
        note: ok ? 'done' : 'guard failed',
      });
      succeeded = succeeded && ok;
    }

    const log: MeditationInviteRunLog = {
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
      id: 'meditation-invite',
      title: "Meditation Invite",
      description: "stress signals get a sit invitation",
      triggerIds: ['energy.low.warning'],
      priority: meditationInviteConstants.priority,
      spoonCost: meditationInviteConstants.spoonCost,
      autoRunnable: meditationInviteConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: meditationInviteConstants.maxPerDay,
      cooldownMinutes: meditationInviteConstants.cooldownMinutes,
      preview: ["detect stress signals", "invite the sit"],
    };
  }

  /** Journal, newest last. */
  history(): readonly MeditationInviteRunLog[] {
    return [...this.journal];
  }

  /** Total runs. */
  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition instance. */
export const meditationInvitePlaybook: Playbook = MeditationInviteRunner.definition();
