// orchestrator/missions.ts — mission lifecycle and operational reporting.

/**
 * Owns the mission state machine and the derived health view.
 *
 * draft -> active <-> paused; draft/active/paused -> aborted; terminal states
 * -> archived. Activation promotes dependency-free tasks through the graph,
 * while abort cancels every still-alive task but keeps historical outcomes.
 * The progress report derives counts, blockers, schedule health and an ETA;
 * `nextAction` picks the single best ready task for the agent to work on.
 */

import { MISSION_PRIORITIES, MISSION_STATUSES, type MissionStatus } from '../shared/domainConstants';
import {
  ACTIVE_TASK_STATUSES,
  MS_PER_DAY,
  TERMINAL_TASK_STATUSES,
  domainError,
  err,
  ok,
  windowOpen,
  type MissionRecord,
  type MissionTaskRecord,
  type MissionTaskStatus,
  type OrchestratorDeps,
  type Result,
} from './types';
import type { createTaskGraph } from './taskGraph';

type TaskGraphApi = ReturnType<typeof createTaskGraph>;

/** Mutable patch shape: mission fields are readonly, but patches are built incrementally. */
type MissionPatch = { -readonly [K in keyof MissionRecord]?: MissionRecord[K] };

/** Per-status task counts. */
export type TaskStatusCounts = Readonly<Record<MissionTaskStatus, number>>;

/** Mission record with live task counts. */
export interface MissionView extends MissionRecord {
  readonly taskCounts: TaskStatusCounts;
}

/** One blocked task and the terminal dependencies that block it. */
export interface BlockedTaskInfo {
  readonly taskId: string;
  readonly title: string;
  readonly blockingTaskIds: ReadonlyArray<string>;
  readonly blockingReasons: ReadonlyArray<string>;
}

/** Derived operational health snapshot of a mission. */
export interface MissionProgressReport {
  readonly missionId: string;
  readonly status: MissionStatus;
  readonly progress: number;
  readonly taskCounts: TaskStatusCounts;
  readonly blockedTasks: ReadonlyArray<BlockedTaskInfo>;
  readonly upcomingWithin24h: ReadonlyArray<{ readonly taskId: string; readonly title: string; readonly scheduledFor: string }>;
  readonly overdueTasks: ReadonlyArray<{
    readonly taskId: string;
    readonly title: string;
    readonly scheduledFor: string;
    readonly status: MissionTaskStatus;
  }>;
  readonly staleRunningTasks: ReadonlyArray<{ readonly taskId: string; readonly title: string; readonly startedAt: string }>;
  readonly etaDays: number | null;
  readonly riskFlags: ReadonlyArray<string>;
  readonly generatedAt: string;
}

/** Preferred working order for ready tasks. */
const KIND_ACTION_ORDER: ReadonlyArray<MissionTaskRecord['kind']> = [
  'human', 'run', 'subagent', 'tool', 'reflection', 'handoff', 'schedule',
];

/** A running task older than this is treated as stuck. */
const STALE_RUNNING_MS = 2 * 60 * 60_000;
/** Completion rate is measured over the trailing week. */
const ETA_WINDOW_DAYS = 7;

/** Input for creating a mission. */
export interface MissionCreateInput {
  readonly title: string;
  readonly objective: string;
  readonly horizonDays?: number;
  readonly priority?: MissionRecord['priority'];
  readonly successCriteria?: string;
  readonly contextBrief?: string;
}

/** Filter for listing missions. */
export interface MissionListFilter {
  readonly status?: MissionStatus;
  readonly limit?: number;
}

function emptyCounts(): Record<MissionTaskStatus, number> {
  return {
    pending: 0, ready: 0, running: 0, blocked: 0, succeeded: 0,
    failed: 0, skipped: 0, cancelled: 0, waiting_human: 0,
  };
}

function countsFromRows(rows: ReadonlyArray<{ status: string }>): Record<MissionTaskStatus, number> {
  const counts = emptyCounts();
  for (const row of rows) {
    if (Object.prototype.hasOwnProperty.call(counts, row.status)) {
      counts[row.status as MissionTaskStatus] += 1;
    }
  }
  return counts;
}

function kindPriority(kind: MissionTaskRecord['kind']): number {
  const index = KIND_ACTION_ORDER.indexOf(kind);
  return index < 0 ? KIND_ACTION_ORDER.length : index;
}

/**
 * Build the mission API bound to a store and task graph.
 *
 * @param deps - injected host ports.
 * @param tasks - task graph API sharing the same store.
 * @returns the lifecycle and reporting operations.
 */
export function createMissions(deps: OrchestratorDeps, tasks: TaskGraphApi) {
  const { store } = deps;

  const requireMission = async (missionId: string): Promise<Result<MissionRecord>> => {
    const mission = await store.getMission(missionId);
    if (mission === null) {
      return err(domainError('MISSION_NOT_FOUND', `Mission '${missionId}' was not found.`, { details: { missionId } }));
    }
    return ok(mission);
  };

  const badTransition = (missionId: string, from: string, to: string): Result<never> =>
    err(domainError('MISSION_INVALID_TRANSITION', `Mission '${missionId}' cannot move from '${from}' to '${to}'.`, {
      details: { missionId, from, to },
    }));

  const withCounts = async (mission: MissionRecord): Promise<MissionView> => {
    const rows = await store.listTasks(mission.id);
    return { ...mission, taskCounts: countsFromRows(rows) };
  };

  return {
    /** Create a draft mission with a target date anchored to its horizon. */
    async create(input: MissionCreateInput): Promise<Result<MissionView>> {
      if (typeof input.title !== 'string' || input.title.trim().length === 0) {
        return err(domainError('INVALID_INPUT', 'Mission title is required.', { details: { field: 'title' } }));
      }
      if (typeof input.objective !== 'string' || input.objective.trim().length === 0) {
        return err(domainError('INVALID_INPUT', 'Mission objective is required.', { details: { field: 'objective' } }));
      }
      const horizonDays = input.horizonDays ?? 7;
      if (!Number.isInteger(horizonDays) || horizonDays < 1 || horizonDays > 365) {
        return err(domainError('INVALID_INPUT', 'horizonDays must be an integer between 1 and 365.', { details: { field: 'horizonDays' } }));
      }
      if (input.priority !== undefined && !(MISSION_PRIORITIES as ReadonlyArray<string>).includes(input.priority)) {
        return err(domainError('INVALID_INPUT', 'Unknown mission priority.', { details: { field: 'priority' } }));
      }
      const at = deps.clock();
      const created = await store.createMission({
        id: deps.newId('mission'),
        title: input.title.trim(),
        objective: input.objective.trim(),
        status: 'draft',
        horizonDays,
        priority: input.priority ?? 'normal',
        successCriteria: input.successCriteria ?? '',
        contextBrief: input.contextBrief ?? '',
        progress: 0,
        parentMissionId: null,
        startedAt: null,
        targetDate: new Date(Date.parse(at) + horizonDays * MS_PER_DAY).toISOString(),
        completedAt: null,
        createdAt: at,
        updatedAt: at,
      });
      return ok(await withCounts(created));
    },

    /** List missions newest first, capped and optionally filtered by status. */
    async list(filter?: MissionListFilter): Promise<Result<ReadonlyArray<MissionView>>> {
      if (filter?.status !== undefined && !(MISSION_STATUSES as ReadonlyArray<string>).includes(filter.status)) {
        return err(domainError('INVALID_INPUT', 'Unknown mission status.', { details: { field: 'status' } }));
      }
      const cap = filter?.limit !== undefined ? Math.min(Math.max(1, Math.floor(filter.limit)), 200) : 50;
      const rows = await store.listMissions({ ...(filter?.status !== undefined ? { status: filter.status } : {}), limit: cap });
      const views: MissionView[] = [];
      for (const row of rows) views.push(await withCounts(row));
      return ok(views);
    },

    /** Fetch one mission with task counts and progress recomputed from live rows. */
    async get(missionId: string): Promise<Result<MissionView>> {
      const loaded = await requireMission(missionId);
      if (!loaded.ok) return loaded;
      const rows = await store.listTasks(missionId);
      const succeeded = rows.filter((t) => t.status === 'succeeded').length;
      const progress = rows.length === 0 ? 0 : Math.round((succeeded / rows.length) * 100);
      return ok({ ...(await withCounts(loaded.value)), progress });
    },

    /** Activate a draft or paused mission and promote newly runnable tasks. */
    async activate(missionId: string): Promise<Result<MissionView>> {
      const loaded = await requireMission(missionId);
      if (!loaded.ok) return loaded;
      const mission = loaded.value;
      if (mission.status !== 'draft' && mission.status !== 'paused') {
        return badTransition(missionId, mission.status, 'active');
      }
      const updated = await store.updateMission(missionId, {
        status: 'active',
        startedAt: mission.startedAt ?? deps.clock(),
      });
      const swept = await tasks.recomputeReady(missionId);
      if (!swept.ok) return err(swept.error);
      return ok(await withCounts(updated));
    },

    /** Pause an active mission without touching task state. */
    async pause(missionId: string): Promise<Result<MissionView>> {
      const loaded = await requireMission(missionId);
      if (!loaded.ok) return loaded;
      if (loaded.value.status !== 'active') return badTransition(missionId, loaded.value.status, 'paused');
      const updated = await store.updateMission(missionId, { status: 'paused' });
      return ok(await withCounts(updated));
    },

    /** Abort a mission, cancelling everything still alive. */
    async abort(missionId: string, reason: string): Promise<Result<MissionView>> {
      const loaded = await requireMission(missionId);
      if (!loaded.ok) return loaded;
      const mission = loaded.value;
      if (mission.status !== 'draft' && mission.status !== 'active' && mission.status !== 'paused') {
        return badTransition(missionId, mission.status, 'aborted');
      }
      const alive = (await store.listTasks(missionId)).filter((t) =>
        (ACTIVE_TASK_STATUSES as ReadonlyArray<string>).includes(t.status),
      );
      const now = deps.clock();
      for (const task of alive) {
        await store.updateTask(task.id, {
          status: 'cancelled',
          finishedAt: now,
          result: { ...task.result, cancelled: true, abortReason: reason.slice(0, 2_000) },
        });
      }
      const updated = await store.updateMission(missionId, { status: 'aborted' });
      return ok(await withCounts(updated));
    },

    /** Move a terminal mission into cold storage. */
    async archive(missionId: string): Promise<Result<MissionView>> {
      const loaded = await requireMission(missionId);
      if (!loaded.ok) return loaded;
      const status = loaded.value.status;
      const terminal = status === 'completed' || status === 'failed' || status === 'aborted';
      if (!terminal && status !== 'archived') return badTransition(missionId, status, 'archived');
      if (status === 'archived') return ok(await withCounts(loaded.value));
      const updated = await store.updateMission(missionId, { status: 'archived' });
      return ok(await withCounts(updated));
    },

    /** Edit descriptive fields; a changed horizon re-anchors the target date. */
    async update(
      missionId: string,
      changes: {
        readonly title?: string;
        readonly objective?: string;
        readonly horizonDays?: number;
        readonly priority?: MissionRecord['priority'];
        readonly successCriteria?: string;
        readonly contextBrief?: string;
      },
    ): Promise<Result<MissionView>> {
      const loaded = await requireMission(missionId);
      if (!loaded.ok) return loaded;
      if (loaded.value.status === 'archived') return badTransition(missionId, 'archived', 'edited');
      const patch: MissionPatch = {};
      if (changes.title !== undefined) patch.title = changes.title;
      if (changes.objective !== undefined) patch.objective = changes.objective;
      if (changes.priority !== undefined) patch.priority = changes.priority;
      if (changes.successCriteria !== undefined) patch.successCriteria = changes.successCriteria;
      if (changes.contextBrief !== undefined) patch.contextBrief = changes.contextBrief;
      if (changes.horizonDays !== undefined) {
        if (!Number.isInteger(changes.horizonDays) || changes.horizonDays < 1 || changes.horizonDays > 365) {
          return err(domainError('INVALID_INPUT', 'horizonDays must be an integer between 1 and 365.', { details: { field: 'horizonDays' } }));
        }
        const anchor = loaded.value.startedAt ?? loaded.value.createdAt;
        patch.horizonDays = changes.horizonDays;
        patch.targetDate = new Date(Date.parse(anchor) + changes.horizonDays * MS_PER_DAY).toISOString();
      }
      const updated = await store.updateMission(missionId, patch);
      return ok(await withCounts(updated));
    },

    /** Derive the operational health snapshot. */
    async progressReport(missionId: string): Promise<Result<MissionProgressReport>> {
      const loaded = await requireMission(missionId);
      if (!loaded.ok) return loaded;
      const mission = loaded.value;
      const taskRows = await store.listTasks(missionId);
      const generatedAt = deps.clock();
      const nowMs = Date.parse(generatedAt);
      const counts = countsFromRows(taskRows);
      const succeeded = counts.succeeded;
      const progress = taskRows.length === 0 ? 0 : Math.round((succeeded / taskRows.length) * 100);
      const byId = new Map(taskRows.map((t) => [t.id, t]));

      const blockedTasks: BlockedTaskInfo[] = [];
      for (const task of taskRows) {
        if (task.status !== 'blocked') continue;
        const blockingTaskIds: string[] = [];
        const blockingReasons: string[] = [];
        for (const dep of task.dependsOn) {
          const depTask = byId.get(dep);
          if (depTask === undefined) continue;
          if (depTask.status !== 'succeeded' && (TERMINAL_TASK_STATUSES as ReadonlyArray<string>).includes(depTask.status)) {
            blockingTaskIds.push(dep);
            blockingReasons.push(`'${depTask.title}' is ${depTask.status}`);
          }
        }
        blockedTasks.push({ taskId: task.id, title: task.title, blockingTaskIds, blockingReasons });
      }

      const upcomingWithin24h: MissionProgressReport['upcomingWithin24h'][number][] = [];
      const overdueTasks: MissionProgressReport['overdueTasks'][number][] = [];
      for (const task of taskRows) {
        if (task.scheduledFor === null) continue;
        const due = Date.parse(task.scheduledFor);
        if ((ACTIVE_TASK_STATUSES as ReadonlyArray<string>).includes(task.status) && due > nowMs && due <= nowMs + MS_PER_DAY) {
          upcomingWithin24h.push({ taskId: task.id, title: task.title, scheduledFor: task.scheduledFor });
        }
        if (due < nowMs && task.status !== 'succeeded') {
          overdueTasks.push({ taskId: task.id, title: task.title, scheduledFor: task.scheduledFor, status: task.status });
        }
      }
      upcomingWithin24h.sort((a, b) => Date.parse(a.scheduledFor) - Date.parse(b.scheduledFor));
      overdueTasks.sort((a, b) => Date.parse(a.scheduledFor) - Date.parse(b.scheduledFor));

      const staleRunningTasks = taskRows
        .filter((t) => t.status === 'running' && t.startedAt !== null && nowMs - Date.parse(t.startedAt) > STALE_RUNNING_MS)
        .map((t) => ({ taskId: t.id, title: t.title, startedAt: t.startedAt as string }));

      const windowStart = nowMs - ETA_WINDOW_DAYS * MS_PER_DAY;
      const recent = taskRows.filter(
        (t) => t.status === 'succeeded' && t.finishedAt !== null && Date.parse(t.finishedAt) >= windowStart,
      ).length;
      const ratePerDay = recent / ETA_WINDOW_DAYS;
      const remaining = taskRows.length - succeeded;
      const etaDays = ratePerDay > 0 ? Math.round((remaining / ratePerDay) * 10) / 10 : null;

      const riskFlags: string[] = [];
      if (taskRows.length === 0) riskFlags.push('no_tasks');
      const aliveCount = taskRows.filter((t) => (ACTIVE_TASK_STATUSES as ReadonlyArray<string>).includes(t.status)).length;
      if (aliveCount > 0 && counts.blocked === aliveCount) riskFlags.push('all_blocked');
      if (overdueTasks.length >= 3 || (overdueTasks.length >= 1 && mission.priority === 'critical')) {
        riskFlags.push('overdue_critical');
      }
      if (mission.status === 'active') {
        const lastActivity = taskRows.reduce(
          (max, t) => Math.max(max, Date.parse(t.updatedAt)),
          Math.max(Date.parse(mission.startedAt ?? mission.createdAt), Date.parse(mission.createdAt)),
        );
        if (nowMs - lastActivity > 3 * MS_PER_DAY) riskFlags.push('stalled_3_days');
      }

      return ok({
        missionId,
        status: mission.status,
        progress,
        taskCounts: counts,
        blockedTasks,
        upcomingWithin24h,
        overdueTasks,
        staleRunningTasks,
        etaDays,
        riskFlags,
        generatedAt,
      });
    },

    /** Pick the best actionable task, or `null` when nothing is ready. */
    async nextAction(missionId: string): Promise<Result<{
      readonly taskId: string;
      readonly title: string;
      readonly rationale: string;
    } | null>> {
      const loaded = await requireMission(missionId);
      if (!loaded.ok) return loaded;
      if (loaded.value.status !== 'active') return ok(null);
      const ready = await tasks.readyTasks(missionId);
      if (!ready.ok) return err(ready.error);
      const nowMs = Date.parse(deps.clock());
      const candidates = ready.value.filter((t) => windowOpen(t.scheduledFor, nowMs));
      if (candidates.length === 0) return ok(null);
      candidates.sort((a, b) => {
        const byKind = kindPriority(a.kind) - kindPriority(b.kind);
        if (byKind !== 0) return byKind;
        const aTime = a.scheduledFor === null ? Number.POSITIVE_INFINITY : Date.parse(a.scheduledFor);
        const bTime = b.scheduledFor === null ? Number.POSITIVE_INFINITY : Date.parse(b.scheduledFor);
        if (aTime !== bTime) return aTime - bTime;
        return Date.parse(a.createdAt) - Date.parse(b.createdAt);
      });
      const best = candidates[0];
      if (best === undefined) return ok(null);
      return ok({
        taskId: best.id,
        title: best.title,
        rationale: `Ready ${best.kind} task ranked first among ${candidates.length} actionable task(s).`,
      });
    },
  };
}
