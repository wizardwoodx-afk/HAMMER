// orchestrator/taskGraph.ts — mission dependency graph algorithms.

/**
 * Owns the structural invariants of a mission task graph.
 *
 * Dependency ids must belong to the same mission, a hypothetical insert must
 * stay acyclic, and derived statuses are recomputed from dependency outcomes.
 * Terminal transitions roll mission progress and resolve an all-terminal
 * mission. Failures re-arm with a quadratic backoff while attempts remain.
 *
 * All state is read and written through the injected store port.
 */

import {
  ACTIVE_TASK_STATUSES,
  CAN_CANCEL,
  CAN_FAIL,
  CAN_SKIP,
  CAN_START,
  CAN_SUCCEED,
  CAN_WAIT,
  MS_PER_DAY,
  domainError,
  err,
  ok,
  windowOpen,
  type JsonRecord,
  type MissionTaskRecord,
  type OrchestratorDeps,
  type Result,
} from './types';
import { MISSION_TASK_KINDS, type MissionTaskKind } from '../shared/domainConstants';

// ---------------------------------------------------------------------------
// Tuning constants
// ---------------------------------------------------------------------------

/** Retry attempt n re-arms at now + n^2 * this many minutes. */
const RETRY_BACKOFF_BASE_MINUTES = 5;
/** Upper bound on dependency edges per task. */
const MAX_DEPENDENCIES = 64;

/** Minimal node shape needed by the graph algorithms. */
export interface GraphNode {
  readonly id: string;
  readonly dependsOn: ReadonlyArray<string>;
}

/**
 * Detect a dependency cycle using three-color depth-first marking.
 *
 * An edge points from a task to each dependency. Reaching a gray node means
 * that node is an ancestor on the current path, so the returned array is the
 * circular path with the ancestor repeated at the end. Dangling ids are
 * ignored because they cannot close a loop.
 *
 * @param nodes - nodes and their dependency ids.
 * @returns the cycle path, or `null` when the graph is acyclic.
 */
export function detectCycle(nodes: ReadonlyArray<GraphNode>): string[] | null {
  const WHITE = 0;
  const GRAY = 1;
  const BLACK = 2;
  const depsById = new Map<string, ReadonlyArray<string>>();
  for (const node of nodes) depsById.set(node.id, node.dependsOn);
  const color = new Map<string, number>();
  const path: string[] = [];
  let cycle: string[] | null = null;

  const visit = (id: string): void => {
    if (cycle !== null) return;
    color.set(id, GRAY);
    path.push(id);
    for (const dep of depsById.get(id) ?? []) {
      if (!depsById.has(dep)) continue;
      const shade = color.get(dep) ?? WHITE;
      if (shade === GRAY) {
        const start = path.indexOf(dep);
        cycle = [...path.slice(start), dep];
        return;
      }
      if (shade === WHITE) {
        visit(dep);
        if (cycle !== null) return;
      }
    }
    path.pop();
    color.set(id, BLACK);
  };

  for (const node of nodes) {
    if ((color.get(node.id) ?? WHITE) === WHITE) {
      visit(node.id);
      if (cycle !== null) break;
    }
  }
  return cycle;
}

/**
 * Order nodes so every dependency appears before the tasks that need it.
 *
 * Kahn's algorithm over the same dependency edges. Nodes with equal readiness
 * keep their input order, which makes the result deterministic. A graph with
 * a cycle (or a dangling id that cannot be resolved) has no complete order;
 * `null` is returned so callers can report the structural problem.
 *
 * @param nodes - nodes and their dependency ids.
 * @returns dependency-first ids, or `null` when no complete order exists.
 */
export function topologicalOrder(nodes: ReadonlyArray<GraphNode>): string[] | null {
  const ids = new Set(nodes.map((n) => n.id));
  const indegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();
  for (const node of nodes) {
    indegree.set(node.id, 0);
    dependents.set(node.id, []);
  }
  for (const node of nodes) {
    for (const dep of node.dependsOn) {
      if (!ids.has(dep) || dep === node.id) continue;
      indegree.set(node.id, (indegree.get(node.id) ?? 0) + 1);
      const bucket = dependents.get(dep);
      if (bucket !== undefined) bucket.push(node.id);
    }
  }
  const queue = nodes.filter((n) => (indegree.get(n.id) ?? 0) === 0).map((n) => n.id);
  const order: string[] = [];
  for (let i = 0; i < queue.length; i += 1) {
    const id = queue[i] ?? '';
    order.push(id);
    for (const next of dependents.get(id) ?? []) {
      const remaining = (indegree.get(next) ?? 0) - 1;
      indegree.set(next, remaining);
      if (remaining === 0) queue.push(next);
    }
  }
  return order.length === nodes.length ? order : null;
}

/** Data required to add one graph node. */
export interface AddTaskInput {
  readonly missionId: string;
  readonly title: string;
  readonly description?: string;
  readonly kind?: MissionTaskKind;
  readonly dependsOn?: ReadonlyArray<string>;
  readonly payload?: JsonRecord;
  readonly scheduledFor?: string;
  readonly maxAttempts?: number;
}

/** Structural snapshot of a mission graph. */
export interface GraphSnapshot {
  readonly nodes: ReadonlyArray<MissionTaskRecord>;
  readonly edges: ReadonlyArray<{ readonly from: string; readonly to: string }>;
  readonly cycles: ReadonlyArray<string>;
  /** Number of topological levels; 0 for an empty graph. */
  readonly depth: number;
  readonly order: ReadonlyArray<string>;
}

/** Result counters of one readiness sweep. */
export interface ReadySweep {
  readonly promoted: number;
  readonly blocked: number;
  readonly reset: number;
}

/** Hint returned when a task pauses for a decision. */
export interface TaskQuestionHint {
  readonly kind: 'question';
  readonly title: string;
  readonly summary: string;
  readonly question: string;
}

function validateAddTask(input: AddTaskInput): string | null {
  if (typeof input.missionId !== 'string' || input.missionId.length === 0) return 'missionId is required';
  if (typeof input.title !== 'string' || input.title.trim().length === 0) return 'title is required';
  if ((input.dependsOn?.length ?? 0) > MAX_DEPENDENCIES) return 'too many dependencies';
  if (input.maxAttempts !== undefined && (!Number.isInteger(input.maxAttempts) || input.maxAttempts < 1 || input.maxAttempts > 10)) {
    return 'maxAttempts must be an integer between 1 and 10';
  }
  if (input.scheduledFor !== undefined && !Number.isFinite(Date.parse(input.scheduledFor))) {
    return 'scheduledFor must be an ISO-8601 timestamp';
  }
  if (input.kind !== undefined && !(MISSION_TASK_KINDS as ReadonlyArray<string>).includes(input.kind)) {
    return 'unknown task kind';
  }
  return null;
}

/**
 * Build the task-graph API bound to a store.
 *
 * @param deps - store, clock, id factory and digest port.
 * @returns the graph operations; every operation returns a `Result`.
 */
export function createTaskGraph(deps: OrchestratorDeps) {
  const { store } = deps;

  /**
   * Roll the progress counter and resolve an all-terminal active mission.
   * Completed needs at least one success and no failures; any failure wins.
   */
  const rollAndEvaluate = async (missionId: string): Promise<{ progress: number; status: string }> => {
    const [mission, tasks] = await Promise.all([
      store.getMission(missionId),
      store.listTasks(missionId),
    ]);
    if (mission === null) return { progress: 0, status: 'missing' };

    const total = tasks.length;
    const succeeded = tasks.filter((t) => t.status === 'succeeded').length;
    const failed = tasks.filter((t) => t.status === 'failed').length;
    const alive = tasks.filter((t) => (ACTIVE_TASK_STATUSES as ReadonlyArray<string>).includes(t.status)).length;
    const progress = total === 0 ? 0 : Math.round((succeeded / total) * 100);

    if (mission.status === 'active' && total > 0 && alive === 0) {
      if (failed === 0 && succeeded >= 1) {
        await store.updateMission(missionId, { progress, status: 'completed', completedAt: deps.clock() });
        return { progress, status: 'completed' };
      }
      await store.updateMission(missionId, { progress, status: 'failed' });
      return { progress, status: 'failed' };
    }

    if (mission.progress !== progress) await store.updateMission(missionId, { progress });
    return { progress, status: mission.status };
  };

  /** Recompute derived statuses for every pending or blocked task. */
  const recomputeReady = async (missionId: string): Promise<Result<ReadySweep>> => {
    const mission = await store.getMission(missionId);
    if (mission === null) {
      return err(domainError('MISSION_NOT_FOUND', `Mission '${missionId}' was not found.`, { details: { missionId } }));
    }
    const tasks = await store.listTasks(missionId);
    const statusById = new Map(tasks.map((t) => [t.id, t.status]));
    const nowMs = Date.parse(deps.clock());
    let promoted = 0;
    let blocked = 0;
    let reset = 0;

    for (const task of tasks) {
      if (task.status !== 'pending' && task.status !== 'blocked') continue;
      // A task that reported its own block is sticky: only a decision or a
      // repair clears it, otherwise each sweep would retry the same blocker.
      if (task.status === 'blocked' && task.payload['reportedBlockedAt'] !== undefined) continue;

      const depsForTask = task.dependsOn;
      if (depsForTask.length === 0) {
        if (mission.status === 'active' && task.status === 'pending' && windowOpen(task.scheduledFor, nowMs)) {
          await store.updateTask(task.id, { status: 'ready' });
          promoted += 1;
        }
        continue;
      }

      let anyDead = false;
      let allSucceeded = true;
      for (const dep of depsForTask) {
        const depStatus = statusById.get(dep);
        if (depStatus === undefined) continue;
        if (depStatus === 'failed' || depStatus === 'skipped' || depStatus === 'cancelled') anyDead = true;
        if (depStatus !== 'succeeded') allSucceeded = false;
      }

      if (anyDead) {
        if (task.status !== 'blocked') {
          await store.updateTask(task.id, { status: 'blocked' });
          blocked += 1;
        }
        continue;
      }
      if (allSucceeded && mission.status === 'active' && windowOpen(task.scheduledFor, nowMs)) {
        await store.updateTask(task.id, { status: 'ready' });
        promoted += 1;
        continue;
      }
      if (task.status !== 'pending') {
        await store.updateTask(task.id, { status: 'pending' });
        reset += 1;
      }
    }
    return ok({ promoted, blocked, reset });
  };

  /** Read one task or produce the standard not-found error. */
  const requireTask = async (taskId: string): Promise<Result<MissionTaskRecord>> => {
    const task = await store.getTask(taskId);
    if (task === null) {
      return err(domainError('MISSION_TASK_NOT_FOUND', `Mission task '${taskId}' was not found.`, { details: { taskId } }));
    }
    return ok(task);
  };

  /** Build a transition rejection with structured context. */
  const badTransition = (taskId: string, from: string, to: string): Result<never> =>
    err(domainError('MISSION_INVALID_TRANSITION', `Task '${taskId}' cannot move from '${from}' to '${to}'.`, {
      details: { taskId, from, to },
    }));

  return {
    detectCycle,
    topologicalOrder,
    recomputeReady,

    /** Add one task after checking ownership, dependency ids and acyclicity. */
    async addTask(input: AddTaskInput): Promise<Result<MissionTaskRecord>> {
      const invalid = validateAddTask(input);
      if (invalid !== null) return err(domainError('INVALID_INPUT', `Invalid addTask input: ${invalid}.`));
      const mission = await store.getMission(input.missionId);
      if (mission === null) {
        return err(domainError('MISSION_NOT_FOUND', `Mission '${input.missionId}' was not found.`, { details: { missionId: input.missionId } }));
      }

      const siblings = await store.listTasks(input.missionId);
      const known = new Set(siblings.map((t) => t.id));
      const dependsOn = [...new Set(input.dependsOn ?? [])];
      const unknown = dependsOn.find((id) => !known.has(id));
      if (unknown !== undefined) {
        return err(domainError('MISSION_TASK_NOT_FOUND', `Dependency '${unknown}' is not in mission '${input.missionId}'.`, {
          details: { taskId: unknown, missionId: input.missionId },
        }));
      }

      const hypothetical: GraphNode[] = [
        ...siblings.map((t) => ({ id: t.id, dependsOn: t.dependsOn })),
        { id: '__new__', dependsOn },
      ];
      const cycle = detectCycle(hypothetical);
      if (cycle !== null) {
        return err(domainError('MISSION_CYCLE_DETECTED', 'Adding this task would create a dependency cycle.', {
          details: { cycle: cycle.join(' -> ') },
        }));
      }

      const at = deps.clock();
      const scheduledFor = input.scheduledFor ?? null;
      const initiallyReady = dependsOn.length === 0 && mission.status === 'active' && windowOpen(scheduledFor, Date.parse(at));
      const created = await store.createTask({
        id: deps.newId('task'),
        missionId: input.missionId,
        title: input.title.trim(),
        description: input.description ?? '',
        status: initiallyReady ? 'ready' : 'pending',
        kind: input.kind ?? 'run',
        dependsOn,
        payload: input.payload ?? {},
        result: {},
        attemptCount: 0,
        maxAttempts: input.maxAttempts ?? 3,
        scheduledFor,
        startedAt: null,
        finishedAt: null,
        createdAt: at,
        updatedAt: at,
      });
      const swept = await recomputeReady(input.missionId);
      if (!swept.ok) return err(swept.error);
      const fresh = await store.getTask(created.id);
      return fresh === null
        ? err(domainError('MISSION_TASK_NOT_FOUND', `Task '${created.id}' disappeared after creation.`, { details: { taskId: created.id } }))
        : ok(fresh);
    },

    /** Ready tasks ordered by schedule (unscheduled last) then creation time. */
    async readyTasks(missionId: string, limit?: number): Promise<Result<ReadonlyArray<MissionTaskRecord>>> {
      const rows = await store.listTasks(missionId);
      const sorted = rows.filter((t) => t.status === 'ready').sort((a, b) => {
        const aTime = a.scheduledFor === null ? Number.POSITIVE_INFINITY : Date.parse(a.scheduledFor);
        const bTime = b.scheduledFor === null ? Number.POSITIVE_INFINITY : Date.parse(b.scheduledFor);
        if (aTime !== bTime) return aTime - bTime;
        return Date.parse(a.createdAt) - Date.parse(b.createdAt);
      });
      const capped = typeof limit === 'number' && Number.isFinite(limit) ? sorted.slice(0, Math.max(0, Math.floor(limit))) : sorted;
      return ok(capped);
    },

    /** Start a pending or ready task. */
    async markRunning(taskId: string): Promise<Result<MissionTaskRecord>> {
      const loaded = await requireTask(taskId);
      if (!loaded.ok) return loaded;
      if (!CAN_START.has(loaded.value.status)) return badTransition(taskId, loaded.value.status, 'running');
      const updated = await store.updateTask(taskId, { status: 'running', startedAt: deps.clock() });
      return ok(updated);
    },

    /** Finish a task successfully and promote its dependents. */
    async markSucceeded(taskId: string, result?: JsonRecord): Promise<Result<{ missionProgress: number }>> {
      const loaded = await requireTask(taskId);
      if (!loaded.ok) return loaded;
      if (!CAN_SUCCEED.has(loaded.value.status)) return badTransition(taskId, loaded.value.status, 'succeeded');
      await store.updateTask(taskId, { status: 'succeeded', finishedAt: deps.clock(), result: result ?? {} });
      const swept = await recomputeReady(loaded.value.missionId);
      if (!swept.ok) return err(swept.error);
      const rolled = await rollAndEvaluate(loaded.value.missionId);
      return ok({ missionProgress: rolled.progress });
    },

    /** Report a failure, re-arming with backoff while the attempt budget lasts. */
    async markFailed(taskId: string, errorText: string): Promise<Result<{ retryScheduled: boolean; missionStatus: string }>> {
      const loaded = await requireTask(taskId);
      if (!loaded.ok) return loaded;
      const task = loaded.value;
      if (!CAN_FAIL.has(task.status)) return badTransition(taskId, task.status, 'failed');

      const attempts = task.attemptCount + 1;
      const retryScheduled = attempts < task.maxAttempts;
      const now = deps.clock();
      if (retryScheduled) {
        const backoffMinutes = attempts * attempts * RETRY_BACKOFF_BASE_MINUTES;
        await store.updateTask(taskId, {
          status: 'pending',
          attemptCount: attempts,
          scheduledFor: new Date(Date.parse(now) + backoffMinutes * 60_000).toISOString(),
          startedAt: null,
          finishedAt: null,
          result: { ...task.result, lastError: errorText.slice(0, 2_000), attempts },
        });
      } else {
        await store.updateTask(taskId, {
          status: 'failed',
          attemptCount: attempts,
          finishedAt: now,
          result: { ...task.result, lastError: errorText.slice(0, 2_000), attempts, permanentlyFailed: true },
        });
      }
      const swept = await recomputeReady(task.missionId);
      if (!swept.ok) return err(swept.error);
      const rolled = await rollAndEvaluate(task.missionId);
      return ok({ retryScheduled, missionStatus: rolled.status });
    },

    /** Consciously abandon a task with a recorded reason. */
    async skip(taskId: string, reason: string): Promise<Result<MissionTaskRecord>> {
      const loaded = await requireTask(taskId);
      if (!loaded.ok) return loaded;
      if (!CAN_SKIP.has(loaded.value.status)) return badTransition(taskId, loaded.value.status, 'skipped');
      const updated = await store.updateTask(taskId, {
        status: 'skipped',
        finishedAt: deps.clock(),
        result: { ...loaded.value.result, skipped: true, skipReason: reason.slice(0, 2_000) },
      });
      const swept = await recomputeReady(loaded.value.missionId);
      if (!swept.ok) return err(swept.error);
      await rollAndEvaluate(loaded.value.missionId);
      return ok(updated);
    },

    /** Abort a still-alive task. */
    async cancel(taskId: string): Promise<Result<MissionTaskRecord>> {
      const loaded = await requireTask(taskId);
      if (!loaded.ok) return loaded;
      if (!CAN_CANCEL.has(loaded.value.status)) return badTransition(taskId, loaded.value.status, 'cancelled');
      const updated = await store.updateTask(taskId, {
        status: 'cancelled',
        finishedAt: deps.clock(),
        result: { ...loaded.value.result, cancelled: true },
      });
      const swept = await recomputeReady(loaded.value.missionId);
      if (!swept.ok) return err(swept.error);
      await rollAndEvaluate(loaded.value.missionId);
      return ok(updated);
    },

    /** Pause a task and return the question that must be answered. */
    async waitForHuman(taskId: string, note: string): Promise<Result<TaskQuestionHint>> {
      const loaded = await requireTask(taskId);
      if (!loaded.ok) return loaded;
      if (!CAN_WAIT.has(loaded.value.status)) return badTransition(taskId, loaded.value.status, 'waiting_human');
      const at = deps.clock();
      await store.updateTask(taskId, {
        status: 'waiting_human',
        payload: { ...loaded.value.payload, waitNote: note.slice(0, 2_000), waitedAt: at },
      });
      return ok({
        kind: 'question',
        title: `Decision needed: ${loaded.value.title}`,
        summary: note.slice(0, 400),
        question: note.slice(0, 4_000),
      });
    },

    /** Resolve a paused task: approval resumes it, rejection skips it. */
    async resumeFromHuman(taskId: string, approved: boolean): Promise<Result<MissionTaskRecord>> {
      const loaded = await requireTask(taskId);
      if (!loaded.ok) return loaded;
      const task = loaded.value;
      if (task.status !== 'waiting_human') return badTransition(taskId, task.status, approved ? 'ready' : 'skipped');

      let nextStatus: 'ready' | 'pending' | 'skipped';
      if (!approved) {
        nextStatus = 'skipped';
      } else {
        const depRows = await Promise.all(task.dependsOn.map((id) => store.getTask(id)));
        const allSucceeded = task.dependsOn.length > 0 && depRows.every((d) => d?.status === 'succeeded');
        nextStatus = allSucceeded ? 'ready' : 'pending';
      }
      const updated = await store.updateTask(taskId, {
        status: nextStatus,
        finishedAt: nextStatus === 'skipped' ? deps.clock() : null,
        result: nextStatus === 'skipped'
          ? { ...task.result, skipped: true, skipReason: 'declined' }
          : task.result,
      });
      const swept = await recomputeReady(task.missionId);
      if (!swept.ok) return err(swept.error);
      await rollAndEvaluate(task.missionId);
      return ok(updated);
    },

    /** Full graph snapshot with edges, cycles, depth and a topological order. */
    async graph(missionId: string): Promise<Result<GraphSnapshot>> {
      const mission = await store.getMission(missionId);
      if (mission === null) {
        return err(domainError('MISSION_NOT_FOUND', `Mission '${missionId}' was not found.`, { details: { missionId } }));
      }
      const nodes = await store.listTasks(missionId);
      const edges = nodes.flatMap((node) => node.dependsOn.map((from) => ({ from, to: node.id })));
      const cycles = detectCycle(nodes.map((n) => ({ id: n.id, dependsOn: n.dependsOn }))) ?? [];
      const order = topologicalOrder(nodes.map((n) => ({ id: n.id, dependsOn: n.dependsOn }))) ?? [];

      const depsById = new Map(nodes.map((n) => [n.id, n.dependsOn]));
      const depthCache = new Map<string, number>();
      const depthOf = (id: string): number => {
        const cached = depthCache.get(id);
        if (cached !== undefined) return cached;
        let level = 1;
        for (const dep of depsById.get(id) ?? []) {
          if (depsById.has(dep)) level = Math.max(level, depthOf(dep) + 1);
        }
        depthCache.set(id, level);
        return level;
      };
      let depth = 0;
      for (const node of nodes) depth = Math.max(depth, depthOf(node.id));
      return ok({ nodes, edges, cycles, depth, order });
    },

    /** Record a self-reported block; the sweep leaves it sticky. */
    async reportBlocked(taskId: string, note: string): Promise<Result<MissionTaskRecord>> {
      const loaded = await requireTask(taskId);
      if (!loaded.ok) return loaded;
      if (!CAN_START.has(loaded.value.status)) return badTransition(taskId, loaded.value.status, 'blocked');
      const updated = await store.updateTask(taskId, {
        status: 'blocked',
        payload: { ...loaded.value.payload, reportedBlockedAt: deps.clock(), blockNote: note.slice(0, 2_000) },
      });
      return ok(updated);
    },

    /** Longest dependency-chain length for a set of nodes (graph depth helper). */
    depthOfNodes(nodes: ReadonlyArray<GraphNode>): number {
      if (nodes.length === 0) return 0;
      const byId = new Map(nodes.map((n) => [n.id, n.dependsOn]));
      const memo = new Map<string, number>();
      const walk = (id: string): number => {
        const cached = memo.get(id);
        if (cached !== undefined) return cached;
        let level = 1;
        for (const dep of byId.get(id) ?? []) {
          if (byId.has(dep)) level = Math.max(level, walk(dep) + 1);
        }
        memo.set(id, level);
        return level;
      };
      return nodes.reduce((max, node) => Math.max(max, walk(node.id)), 0);
    },

    /** Milliseconds in one day, re-exported for scheduler callers. */
    msPerDay: MS_PER_DAY,
  };
}
