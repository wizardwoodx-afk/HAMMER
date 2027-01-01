/**
 * Playbook: Backup Verification
 *
 * Playbook "backup-verify" — backups get verified monthly.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the backup-verify playbook. */
export const backupVerifyConstants = {
  /** Priority when fired. */
  priority: 4,
  /** Spoon cost of full execution. */
  spoonCost: 0.5,
  /** Minimum minutes between proposals. */
  cooldownMinutes: 43200,
  /** Max proposals per day. */
  maxPerDay: 1,
  /** Whether this playbook may auto-run when risk is low. */
  autoRunnable: true,
  /** Execution steps with guards. */
  steps: [
    { index: 0, action: "run the backup", guard: 'always', undo: 'none' },
    { index: 1, action: "test restore", guard: 'previous_done', undo: 'none' },
    { index: 2, action: "log the result", guard: 'previous_done', undo: 'reversible' },
  ],
} as const;

/** A single executed step record (for the playbook journal). */
export interface BackupVerifyStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
  readonly note: string;
}

/** Execution journal for one run of the playbook. */
export interface BackupVerifyRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly BackupVerifyStepRecord[];
  readonly succeeded: boolean;
  readonly spoonsSpent: number;
}

/**
 * BackupVerifyRunner — executes the backup-verify playbook steps with guards and journaling.
 * The proactive engine proposes; runners execute after acceptance.
 */
export class BackupVerifyRunner {
  readonly id = 'backup-verify';
  private readonly journal: BackupVerifyRunLog[] = [];
  private runs = 0;

  /** Run the playbook. Each step is guarded by the previous one finishing. */
  run(now = Date.now()): BackupVerifyRunLog {
    this.runs++;
    const records: BackupVerifyStepRecord[] = [];
    let succeeded = true;
    let spent = 0;

    for (const step of backupVerifyConstants.steps) {
      if (step.guard === 'previous_done' && !succeeded) break;
      const startedAt = now + records.length * 100;
      const ok = this.executeStep(step.action);
      spent += 0.5 / backupVerifyConstants.steps.length;
      records.push({
        index: step.index,
        action: step.action,
        startedAt,
        finishedAt: startedAt + 850,
        ok,
        note: ok ? 'done' : 'guard failed',
      });
      succeeded = succeeded && ok;
    }

    const log: BackupVerifyRunLog = {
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
      id: 'backup-verify',
      title: "Backup Verification",
      description: "backups get verified monthly",
      triggerIds: ['midweek.cadence'],
      priority: backupVerifyConstants.priority,
      spoonCost: backupVerifyConstants.spoonCost,
      autoRunnable: backupVerifyConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: backupVerifyConstants.maxPerDay,
      cooldownMinutes: backupVerifyConstants.cooldownMinutes,
      preview: ["run the backup", "test restore", "log the result"],
    };
  }

  /** Journal, newest last. */
  history(): readonly BackupVerifyRunLog[] {
    return [...this.journal];
  }

  /** Total runs. */
  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition instance. */
export const backupVerifyPlaybook: Playbook = BackupVerifyRunner.definition();
