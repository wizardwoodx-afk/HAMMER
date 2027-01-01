// orchestrator/recovery.ts — boot-time durable mission recovery.

/**
 * Crash-recovery half of the mission contract. After a process restart the
 * store can hold missions that were mid-flight when the process stopped. This
 * module inspects every non-terminal, non-draft mission and re-arms stale
 * in-flight work so a restart never orphans running steps:
 *
 *   active + in-flight step (running / waiting_human)
 *        -> in-flight steps reset to pending; the mission stays active and
 *           runnable; the recovery is journaled (recoveryCount,
 *           lastRecoveredAt) and announced via a mission.recovered event.
 *   active + no in-flight step
 *        -> already runnable: re-enqueued (resumed), journal unchanged.
 *   paused
 *        -> held for an explicit resume unless the persisted policy passed as
 *           `resumePaused` allows automatic resumption.
 *   draft / completed / failed / aborted / archived
 *        -> untouched.
 *
 * Settled steps (succeeded / failed / skipped / cancelled) are never replayed.
 * Every read goes through the injected store and time comes only from the
 * injected clock, so the sweep is deterministic and free of wall-clock reads.
 * A second sweep is a no-op on state: re-armed steps are pending, so the same
 * mission is reported as resumed instead of recovered and the journal is not
 * advanced again.
 */

import type { MissionStatus } from '../shared/domainConstants';
import { createDeferredStartQueue, type DeferredStartQueue, type MissionStart } from './deferred';
import {
  ok,
  type MissionRecord,
  type MissionTaskRecord,
  type MissionTaskStatus,
  type OrchestratorDeps,
  type Result,
} from './types';

/** Observer surface, structurally identical to the scheduler event sink. */
export interface RecoveryEvents {
  record?(event: string, fields: Record<string, string | number>): void;
}

/** Read-only projection of a side effect already recorded on a mission. */
export interface RecordedStepEffect {
  readonly effectKey: string;
  readonly missionId: string;
  readonly stepId: string;
  readonly tool: string;
  readonly summary: string;
  readonly completedAt: string;
}

/** Narrow lookup the replay path uses to consult the effect journal. */
export interface RecordedEffectsLookup {
  byMission(missionId: string, limit?: number): Promise<Result<readonly RecordedStepEffect[]>>;
}

/** Everything the recovery sweep needs from its host. */
export interface RecoveryDeps {
  readonly deps: OrchestratorDeps;
  readonly events?: RecoveryEvents;
  /** Releases a recovered mission into the host scheduler. Omitted today. */
  readonly startMission?: MissionStart;
  /** Read-only journal lookup for replay; never consulted by the sweep. */
  readonly stepEffects?: RecordedEffectsLookup;
}

/** Options for one sweep. `resumePaused` carries the persisted resume policy. */
export interface RecoveryOptions {
  /** Resume paused missions automatically when the persisted policy allows it. */
  readonly resumePaused?: boolean;
  /**
   * Park every recovered/resumed mission behind the startup barrier instead of
   * starting it immediately. Counters and events stay identical; only the
   * start scheduling moves to `flushDeferredStarts`.
   */
  readonly deferStart?: boolean;
}

/** Tallies from one boot-time recovery sweep. */
export interface MissionRecoveryReport {
  readonly resumed: number;
  readonly recovered: number;
  readonly held: number;
  /** Non-terminal, non-draft missions inspected. */
  readonly inspected: number;
}

/** Mission record extended with the durable-recovery journal fields. */
export interface RecoverableMissionRecord extends MissionRecord {
  /** Number of times the mission has been re-armed after a restart. */
  readonly recoveryCount?: number;
  /** ISO-8601 timestamp of the most recent recovery, from the injected clock. */
  readonly lastRecoveredAt?: string;
}

const TERMINAL_MISSION_STATUSES: ReadonlyArray<MissionStatus> = [
  'completed', 'failed', 'aborted', 'archived',
];

/** Step statuses that cannot survive a restart as live work. */
const IN_FLIGHT_TASK_STATUSES: ReadonlyArray<MissionTaskStatus> = ['running', 'waiting_human'];

/** Upper bound on the boot scan, matching the mission list cap used elsewhere. */
const MAX_MISSIONS = 500;

/** Journal counter of a mission, defaulting to zero when absent or malformed. */
function journalCount(mission: RecoverableMissionRecord): number {
  const value = mission.recoveryCount;
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
}

/** True when a step was still in flight when the process stopped. */
function isInFlight(step: MissionTaskRecord): boolean {
  return (IN_FLIGHT_TASK_STATUSES as ReadonlyArray<string>).includes(step.status);
}

/**
 * Build the recovery sweep bound to the shared ports.
 *
 * @param input - host ports and an optional event observer.
 * @returns the `recoverStaleMissions` operation and its helpers.
 */
export function createRecovery(input: RecoveryDeps) {
  const { deps, events, startMission } = input;
  const { store } = deps;
  const deferredStarts: DeferredStartQueue = createDeferredStartQueue();

  const emit = (event: string, fields: Record<string, string | number>): void => {
    events?.record?.(event, fields);
  };

  /** Release one mission, ignoring a rejected host callback. */
  const releaseStart = (missionId: string): void => {
    if (startMission === undefined) return;
    const pending = startMission(missionId);
    if (pending !== undefined) void Promise.resolve(pending).catch(() => undefined);
  };

  /** Park behind the barrier, or start right away when no barrier is set. */
  const deferOrStart = (missionId: string, defer: boolean): void => {
    if (defer) deferredStarts.park(missionId);
    else releaseStart(missionId);
  };

  /** Patch carrying journal fields the base MissionRecord does not declare. */
  const journalPatch = (recoveryCount: number, lastRecoveredAt: string): Partial<MissionRecord> =>
    ({ recoveryCount, lastRecoveredAt }) as unknown as Partial<MissionRecord>;

  return {
    /**
     * Inspect every non-terminal mission and re-arm stale in-flight work.
     * The pass order is deterministic (creation time, then id) and no value is
     * read from the wall clock. Safe to call more than once.
     */
    async recoverStaleMissions(options?: RecoveryOptions): Promise<Result<MissionRecoveryReport>> {
      const stored = await store.listMissions({ limit: MAX_MISSIONS });
      const ordered = stored
        .slice()
        .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.id.localeCompare(b.id));

      const report = { resumed: 0, recovered: 0, held: 0, inspected: 0 };

      for (const row of ordered) {
        if (TERMINAL_MISSION_STATUSES.includes(row.status) || row.status === 'draft') continue;
        report.inspected += 1;
        const mission = row as RecoverableMissionRecord;

        /* Paused missions are held for an explicit resume unless the caller
         * supplies the persisted policy that permits automatic resumption. */
        if (mission.status === 'paused') {
          if (options?.resumePaused === true) {
            await store.updateMission(mission.id, { status: 'active' });
            report.resumed += 1;
            emit('mission.recovered', {
              missionId: mission.id,
              fromStatus: 'paused',
              action: 'resumed',
              note: 'Held mission auto-resumed by the persisted recovery policy',
              recoveryCount: journalCount(mission),
            });
            deferOrStart(mission.id, options?.deferStart === true);
          } else {
            report.held += 1;
            emit('mission.recovered', {
              missionId: mission.id,
              fromStatus: 'paused',
              action: 'held',
              note: `Held in 'paused'; resume explicitly to re-enqueue`,
              recoveryCount: journalCount(mission),
            });
          }
          continue;
        }

        /* Active is the single runnable state. An active mission still holding
         * in-flight steps is stale: those steps are replayed from the first
         * unsettled point by returning them to pending. */
        const steps = await store.listTasks(mission.id);
        const stale = steps.filter(isInFlight);

        if (stale.length > 0) {
          const now = deps.clock();
          for (const step of stale) {
            await store.updateTask(step.id, {
              status: 'pending',
              startedAt: null,
              finishedAt: null,
            });
          }
          const count = journalCount(mission) + 1;
          await store.updateMission(mission.id, journalPatch(count, now));
          report.recovered += 1;
          emit('mission.recovered', {
            missionId: mission.id,
            fromStatus: mission.status,
            action: 'recovered',
            note:
              `Re-armed after restart from '${mission.status}'` +
              `; ${stale.length} in-flight step(s) reset to pending` +
              '; replaying the durable work from the first unsettled step',
            recoveryCount: count,
            resetSteps: stale.length,
          });
          deferOrStart(mission.id, options?.deferStart === true);
          continue;
        }

        /* Active with no in-flight steps is already runnable; re-enqueue. */
        report.resumed += 1;
        emit('mission.recovered', {
          missionId: mission.id,
          fromStatus: mission.status,
          action: 'resumed',
          note: 'Re-enqueued at boot; the scheduler will start it when a slot frees',
          recoveryCount: journalCount(mission),
        });
        deferOrStart(mission.id, options?.deferStart === true);
      }

      if (report.inspected > 0) {
        emit('mission_recovery_complete', {
          ...report,
          ...(options?.deferStart === true
            ? { deferredBehindStartupBarrier: deferredStarts.size }
            : {}),
        });
      }
      return ok(report);
    },

    /**
     * Release the startup barrier. Parked missions are started in recovery
     * order; missions that became terminal or draft in the interval are
     * skipped. Idempotent: an empty queue is a no-op.
     */
    async flushDeferredStarts(): Promise<Result<number>> {
      return ok(await deferredStarts.flush(async (missionId) => {
        if (startMission === undefined) return;
        const current = await store.getMission(missionId);
        if (current === null) return;
        if (TERMINAL_MISSION_STATUSES.includes(current.status) || current.status === 'draft') return;
        releaseStart(missionId);
      }));
    },

    /** Number of missions currently parked behind the barrier. */
    deferredCount(): number {
      return deferredStarts.size;
    },

    /**
     * Read recorded side effects for replay. This never changes sweep state:
     * the journal is consulted only when a caller asks for it.
     */
    async recordedEffectsFor(missionId: string): Promise<Result<readonly RecordedStepEffect[]>> {
      if (input.stepEffects === undefined) return ok([]);
      return input.stepEffects.byMission(missionId);
    },
  };
}
