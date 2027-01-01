// orchestrator/deferred.ts — startup barrier for mission starts after recovery.

/**
 * A recovered mission is runnable the moment it is re-armed, but the host may
 * not have registered its tools yet. This queue parks those mission ids behind
 * a barrier and releases them in recovery order once registration is complete.
 *
 * The queue is data only: it never reads a store, a clock or the process
 * environment. Releasing is an injected callback, so the host decides what
 * "start" means. `flush` clears the queue before invoking the callback, which
 * makes a second call a no-op even if a release throws midway.
 */

/** Callback that releases one parked mission into the host scheduler. */
export type MissionStart = (missionId: string) => void | Promise<void>;

/** Park-and-release queue with deterministic ordering. */
export interface DeferredStartQueue {
  /** Add a mission id once; repeated parks of the same id are ignored. */
  park(missionId: string): void;
  /** Number of ids currently parked. */
  readonly size: number;
  /** Parked ids in insertion order (copy). */
  snapshot(): readonly string[];
  /**
   * Drain every parked id in order, invoking `release` for each one.
   * @returns the number of ids that were parked before the drain.
   */
  flush(release: MissionStart): Promise<number>;
}

/** Build an empty in-memory deferred-start queue. */
export function createDeferredStartQueue(): DeferredStartQueue {
  const parked: string[] = [];

  return {
    park(missionId: string): void {
      if (missionId.length === 0 || parked.includes(missionId)) return;
      parked.push(missionId);
    },

    get size(): number {
      return parked.length;
    },

    snapshot(): readonly string[] {
      return parked.slice();
    },

    async flush(release: MissionStart): Promise<number> {
      if (parked.length === 0) return 0;
      const batch = parked.slice();
      parked.length = 0;
      for (const missionId of batch) await release(missionId);
      return batch.length;
    },
  };
}
