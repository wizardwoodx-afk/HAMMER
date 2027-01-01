// ============================================================================
// Workflow engine: lifecycle, resumption and the scheduler tick.
// ----------------------------------------------------------------------------
// The public face of the durable workflow subsystem. executor.ts owns the
// step state machine; this module owns everything AROUND it:
//
//   define   — validate a graph, version it (max+1 per slug), activate it
//              (activation deactivates the slug's previous versions so
//              "the active version" is always exactly one row);
//   start    — resolve the def, validate the input against the def's
//              schema-lite contract, enforce correlationKey uniqueness among
//              NON-TERMINAL runs (the external world's idempotency handle),
//              create the run at the entry step and immediately processRun();
//   resume   — nudge a parked run (safe on waiting_human: processRun refuses
//              to advance a parked gate; only independent branches move);
//   cancel   — terminal-only transition that also settles in-flight steps;
//   tick     — the scheduler entry point: fire due timers, then sweep parked
//              'running' runs (join re-checks, signal waits and crash
//              recovery all live here because processRun is a no-op when
//              nothing can move);
//   replay   — rebuild the chronological decision log from steps + events
//              for debugging ("why is my run stuck at this join?").
//
// Everything returns Result<T, DomainError>; database failures fold into
// INTERNAL via the local dbCall wrapper (never throws across the boundary).
//
// This module is SERVER-ONLY — it must never be imported from client code.
// ============================================================================

import type {
  WorkflowDefRow as WorkflowDef,
  WorkflowEventRow as WorkflowEvent,
  WorkflowRunRow as WorkflowRun,
  WorkflowStepRunRow as WorkflowStepRun,
} from './types';
import { z } from 'zod';
import {
  domainError,
  err,
  getWorkflowStore,
  ok,
  type Result,
} from './types';
import {
  WORKFLOW_RUN_STATUSES,
  type WorkflowRunStatus,
} from '../shared/domainConstants';
import {
  validateGraph,
  validateWorkflowInput,
  workflowInputSchemaZod,
  type WorkflowGraph,
} from './graph-schema';
import {
  asRunStatus,
  executor,
  isTerminalRunStatus,
  parkedWaitingStep,
  withRunLock,
  type ProcessRunOutcome,
} from './executor';

// Re-exported so integrations can wire the tool bridge through the barrel
// without reaching into executor.ts.
export { setToolExecutor } from './executor';

// ---------------------------------------------------------------------------
// Tuning constants
// ---------------------------------------------------------------------------

/** Timer sweep batch per tick (oldest waiting runs first). */
const TICK_TIMER_BATCH = 25;
/** Parked-running sweep batch per tick (least recently updated first). */
const TICK_RUNNING_BATCH = 50;
/** listRuns defaults. */
const DEFAULT_LIST_LIMIT = 50;
const MAX_LIST_LIMIT = 200;
/** Statuses that still own their correlation key. */
const NON_TERMINAL_STATUSES: readonly WorkflowRunStatus[] = [
  'running',
  'waiting_human',
  'waiting_timer',
];

// ---------------------------------------------------------------------------
// Public view types
// ---------------------------------------------------------------------------

/** A versioned definition as seen by API callers. */
export interface WorkflowDefView {
  readonly id: string;
  readonly slug: string;
  readonly version: number;
  readonly name: string;
  readonly description: string;
  readonly isActive: boolean;
  readonly graph: WorkflowGraph;
  readonly inputSchema: Readonly<Record<string, unknown>>;
  readonly createdAt: number;
}

/** Lightweight definition summary (list views). */
export interface WorkflowDefSummary {
  readonly id: string;
  readonly slug: string;
  readonly version: number;
  readonly name: string;
  readonly description: string;
  readonly isActive: boolean;
  readonly entry: string;
  readonly stepCount: number;
  readonly createdAt: number;
}

/** One persisted step execution (a single attempt). */
export interface WorkflowStepRunView {
  readonly id: string;
  readonly stepId: string;
  readonly attempt: number;
  readonly status: string;
  readonly input: Readonly<Record<string, unknown>>;
  readonly output: Readonly<Record<string, unknown>>;
  readonly errorText: string;
  readonly startedAt: number;
  readonly finishedAt: number | null;
}

/** One history event (timer firings, resolutions, signals, notes). */
export interface WorkflowEventView {
  readonly id: string;
  readonly kind: string;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly createdAt: number;
}

/** A full run with its step and event history. */
export interface WorkflowRunView {
  readonly id: string;
  readonly defSlug: string;
  readonly defVersion: number;
  readonly defName: string;
  readonly status: WorkflowRunStatus;
  readonly currentStepId: string;
  readonly currentStepName: string;
  readonly waitingAt: string | undefined;
  readonly correlationKey: string | null;
  readonly input: Readonly<Record<string, unknown>>;
  readonly output: Readonly<Record<string, unknown>>;
  readonly errorText: string;
  readonly startedAt: number;
  readonly finishedAt: number | null;
  readonly steps: readonly WorkflowStepRunView[];
  readonly events: readonly WorkflowEventView[];
}

/** A run row with every relation needed by the full view. */
type RunRowFull = WorkflowRun & {
  readonly steps: readonly WorkflowStepRun[];
  readonly events: readonly WorkflowEvent[];
  readonly def: WorkflowDef;
};

/** One chronological decision in the replay log. */
export interface ReplayEntry {
  readonly at: number;
  readonly stepId: string;
  readonly kind: string;
  readonly decision: string;
  readonly input: Readonly<Record<string, unknown>> | null;
  readonly output: Readonly<Record<string, unknown>> | null;
}

/** The reconstructed decision log of a run (replay()). */
export interface ReplayLog {
  readonly runId: string;
  readonly defSlug: string;
  readonly defVersion: number;
  readonly finalStatus: WorkflowRunStatus;
  readonly entries: readonly ReplayEntry[];
}

/** tick() report for the host scheduler. */
export interface WorkflowTickResult {
  readonly timersChecked: number;
  readonly timersFired: number;
  readonly runsAdvanced: number;
}

/** define() arguments (graph arrives as unknown — validated inside). */
export interface DefineWorkflowInput {
  readonly slug: string;
  readonly name: string;
  readonly description?: string;
  readonly graph: unknown;
  readonly inputSchema?: Record<string, unknown>;
  readonly activate?: boolean;
}

/** start() arguments. */
export interface StartWorkflowInput {
  readonly slug: string;
  readonly version?: number;
  readonly input: Record<string, unknown>;
  readonly correlationKey?: string;
}

/** listRuns() filter. */
export interface ListRunsFilter {
  readonly status?: WorkflowRunStatus;
  readonly correlationKey?: string;
  readonly limit?: number;
}

/** Run summary (list views — no step/event hydration). */
export interface WorkflowRunSummary {
  readonly id: string;
  readonly defSlug: string;
  readonly defVersion: number;
  readonly status: WorkflowRunStatus;
  readonly currentStepId: string;
  readonly correlationKey: string | null;
  readonly errorText: string;
  readonly startedAt: number;
  readonly finishedAt: number | null;
}

// ---------------------------------------------------------------------------
// Argument schemas (zod — the external input boundary)
// ---------------------------------------------------------------------------

const slugSchema = z.string().min(1).max(120).regex(/^[a-z0-9][a-z0-9-]*$/);

const defineSchema = z.object({
  slug: slugSchema,
  name: z.string().min(1).max(200),
  description: z.string().max(2_000).optional(),
  graph: z.unknown(),
  inputSchema: z.record(z.string(), z.unknown()).optional(),
  activate: z.boolean().optional(),
});

const startSchema = z.object({
  slug: slugSchema,
  version: z.number().int().min(1).optional(),
  input: z.record(z.string(), z.unknown()).default({}),
  correlationKey: z.string().min(1).max(200).optional(),
});

const listRunsFilterSchema = z.object({
  status: z.enum(WORKFLOW_RUN_STATUSES).optional(),
  correlationKey: z.string().min(1).max(200).optional(),
  limit: z.number().int().min(1).max(MAX_LIST_LIMIT).optional(),
});

function zodError(scope: string, issues: readonly z.ZodIssue[]): Result<never> {
  const first = issues[0];
  const path = first === undefined ? '' : first.path.join('.');
  const message = first === undefined ? 'unknown shape' : first.message;
  return err(
    domainError('INVALID_INPUT', `${scope}${path.length > 0 ? ` at '${path}'` : ''}: ${message}`, {
      details: { scope, path },
    }),
  );
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

/**
 * Run a Result-returning database closure, folding thrown Prisma errors into
 * INTERNAL. Unlike shared `attempt` this does NOT double-wrap: the closure
 * already returns a Result, so the flat type survives.
 */
async function dbCall<T>(fn: () => Promise<Result<T>>): Promise<Result<T>> {
  try {
    return await fn();
  } catch (thrown) {
    return err(domainError('INTERNAL', thrown instanceof Error ? thrown.message : String(thrown), { retryable: true }));
  }
}

/** Parse a JSON string column defensively; corrupt rows degrade to {}. */
function parseRecord(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Corrupt storage must never break a read-only view.
  }
  return {};
}

function defNotFound(slug: string, version?: number): Result<never> {
  return err(
    domainError(
      'WORKFLOW_DEF_NOT_FOUND',
      `No workflow definition for slug '${slug}'${version !== undefined ? ` version ${version}` : ''}.`,
      { details: { slug, version: version ?? null } },
    ),
  );
}

function runNotFound(runId: string): Result<never> {
  return err(
    domainError('WORKFLOW_RUN_NOT_FOUND', `Workflow run '${runId}' was not found.`, {
      details: { runId },
    }),
  );
}

/** View builder for a def row whose graph is KNOWN-GOOD (just written). */
function defViewFromValidated(row: WorkflowDef, graph: WorkflowGraph): WorkflowDefView {
  return {
    id: row.id,
    slug: row.slug,
    version: row.version,
    name: row.name,
    description: row.description,
    isActive: row.isActive,
    graph,
    inputSchema: parseRecord(row.inputSchemaJson),
    createdAt: row.createdAt.getTime(),
  };
}

/** View builder for an arbitrary def row (re-validates the stored graph). */
function defView(row: WorkflowDef): Result<WorkflowDefView> {
  const graph = validateGraph(parseRecord(row.graphJson));
  if (!graph.ok) {
    return err(
      domainError(
        'INTERNAL',
        `Workflow definition '${row.slug}' v${row.version} holds a corrupt graph: ${graph.error.message}`,
        { retryable: false },
      ),
    );
  }
  return ok(defViewFromValidated(row, graph.value));
}

function stepView(row: WorkflowStepRun): WorkflowStepRunView {
  return {
    id: row.id,
    stepId: row.stepId,
    attempt: row.attempt,
    status: row.status,
    input: parseRecord(row.inputJson),
    output: parseRecord(row.outputJson),
    errorText: row.errorText,
    startedAt: row.startedAt.getTime(),
    finishedAt: row.finishedAt ? row.finishedAt.getTime() : null,
  };
}

function eventView(row: WorkflowEvent): WorkflowEventView {
  return {
    id: row.id,
    kind: row.kind,
    payload: parseRecord(row.payloadJson),
    createdAt: row.createdAt.getTime(),
  };
}

function runView(row: RunRowFull): WorkflowRunView {
  const graph = validateGraph(parseRecord(row.def.graphJson));
  const graphValue = graph.ok ? graph.value : null;
  const steps = [...row.steps]
    .sort((a, b) => a.startedAt.getTime() - b.startedAt.getTime() || a.attempt - b.attempt)
    .map(stepView);
  const events = [...row.events]
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
    .map(eventView);
  return {
    id: row.id,
    defSlug: row.def.slug,
    defVersion: row.def.version,
    defName: row.def.name,
    status: asRunStatus(row.status),
    currentStepId: row.currentStepId,
    currentStepName: graphValue?.steps[row.currentStepId]?.name ?? '',
    waitingAt: graphValue !== null ? parkedWaitingStep(row, graphValue) : undefined,
    correlationKey: row.correlationKey,
    input: parseRecord(row.inputJson),
    output: parseRecord(row.outputJson),
    errorText: row.errorText,
    startedAt: row.startedAt.getTime(),
    finishedAt: row.finishedAt ? row.finishedAt.getTime() : null,
    steps,
    events,
  };
}

function runSummary(row: WorkflowRun & { readonly def: WorkflowDef }): WorkflowRunSummary {
  return {
    id: row.id,
    defSlug: row.def.slug,
    defVersion: row.def.version,
    status: asRunStatus(row.status),
    currentStepId: row.currentStepId,
    correlationKey: row.correlationKey,
    errorText: row.errorText,
    startedAt: row.startedAt.getTime(),
    finishedAt: row.finishedAt ? row.finishedAt.getTime() : null,
  };
}

/**
 * Resolve the def row a start()/getDef() call targets: an explicit version is
 * exact; without one the highest ACTIVE version wins, falling back to the
 * highest version overall (a slug whose every version was deactivated is
 * still startable — deactivation is a routing hint, not a lock).
 */
async function resolveDefRow(
  slug: string,
  version?: number,
): Promise<Result<WorkflowDef>> {
  const row = await getWorkflowStore().findDef(slug, version);
  if (row === null) return defNotFound(slug, version);
  return ok(row);
}

// ---------------------------------------------------------------------------
// The workflows facade
// ---------------------------------------------------------------------------

export const workflows = {
  // ----- definitions --------------------------------------------------------

  /**
   * Register a new version of a workflow definition. Version numbers are
   * per-slug (max existing + 1) and never reused, so a run's defId always
   * points at the exact graph it was started with — definitions are immutable
   * once written, which is what makes replay() trustworthy.
   */
  async define(def: DefineWorkflowInput): Promise<Result<WorkflowDefView>> {
    const args = defineSchema.safeParse(def);
    if (!args.success) return zodError('workflow define', args.error.issues);
    const graphResult = validateGraph(args.data.graph);
    if (!graphResult.ok) return err(graphResult.error);
    if (args.data.inputSchema !== undefined) {
      const schemaCheck = workflowInputSchemaZod.safeParse(args.data.inputSchema);
      if (!schemaCheck.success) {
        return zodError('workflow define inputSchema', schemaCheck.error.issues);
      }
    }
    return dbCall(async () => {
      const store = getWorkflowStore();
      const version = (await store.maxDefVersion(args.data.slug) ?? 0) + 1;
      const activate = args.data.activate ?? true;
      const row = await store.insertDef({
        slug: args.data.slug,
        version,
        name: args.data.name,
        description: args.data.description ?? '',
        graphJson: JSON.stringify(graphResult.value),
        inputSchemaJson: JSON.stringify(args.data.inputSchema ?? {}),
        isActive: activate,
      });
      if (activate) {
        // Exactly one active version per slug: new runs resolve to the newest
        // definition while old runs keep their original defId rows.
        await store.deactivateDefs(args.data.slug, version);
      }
      return ok(defViewFromValidated(row, graphResult.value));
    });
  },

  /** List definitions (newest version of each slug by default). */
  async listDefs(activeOnly = false): Promise<Result<WorkflowDefSummary[]>> {
    return dbCall(async () => {
      const rows = await getWorkflowStore().listDefs(activeOnly);
      const seen = new Set<string>();
      const summaries: WorkflowDefSummary[] = [];
      for (const row of rows) {
        // Every version is listed unless activeOnly collapsed the slug — but
        // callers usually want one row per slug, so dedupe by slug there.
        if (activeOnly && seen.has(row.slug)) continue;
        seen.add(row.slug);
        const graph = parseRecord(row.graphJson);
        const steps = typeof graph.steps === 'object' && graph.steps !== null ? graph.steps : {};
        summaries.push({
          id: row.id,
          slug: row.slug,
          version: row.version,
          name: row.name,
          description: row.description,
          isActive: row.isActive,
          entry: typeof graph.entry === 'string' ? graph.entry : '',
          stepCount: Object.keys(steps).length,
          createdAt: row.createdAt.getTime(),
        });
      }
      return ok(summaries);
    });
  },

  /** Fetch one definition (explicit version, else the active/latest). */
  async getDef(slug: string, version?: number): Promise<Result<WorkflowDefView>> {
    return dbCall(async () => {
      const resolved = await resolveDefRow(slug, version);
      if (!resolved.ok) return err(resolved.error);
      const view = defView(resolved.value);
      if (!view.ok) return err(view.error);
      return ok(view.value);
    });
  },

  // ----- runs -----------------------------------------------------------------

  /**
   * Start a run: resolve the def, validate the input against its schema-lite
   * contract, claim the correlation key (unique among live runs) and drive
   * the first processRun() pass immediately — a workflow that begins with
   * payable steps may run all the way to its first park before returning.
   */
  async start(input: StartWorkflowInput): Promise<Result<WorkflowRunView>> {
    const args = startSchema.safeParse(input);
    if (!args.success) return zodError('workflow start', args.error.issues);
    return dbCall(async () => {
      const resolved = await resolveDefRow(args.data.slug, args.data.version);
      if (!resolved.ok) return err(resolved.error);
      const def = resolved.value;

      const inputCheck = validateWorkflowInput(
        parseRecord(def.inputSchemaJson),
        args.data.input,
      );
      if (!inputCheck.ok) return err(inputCheck.error);

      const graph = validateGraph(parseRecord(def.graphJson));
      if (!graph.ok) {
        return err(
          domainError(
            'INTERNAL',
            `Workflow definition '${def.slug}' v${def.version} holds a corrupt graph: ${graph.error.message}`,
            { retryable: false },
          ),
        );
      }

      if (args.data.correlationKey !== undefined) {
        const live = await getWorkflowStore().countLiveRuns(
          args.data.correlationKey,
          [...NON_TERMINAL_STATUSES],
        );
        if (live > 0) {
          return err(
            domainError(
              'WORKFLOW_CORRELATION_CONFLICT',
              `correlation key '${args.data.correlationKey}' is already claimed by a live run.`,
              { details: { correlationKey: args.data.correlationKey, liveRuns: live } },
            ),
          );
        }
      }

      const store = getWorkflowStore();
      const run = await store.insertRun({
        defId: def.id,
        status: 'running',
        correlationKey: args.data.correlationKey ?? null,
        inputJson: JSON.stringify(inputCheck.value),
        outputJson: '{}',
        currentStepId: graph.value.entry,
        errorText: '',
      });
      await store.insertEvent({
        runId: run.id,
        kind: 'note',
        payloadJson: JSON.stringify({
          type: 'run_started',
          defSlug: def.slug,
          defVersion: def.version,
          entry: graph.value.entry,
          correlationKey: args.data.correlationKey ?? null,
        }),
      });

      // First advance. An error here leaves the durable run in place for
      // inspection — it is returned, not swallowed.
      const outcome = await executor.processRun(run.id);
      if (!outcome.ok) return err(outcome.error);

      const full = await getWorkflowStore().findRunFull(run.id);
      if (full === null) return runNotFound(run.id);
      return ok(runView(full));
    });
  },

  /**
   * Nudge a non-terminal run. Safe on any park: processRun never advances a
   * human/timer gate, and parked signal/join cursors simply re-check their
   * condition. Terminal runs are an explicit invalid transition.
   */
  async resume(runId: string): Promise<Result<ProcessRunOutcome>> {
    return dbCall(async () => {
      const run = await getWorkflowStore().findRun(runId);
      if (run === null) return runNotFound(runId);
      const status = asRunStatus(run.status);
      if (isTerminalRunStatus(status)) {
        return err(
          domainError(
            'WORKFLOW_INVALID_TRANSITION',
            `Run '${runId}' is '${status}' — a terminal run cannot be resumed.`,
            { details: { runId, status } },
          ),
        );
      }
      return executor.processRun(runId);
    });
  },

  /**
   * Cancel a non-terminal run: status flips to 'cancelled', in-flight step
   * rows settle as cancelled, and the reason is recorded for the audit trail.
   */
  async cancel(runId: string, reason?: string): Promise<Result<WorkflowRunView>> {
    return dbCall(async () => {
      const run = await getWorkflowStore().findRun(runId);
      if (run === null) return runNotFound(runId);
      const status = asRunStatus(run.status);
      if (isTerminalRunStatus(status)) {
        return err(
          domainError(
            'WORKFLOW_INVALID_TRANSITION',
            `Run '${runId}' is '${status}' — a terminal run cannot be cancelled.`,
            { details: { runId, status } },
          ),
        );
      }
      // Serialize against an in-flight processRun so cancellation can never
      // interleave with a step transition half-way through.
      await withRunLock(runId, async () => {
        const store = getWorkflowStore();
        await store.updateRun(runId, {
          status: 'cancelled', errorText: reason ?? '', finishedAt: new Date(),
        });
        await store.settleRunningSteps(runId, { status: 'cancelled', finishedAt: new Date() });
        await store.insertEvent({
          runId,
          kind: 'note',
          payloadJson: JSON.stringify({ type: 'run_cancelled', reason: reason ?? '' }),
        });
      });
      const full = await getWorkflowStore().findRunFull(runId);
      if (full === null) return runNotFound(runId);
      return ok(runView(full));
    });
  },

  /** Full run view: status, cursors, step history and event history. */
  async getRun(runId: string): Promise<Result<WorkflowRunView>> {
    return dbCall(async () => {
      const full = await getWorkflowStore().findRunFull(runId);
      if (full === null) return runNotFound(runId);
      return ok(runView(full));
    });
  },

  /** Filtered run summaries, newest first. */
  async listRuns(filter?: ListRunsFilter): Promise<Result<WorkflowRunSummary[]>> {
    const parsed = listRunsFilterSchema.safeParse(filter ?? {});
    if (!parsed.success) return zodError('workflow listRuns', parsed.error.issues);
    return dbCall(async () => {
      const rows = await getWorkflowStore().listRuns({
        status: parsed.data.status,
        correlationKey: parsed.data.correlationKey,
        limit: parsed.data.limit ?? DEFAULT_LIST_LIMIT,
      });
      return ok(rows.map(runSummary));
    });
  },

  // ----- park resolution --------------------------------------------------------

  /**
   * Deliver a named signal. The executor validates that the run is parked on
   * a signal step whose declared name matches; stale or mismatched signals
   * are explicit errors, not silent drops.
   */
  async fireSignal(runId: string, signal: string): Promise<Result<ProcessRunOutcome>> {
    if (typeof signal !== 'string' || signal.length === 0 || signal.length > 120) {
      return err(
        domainError('INVALID_INPUT', 'signal must be a non-empty string (max 120 chars).', {
          details: { field: 'signal' },
        }),
      );
    }
    return executor.fireSignal(runId, signal);
  },

  /**
   * Resolve a parked human approval. Approval continues the run; rejection
   * fails it with errorText 'human rejected: <note>'.
   */
  async humanResolution(
    runId: string,
    approved: boolean,
    note?: string,
  ): Promise<Result<ProcessRunOutcome>> {
    if (note !== undefined && note.length > 2_000) {
      return err(
        domainError('INVALID_INPUT', 'resolution note must be at most 2,000 characters.', {
          details: { field: 'note' },
        }),
      );
    }
    return executor.resolveHuman(runId, approved, note);
  },

  // ----- scheduler -----------------------------------------------------------------

  /**
   * The host scheduler heartbeat. Two sweeps:
   *   1. waiting_timer runs (oldest first) — fire the due ones (the persisted
   *      fireAt decides, so late ticks fire late but never drift);
   *   2. 'running' runs (least recently updated first) — a processRun no-op
   *      pass that re-checks parked joins, matches parked signals and picks
   *      up runs orphaned by a crash.
   * One broken run never aborts the sweep; its error is skipped and the next
   * tick tries again (self-healing).
   */
  async tick(): Promise<Result<WorkflowTickResult>> {
    return dbCall(async () => {
      let timersChecked = 0;
      let timersFired = 0;
      let runsAdvanced = 0;

      const store = getWorkflowStore();
      const timerRuns = await store.listRunIds(
        'waiting_timer',
        'startedAtAsc',
        TICK_TIMER_BATCH,
      );
      for (const runId of timerRuns) {
        timersChecked += 1;
        const fired = await executor.fireDueTimer(runId);
        if (!fired.ok) continue;
        if (fired.value.fired) {
          timersFired += 1;
          if (fired.value.outcome?.advanced === true) runsAdvanced += 1;
        }
      }

      const runningRuns = await store.listRunIds(
        'running',
        'updatedAtAsc',
        TICK_RUNNING_BATCH,
      );
      for (const runId of runningRuns) {
        const advanced = await executor.processRun(runId);
        if (advanced.ok && advanced.value.advanced) runsAdvanced += 1;
      }

      return ok({ timersChecked, timersFired, runsAdvanced });
    });
  },

  // ----- debugging -------------------------------------------------------------------

  /**
   * Rebuild the chronological decision log from step rows and events: every
   * start, success, failure, park, resolution and spawn in time order — the
   * debugging surface for "why is this run where it is".
   */
  async replay(runId: string): Promise<Result<ReplayLog>> {
    return dbCall(async () => {
      const full = await getWorkflowStore().findRunFull(runId);
      if (full === null) return runNotFound(runId);

      const graph = validateGraph(parseRecord(full.def.graphJson));
      const kindOf = (stepId: string): string =>
        graph.ok ? (graph.value.steps[stepId]?.kind ?? 'unknown') : 'unknown';

      const entries: ReplayEntry[] = [];
      for (const step of full.steps) {
        entries.push({
          at: step.startedAt.getTime(),
          stepId: step.stepId,
          kind: kindOf(step.stepId),
          decision: 'step_started',
          input: parseRecord(step.inputJson),
          output: null,
        });
        const decision =
          step.status === 'succeeded'
            ? 'step_succeeded'
            : step.status === 'failed'
              ? 'step_failed'
              : step.status === 'cancelled'
                ? 'step_cancelled'
                : 'step_pending';
        entries.push({
          at: (step.finishedAt ?? step.startedAt).getTime(),
          stepId: step.stepId,
          kind: kindOf(step.stepId),
          decision,
          input: null,
          output: parseRecord(step.outputJson),
        });
      }
      for (const event of full.events) {
        const payload = parseRecord(event.payloadJson);
        entries.push({
          at: event.createdAt.getTime(),
          stepId: typeof payload.stepId === 'string' ? payload.stepId : '',
          kind: 'event',
          decision: eventDecision(event.kind, payload),
          input: payload,
          output: null,
        });
      }
      // Array.prototype.sort is stable, so equal timestamps keep their
      // insertion (fetch) order — steps before events at the same millisecond.
      entries.sort((a, b) => a.at - b.at);

      return ok({
        runId,
        defSlug: full.def.slug,
        defVersion: full.def.version,
        finalStatus: asRunStatus(full.status),
        entries,
      });
    });
  },
} as const;

/** Map an event row to a human-readable replay decision label. */
function eventDecision(kind: string, payload: Record<string, unknown>): string {
  switch (kind) {
    case 'timer_fired':
      return 'timer_fired';
    case 'human_resolved':
      return 'human_resolved';
    case 'signal':
      return 'signal_received';
    case 'spawned_child':
      return 'branch_spawned';
    default:
      return typeof payload.type === 'string' ? payload.type : 'note';
  }
}
