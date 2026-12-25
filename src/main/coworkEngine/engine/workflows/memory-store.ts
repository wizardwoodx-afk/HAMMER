/**
 * In-memory binding for the workflow persistence port.
 *
 * Rows are kept as plain objects with assigned ids and timestamps. Ordering is
 * made deterministic by advancing a small clock on every write, so two rows
 * created inside the same millisecond still have a stable newest/oldest order.
 */

import type {
  NewWorkflowDef,
  NewWorkflowEvent,
  NewWorkflowRun,
  NewWorkflowStepRun,
  WorkflowDefRow,
  WorkflowEventRow,
  WorkflowRunFull,
  WorkflowRunRow,
  WorkflowRunWithDef,
  WorkflowStepRunRow,
  WorkflowStore,
} from './types';

let sequence = 0;

function stamp(): Date {
  sequence += 1;
  return new Date(Date.now() + sequence);
}

function nextId(prefix: string): string {
  sequence += 1;
  return `${prefix}-${sequence}`;
}

/** Build a store backed by maps; suitable for tests and single-process hosts. */
export function createInMemoryWorkflowStore(): WorkflowStore {
  const defs = new Map<string, WorkflowDefRow>();
  const runs = new Map<string, WorkflowRunRow>();
  const steps = new Map<string, WorkflowStepRunRow>();
  const events = new Map<string, WorkflowEventRow>();

  const runWithDef = (run: WorkflowRunRow): WorkflowRunWithDef => {
    const def = defs.get(run.defId);
    if (def === undefined) throw new Error(`workflow run '${run.id}' points at a missing definition`);
    return { ...run, def };
  };

  const byStartedDesc = (a: { startedAt: Date }, b: { startedAt: Date }): number =>
    b.startedAt.getTime() - a.startedAt.getTime();

  return {
    async findDef(slug, version) {
      const matching = [...defs.values()].filter(
        (row) => row.slug === slug && (version === undefined || row.version === version),
      );
      if (version !== undefined) return matching[0] ?? null;
      const active = matching.filter((row) => row.isActive).sort((a, b) => b.version - a.version);
      if (active.length > 0) return active[0] ?? null;
      return matching.sort((a, b) => b.version - a.version)[0] ?? null;
    },

    async maxDefVersion(slug) {
      const versions = [...defs.values()]
        .filter((row) => row.slug === slug)
        .map((row) => row.version);
      return versions.length === 0 ? null : Math.max(...versions);
    },

    async insertDef(input: NewWorkflowDef) {
      const row: WorkflowDefRow = { ...input, id: nextId('def'), createdAt: stamp() };
      defs.set(row.id, row);
      return row;
    },

    async deactivateDefs(slug, exceptVersion) {
      for (const row of defs.values()) {
        if (row.slug === slug && row.version !== exceptVersion && row.isActive) {
          defs.set(row.id, { ...row, isActive: false });
        }
      }
    },

    async listDefs(activeOnly) {
      return [...defs.values()]
        .filter((row) => !activeOnly || row.isActive)
        .sort((a, b) => a.slug.localeCompare(b.slug) || b.version - a.version);
    },

    async insertRun(input: NewWorkflowRun) {
      const at = stamp();
      const row: WorkflowRunRow = { ...input, id: nextId('run'), startedAt: at, finishedAt: null, updatedAt: at };
      runs.set(row.id, row);
      return row;
    },

    async findRun(id) {
      return runs.get(id) ?? null;
    },

    async findRunWithDef(id) {
      const run = runs.get(id);
      return run === undefined ? null : runWithDef(run);
    },

    async findRunFull(id): Promise<WorkflowRunFull | null> {
      const run = runs.get(id);
      if (run === undefined) return null;
      return {
        ...runWithDef(run),
        steps: [...steps.values()].filter((row) => row.runId === id),
        events: [...events.values()].filter((row) => row.runId === id),
      };
    },

    async listRuns(filter) {
      return [...runs.values()]
        .filter(
          (row) =>
            (filter.status === undefined || row.status === filter.status) &&
            (filter.correlationKey === undefined || row.correlationKey === filter.correlationKey),
        )
        .sort(byStartedDesc)
        .slice(0, Math.max(0, Math.floor(filter.limit)))
        .map(runWithDef);
    },

    async listRunIds(status, order, limit) {
      return [...runs.values()]
        .filter((row) => row.status === status)
        .sort((a, b) =>
          order === 'startedAtAsc'
            ? a.startedAt.getTime() - b.startedAt.getTime()
            : a.updatedAt.getTime() - b.updatedAt.getTime(),
        )
        .slice(0, Math.max(0, Math.floor(limit)))
        .map((row) => row.id);
    },

    async countLiveRuns(correlationKey, statuses) {
      const allowed = new Set<string>(statuses);
      return [...runs.values()].filter(
        (row) => row.correlationKey === correlationKey && allowed.has(row.status),
      ).length;
    },

    async updateRun(id, patch) {
      const current = runs.get(id);
      if (current === undefined) return;
      runs.set(id, { ...current, ...patch, updatedAt: stamp() });
    },

    async insertStep(input: NewWorkflowStepRun) {
      const row: WorkflowStepRunRow = {
        ...input,
        id: nextId('step'),
        startedAt: stamp(),
        finishedAt: null,
      };
      steps.set(row.id, row);
      return row;
    },

    async findLatestStep(runId, stepId) {
      const matching = [...steps.values()]
        .filter((row) => row.runId === runId && row.stepId === stepId)
        .sort((a, b) => byStartedDesc(a, b) || b.attempt - a.attempt);
      return matching[0] ?? null;
    },

    async listSucceededSteps(runId) {
      return [...steps.values()]
        .filter((row) => row.runId === runId && row.status === 'succeeded')
        .sort(
          (a, b) =>
            a.startedAt.getTime() - b.startedAt.getTime() || a.attempt - b.attempt,
        );
    },

    async findSucceededStepIds(runId, stepIds) {
      const allowed = new Set<string>(stepIds);
      return [
        ...new Set(
          [...steps.values()]
            .filter(
              (row) =>
                row.runId === runId && row.status === 'succeeded' && allowed.has(row.stepId),
            )
            .map((row) => row.stepId),
        ),
      ];
    },

    async countSteps(runId) {
      return [...steps.values()].filter((row) => row.runId === runId).length;
    },

    async updateStep(id, patch) {
      const current = steps.get(id);
      if (current === undefined) throw new Error(`workflow step row '${id}' was not found`);
      const updated = { ...current, ...patch };
      steps.set(id, updated);
      return updated;
    },

    async settleRunningSteps(runId, patch) {
      for (const row of steps.values()) {
        if (row.runId === runId && row.status === 'running') {
          steps.set(row.id, { ...row, ...patch });
        }
      }
    },

    async insertEvent(input: NewWorkflowEvent) {
      const row: WorkflowEventRow = {
        ...input,
        id: nextId('event'),
        createdAt: stamp(),
      };
      events.set(row.id, row);
      return row;
    },
  };
}
