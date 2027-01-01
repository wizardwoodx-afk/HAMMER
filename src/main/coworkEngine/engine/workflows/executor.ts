// ============================================================================
// Workflow executor: the durable step state machine.
// ----------------------------------------------------------------------------
// This is the engine's heart: executor.processRun(runId) drives a persisted
// WorkflowRun forward "while progress is possible", durable-workflow style:
//
//   * every step transition is written to the database BEFORE the run moves
//     on (WorkflowStepRun rows + WorkflowEvent history), so a crash at any
//     point leaves an exact resume position;
//   * runs PARK instead of blocking: human_approval waits for
//     humanResolution(), timer waits for the scheduler tick to observe the
//     persisted fireAt, signal waits for fireSignal();
//   * parallel_fork expands one cursor into N per-branch cursors stored in
//     run.outputJson.__cursors (documented internal shape
//     { branchStepId: currentStepId }); join folds them back with completion
//     counting over succeeded step rows;
//   * crash recovery: a non-revisitable step that already has a succeeded row
//     is never re-paid (skip-replay); steps inside parking loops are
//     deliberately at-least-once (a succeeded row is ambiguous between "this
//     visit finished" and "a previous loop iteration did"), which mirrors
//     durable-workflow activity semantics — the tool bridge owns idempotency.
//
// Delivery guarantees, honestly stated:
//   * within one process, a per-run promise-chain mutex serializes all
//     executor entry points (processRun / resolveHuman / fireSignal /
//     fireDueTimer) so two ticks can never double-execute a step;
//   * the LLM router and the injected tool bridge expose no AbortSignal, so
//     step timeouts race the promise and DISCARD the loser (the loser keeps
//     running detached; the run is protected, which is what durability needs).
//
// Tool calls go through an INJECTABLE bridge (setToolExecutor) because the
// real executor lives in agent/tools and importing it here would create a
// circular dependency. Unwired by default: a tool_call step fails with an
// explicit INTERNAL error instead of silently no-oping.
//
// This module is SERVER-ONLY — it must never be imported from client code.
// ============================================================================

import type {
  WorkflowDefRow as WorkflowDef,
  WorkflowRunRow as WorkflowRun,
  WorkflowStepRunRow as WorkflowStepRun,
} from './types';
import { z } from 'zod';
import {
  domainError,
  err,
  Errors,
  getWorkflowLlm,
  getWorkflowStore,
  ok,
  type Result,
} from './types';
import type { ProviderMessage } from '../llm';
import {
  MODEL_ROLES,
  WORKFLOW_RUN_STATUSES,
  type WorkflowRunStatus,
  type WorkflowStepKind,
} from '../shared/domainConstants';
import {
  revisitableSteps,
  stepsFlowingInto,
  validateGraph,
  type WorkflowGraph,
  type WorkflowStepDef,
} from './graph-schema';

// ---------------------------------------------------------------------------
// Tuning constants
// ---------------------------------------------------------------------------

/** Default retries after the first failed attempt (tool_call / llm_call). */
export const DEFAULT_RETRY_MAX = 2;
/** Transforms are pure: a failure is an authoring bug, retries cannot fix it. */
const TRANSFORM_RETRY_MAX = 0;
/** Full-jitter backoff window between step attempts (reused from reliability). */
const RETRY_BASE_DELAY_MS = 250;
const RETRY_MAX_DELAY_MS = 4_000;
/**
 * Hard cap on step rows per run. Parking loops are legal, so the only line of
 * defense against a runaway loop (a signal that auto-fires in-process, a
 * graph bug) is a total work budget — past it the run FAILS with
 * LOOP_DETECTED instead of burning the process forever.
 */
const MAX_STEP_EXECUTIONS_PER_RUN = 500;
/** Safety bound on processRun rounds (each round executes >= 1 step). */
const MAX_LOOP_ROUNDS = 256;
/** Nesting cap for param placeholder resolution (JSON data is shallow). */
const MAX_RESOLVE_DEPTH = 8;
/** Fallback JSON instruction when an llm_call step omits schemaHint. */
const DEFAULT_JSON_HINT = 'Return a single valid JSON object and nothing else.';
/** Default options on a human approval card. */
const DEFAULT_APPROVAL_OPTIONS: readonly string[] = ['approve', 'reject'];

// ---------------------------------------------------------------------------
// Public result shapes
// ---------------------------------------------------------------------------

/** What one processRun pass accomplished. */
export interface ProcessRunOutcome {
  readonly advanced: boolean;
  readonly status: WorkflowRunStatus;
  readonly waitingAt?: string;
}

/** Timer wake result for the tick loop. */
export interface TimerFireOutcome {
  readonly fired: boolean;
  readonly outcome: ProcessRunOutcome | null;
}

// ---------------------------------------------------------------------------
// globalThis registries (HMR-safe): tool bridge + per-run mutex
// ---------------------------------------------------------------------------

/**
 * The injectable tool bridge. The real implementation (agent tool executor
 * behind the policy enforcement point) is wired at integration time to avoid
 * a circular import; until then tool_call steps fail loudly.
 */
export type ToolExecutorFn = (
  tool: string,
  args: Record<string, unknown>,
  runId: string,
) => Promise<Result<{ readonly output: string }>>;

interface ExecutorGlobal {
  __coworkWorkflowToolExecutor?: ToolExecutorFn;
  __coworkWorkflowRunLocks?: Map<string, Promise<void>>;
}

const executorGlobal = globalThis as unknown as ExecutorGlobal;

export function setToolExecutor(fn: ToolExecutorFn): void {
  executorGlobal.__coworkWorkflowToolExecutor = fn;
}

async function unwiredToolExecutor(
  tool: string,
): Promise<Result<{ readonly output: string }>> {
  return err(
    domainError('INTERNAL', `tool executor not wired: step wants tool '${tool}'`, {
      details: { tool },
      retryable: false,
    }),
  );
}

function toolExecutorBridge(): ToolExecutorFn {
  return executorGlobal.__coworkWorkflowToolExecutor ?? unwiredToolExecutor;
}

function runLocks(): Map<string, Promise<void>> {
  executorGlobal.__coworkWorkflowRunLocks ??= new Map();
  return executorGlobal.__coworkWorkflowRunLocks;
}

/**
 * Serialize all work on one run. The chain is built from non-rejecting
 * promises only (each link resolves when its owner releases), so a throw in
 * one critical section can never poison the chain for the next caller.
 */
export async function withRunLock<T>(runId: string, fn: () => Promise<T>): Promise<T> {
  const locks = runLocks();
  const previous = locks.get(runId) ?? Promise.resolve();
  let unlock: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    unlock = resolve;
  });
  const ours = previous.then(() => gate);
  locks.set(runId, ours);
  await previous;
  try {
    return await fn();
  } finally {
    unlock();
    // Later arrivals have already replaced our entry; only the last link
    // cleans the map slot up (bounded memory across a long-lived process).
    if (locks.get(runId) === ours) locks.delete(runId);
  }
}

// ---------------------------------------------------------------------------
// Status guards & JSON row helpers
// ---------------------------------------------------------------------------

export function asRunStatus(value: string): WorkflowRunStatus {
  return (WORKFLOW_RUN_STATUSES as readonly string[]).includes(value)
    ? (value as WorkflowRunStatus)
    : 'running';
}

export function isTerminalRunStatus(status: WorkflowRunStatus): boolean {
  return status === 'succeeded' || status === 'failed' || status === 'cancelled';
}

/** Parse a JSON string column defensively; corrupt rows degrade to {}. */
function parseRecord(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // A corrupt envelope must never crash the state machine.
  }
  return {};
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/** Full-jitter exponential backoff between step attempts. */
function backoffDelayMs(attempt: number, base: number, max: number): number {
  const safeAttempt = Number.isFinite(attempt) ? Math.max(1, Math.floor(attempt)) : 1;
  const safeBase = Number.isFinite(base) ? Math.max(0, base) : 0;
  const safeMax = Number.isFinite(max) ? Math.max(0, max) : 0;
  const exponent = Math.min(30, safeAttempt - 1);
  const cap = Math.min(safeMax, safeBase * 2 ** exponent);
  if (cap <= 0) return 0;
  return Math.floor(Math.random() * (cap + 1));
}

// ---------------------------------------------------------------------------
// Step param schemas (zod — validated at execution, post-placeholder-resolution)
// ---------------------------------------------------------------------------

const llmParamsSchema = z.object({
  prompt: z.string().min(1).max(32_000),
  role: z.enum(MODEL_ROLES).optional(),
  maxTokens: z.number().int().min(16).max(32_000).optional(),
  temperature: z.number().min(0).max(2).optional(),
  system: z.string().min(1).max(8_000).optional(),
  format: z.enum(['text', 'json']).optional(),
  schemaHint: z.string().min(1).max(4_000).optional(),
});

const toolParamsSchema = z.object({
  tool: z.string().min(1).max(120),
  args: z.record(z.string(), z.unknown()).default({}),
});

const transformParamsSchema = z.discriminatedUnion('expression', [
  z.object({
    expression: z.literal('template'),
    template: z.string().min(1).max(32_000),
  }),
  z.object({
    expression: z.literal('jsonpath'),
    source: z.string().min(1).max(64),
    path: z.string().min(2).max(512),
  }),
  z.object({
    expression: z.literal('concat'),
    parts: z.array(z.string().min(1).max(2_000)).min(1).max(64),
    separator: z.string().max(64).optional(),
  }),
]);

const humanParamsSchema = z.object({
  question: z.string().min(1).max(4_000),
  options: z.array(z.string().min(1).max(64)).min(1).max(8).optional(),
  context: z.string().max(8_000).optional(),
});

/** Exactly one of durationMs / until — a timer with both (or neither) is a bug. */
const timerParamsSchema = z
  .object({
    durationMs: z.number().int().min(1).max(2_147_483_647).optional(),
    until: z.union([z.string().min(1).max(64), z.number()]).optional(),
  })
  .refine((v) => (v.durationMs !== undefined) !== (v.until !== undefined), {
    message: 'timer step requires exactly one of durationMs or until',
  });

const signalParamsSchema = z.object({
  signal: z.string().min(1).max(120),
});

/** Fold a zod failure into INVALID_INPUT with the failing path inline. */
function paramError(scope: string, issues: readonly z.ZodIssue[]): Result<never> {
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
// Placeholder resolver — {{context.*}} and {{steps.stepId.*}} (shared)
// ---------------------------------------------------------------------------
// Resolution happens exactly once per string: values pulled out of step
// outputs are NEVER re-scanned for placeholders, so an LLM that echoes
// "{{context.foo}}" into its content cannot inject a second resolution pass.

export interface ResolutionScope {
  /** The run's start input — the {{context.*}} namespace. */
  readonly input: Record<string, unknown>;
  /** stepId -> output object of the latest succeeded attempt — {{steps.*}}. */
  readonly stepOutputs: Readonly<Record<string, unknown>>;
}

const PLACEHOLDER = /\{\{\s*([A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*)\s*\}\}/g;

/** Walk a dotted path over objects/arrays with strict narrowing. */
function lookupPath(root: unknown, segments: readonly string[], ref: string): Result<unknown> {
  let current: unknown = root;
  for (const segment of segments) {
    if (Array.isArray(current)) {
      const index = Number(segment);
      if (!Number.isInteger(index) || index < 0 || index >= current.length) {
        return err(
          domainError('INVALID_INPUT', `Reference '{{${ref}}}' cannot index array at '${segment}'.`, {
            details: { ref, segment },
          }),
        );
      }
      current = current[index];
      continue;
    }
    if (isRecord(current)) {
      if (!(segment in current)) {
        return err(
          domainError('INVALID_INPUT', `Reference '{{${ref}}}' points at missing key '${segment}'.`, {
            details: { ref, segment },
          }),
        );
      }
      current = current[segment];
      continue;
    }
    return err(
      domainError('INVALID_INPUT', `Reference '{{${ref}}}' cannot descend into a ${typeof current} at '${segment}'.`, {
        details: { ref, segment },
      }),
    );
  }
  return ok(current);
}

/** Resolve one reference (without braces) against the scope. */
function resolveRef(ref: string, scope: ResolutionScope): Result<unknown> {
  const segments = ref.split('.');
  const head = segments[0] ?? '';
  if (head === 'context') {
    return lookupPath(scope.input, segments.slice(1), ref);
  }
  if (head === 'steps') {
    const stepId = segments[1] ?? '';
    const root = scope.stepOutputs[stepId];
    if (root === undefined) {
      return err(
        domainError('INVALID_INPUT', `Reference '{{${ref}}}' points at unknown or not-yet-succeeded step '${stepId}'.`, {
          details: { ref, stepId },
        }),
      );
    }
    return lookupPath(root, segments.slice(2), ref);
  }
  // Bare {{stepId.field}} sugar.
  const root = scope.stepOutputs[head];
  if (root === undefined) {
    return err(
      domainError('INVALID_INPUT', `Reference '{{${ref}}}' points at unknown or not-yet-succeeded step '${head}'.`, {
        details: { ref, stepId: head },
      }),
    );
  }
  return lookupPath(root, segments.slice(1), ref);
}

/** Stringify a resolved value for embedding inside a larger string. */
function stringifyValue(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === null) return 'null';
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(value) ?? 'null';
}

/**
 * Resolve placeholders in one string. A string that IS exactly one
 * placeholder returns the value with its original type — this is what lets a
 * tool arg like "content": "{{steps.fetch.result}}" carry numbers, arrays or
 * objects instead of a stringified copy.
 */
export function resolvePlaceholders(text: string, scope: ResolutionScope): Result<unknown> {
  const matches = [...text.matchAll(PLACEHOLDER)];
  if (matches.length === 0) return ok(text);
  if (matches.length === 1 && matches[0]?.[0] === text) {
    return resolveRef(matches[0][1] ?? '', scope);
  }
  let out = '';
  let cursor = 0;
  for (const match of matches) {
    const at = match.index ?? 0;
    const value = resolveRef(match[1] ?? '', scope);
    if (!value.ok) return value;
    out += text.slice(cursor, at) + stringifyValue(value.value);
    cursor = at + match[0].length;
  }
  out += text.slice(cursor);
  return ok(out);
}

/** Recursively resolve a params object (strings only; arrays/objects walked). */
export function deepResolveParams(
  node: unknown,
  scope: ResolutionScope,
  depth = 0,
): Result<unknown> {
  if (depth > MAX_RESOLVE_DEPTH) {
    return err(
      domainError('INVALID_INPUT', `Params nesting exceeds ${MAX_RESOLVE_DEPTH} levels.`, {
        details: { depth },
      }),
    );
  }
  if (typeof node === 'string') return resolvePlaceholders(node, scope);
  if (Array.isArray(node)) {
    const out: unknown[] = [];
    for (const item of node) {
      const resolved = deepResolveParams(item, scope, depth + 1);
      if (!resolved.ok) return resolved;
      out.push(resolved.value);
    }
    return ok(out);
  }
  if (isRecord(node)) {
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(node)) {
      const resolved = deepResolveParams(value, scope, depth + 1);
      if (!resolved.ok) return resolved;
      out[key] = resolved.value;
    }
    return ok(out);
  }
  return ok(node);
}

// ---------------------------------------------------------------------------
// jsonpath subset ($.a.b, $.a[0].b, $.a[*].b)
// ---------------------------------------------------------------------------
// Full jsonpath is a language; workflows need exactly three moves — key
// descent, index, wildcard-flatten — because the graphs are authored, not
// arbitrary. Unsupported syntax fails with the offending path in details.

export function jsonpathQuery(root: unknown, path: string): Result<unknown> {
  if (!path.startsWith('$')) {
    return err(
      domainError('INVALID_INPUT', `jsonpath '${path}' must start with '$'.`, { details: { path } }),
    );
  }
  if (!/^(\.[A-Za-z0-9_-]+|\[\d+\]|\[\*\])*$/.test(path.slice(1))) {
    return err(
      domainError(
        'INVALID_INPUT',
        `jsonpath '${path}' is not supported (allowed: $.a.b, $.a[0].b, $.a[*].b).`,
        { details: { path } },
      ),
    );
  }
  const tokens = path.slice(1).match(/\.[A-Za-z0-9_-]+|\[\d+\]|\[\*\]/g) ?? [];
  let currents: unknown[] = [root];
  for (const token of tokens) {
    const next: unknown[] = [];
    if (token.startsWith('.')) {
      const key = token.slice(1);
      for (const current of currents) {
        if (!isRecord(current)) {
          return err(
            domainError('INVALID_INPUT', `jsonpath '${path}' cannot read key '${key}' of a non-object.`, {
              details: { path, key },
            }),
          );
        }
        if (!(key in current)) {
          return err(
            domainError('INVALID_INPUT', `jsonpath '${path}' misses key '${key}'.`, {
              details: { path, key },
            }),
          );
        }
        next.push(current[key]);
      }
    } else if (token === '[*]') {
      for (const current of currents) {
        if (!Array.isArray(current)) {
          return err(
            domainError('INVALID_INPUT', `jsonpath '${path}' cannot wildcard a non-array.`, {
              details: { path },
            }),
          );
        }
        next.push(...current);
      }
    } else {
      const index = Number(token.slice(1, -1));
      for (const current of currents) {
        if (!Array.isArray(current)) {
          return err(
            domainError('INVALID_INPUT', `jsonpath '${path}' cannot index a non-array.`, {
              details: { path },
            }),
          );
        }
        if (index < 0 || index >= current.length) {
          return err(
            domainError('INVALID_INPUT', `jsonpath '${path}' index ${index} is out of bounds.`, {
              details: { path, index },
            }),
          );
        }
        next.push(current[index]);
      }
    }
    currents = next;
  }
  return ok(currents.length === 1 ? currents[0] : currents);
}

// ---------------------------------------------------------------------------
// Cursor model — run.currentStepId (single) / outputJson.__cursors (multi)
// ---------------------------------------------------------------------------
// Internal shape of WorkflowRun.outputJson while branches are in flight:
//   { "__cursors": { "<branchStepId>": "<currentStepId>", ... } }
// branchStepId is the fork's successor that opened the branch; the value is
// where that branch currently stands. Single-cursor runs keep the classic
// currentStepId and no __cursors key, so legacy views stay meaningful.

const CURSORS_KEY = '__cursors';

export interface CursorRef {
  readonly branch: string;
  readonly stepId: string;
}

/** Structural slice of WorkflowRun the cursor model needs (query-friendly). */
interface CursorState {
  readonly currentStepId: string;
  readonly outputJson: string;
}

function readCursorMap(run: CursorState): Record<string, string> {
  const raw = parseRecord(run.outputJson)[CURSORS_KEY];
  if (!isRecord(raw)) return {};
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === 'string' && value.length > 0) out[key] = value;
  }
  return out;
}

/** Every active cursor: single mode synthesizes one from currentStepId. */
export function activeCursors(run: CursorState): CursorRef[] {
  if (run.currentStepId !== '') {
    return [{ branch: run.currentStepId, stepId: run.currentStepId }];
  }
  return Object.entries(readCursorMap(run)).map(([branch, stepId]) => ({ branch, stepId }));
}

/**
 * Unique cursor key for a step: nested forks that share a lane (two forks
 * both fanning into the same step id) must keep separate cursors, so the
 * second arrival gets a '#n' suffix instead of overwriting the first.
 */
function mergeCursorKey(cursors: Record<string, string>, key: string): string {
  if (!(key in cursors)) return key;
  let n = 2;
  while (`${key}#${n}` in cursors) n += 1;
  return `${key}#${n}`;
}

/** Persist cursor state (merge-preserving other outputJson keys). */
async function writeCursors(
  runId: string,
  currentStepId: string,
  cursors: Record<string, string> | null,
): Promise<void> {
  const store = getWorkflowStore();
  const run = await store.findRun(runId);
  const output = parseRecord(run?.outputJson ?? '{}');
  if (cursors === null || Object.keys(cursors).length === 0) {
    delete output[CURSORS_KEY];
  } else {
    output[CURSORS_KEY] = cursors;
  }
  await store.updateRun(runId, { currentStepId, outputJson: JSON.stringify(output) });
}

async function recordEvent(
  runId: string,
  kind: 'note' | 'timer_fired' | 'human_resolved' | 'signal' | 'spawned_child',
  payload: Record<string, unknown>,
): Promise<void> {
  await getWorkflowStore().insertEvent({ runId, kind, payloadJson: JSON.stringify(payload) });
}

async function noteEvent(runId: string, payload: Record<string, unknown>): Promise<void> {
  await recordEvent(runId, 'note', payload);
}

async function emitSpawnedChildren(
  runId: string,
  from: string,
  branches: readonly string[],
): Promise<void> {
  for (const branch of branches) {
    await recordEvent(runId, 'spawned_child', { from, to: branch });
  }
}

/**
 * Move the branch's cursor forward after a step completed.
 *
 *   next = []      -> the branch ends (cursor removed; the main loop finishes
 *                     the run when no cursor remains);
 *   next = [one]   -> sequential advance;
 *   next = [many]  -> fan-out: the branch cursor is replaced by one cursor
 *                     per successor (parallel_fork semantics — but any
 *                     multi-next step fans out, the kind is the declarative
 *                     form);
 *   foldStepId     -> additionally remove every OTHER cursor parked on that
 *                     step (how a join collapses its arriving branches into
 *                     a single continuation).
 *
 * Re-reads the run first: several cursors advance within one round and each
 * advance must build on the previous write, never on a stale snapshot.
 */
async function advanceCursors(
  runId: string,
  branch: string,
  next: readonly string[],
  foldStepId?: string,
): Promise<void> {
  const store = getWorkflowStore();
  const run = await store.findRun(runId);
  if (run === null) return;

  if (run.currentStepId !== '') {
    if (next.length === 0) {
      await writeCursors(runId, '', null);
    } else if (next.length === 1) {
      await store.updateRun(runId, { currentStepId: next[0] });
    } else {
      const cursors: Record<string, string> = {};
      for (const target of next) cursors[mergeCursorKey(cursors, target)] = target;
      await writeCursors(runId, '', cursors);
      await emitSpawnedChildren(runId, branch, next);
    }
    return;
  }

  const cursors = readCursorMap(run);
  delete cursors[branch];
  if (foldStepId !== undefined) {
    for (const [other, target] of Object.entries(cursors)) {
      if (target === foldStepId) delete cursors[other];
    }
  }
  for (const target of next) cursors[mergeCursorKey(cursors, target)] = target;
  if (next.length >= 2) await emitSpawnedChildren(runId, branch, next);

  const keys = Object.keys(cursors);
  if (keys.length === 0) {
    await writeCursors(runId, '', null);
  } else if (keys.length === 1) {
    // Collapse back to single-cursor mode so currentStepId stays meaningful
    // for views and for signal/human parks on the surviving lane.
    await writeCursors(runId, cursors[keys[0] as string], null);
  } else {
    await writeCursors(runId, '', cursors);
  }
}

// ---------------------------------------------------------------------------
// Step-run row helpers
// ---------------------------------------------------------------------------

async function latestStepRow(runId: string, stepId: string): Promise<WorkflowStepRun | null> {
  return getWorkflowStore().findLatestStep(runId, stepId);
}

async function createStepRow(
  runId: string,
  stepId: string,
  attempt: number,
  input: Record<string, unknown>,
): Promise<WorkflowStepRun> {
  const row = await getWorkflowStore().insertStep({
    runId,
    stepId,
    attempt,
    status: 'running',
    inputJson: JSON.stringify(input),
    outputJson: '{}',
    errorText: '',
  });
  // step_started fires on row creation only — an adopted (crash-recovery)
  // row already has its history entry and must not duplicate it.
  await noteEvent(runId, { type: 'step_started', stepId, attempt, input });
  return row;
}

async function finishStepRow(
  rowId: string,
  status: 'succeeded' | 'failed',
  output: Record<string, unknown> | null,
  errorText: string,
): Promise<void> {
  await getWorkflowStore().updateStep(rowId, {
    status,
    outputJson: JSON.stringify(output ?? {}),
    errorText,
    finishedAt: new Date(),
  });
}

/** stepId -> latest succeeded output (later attempts overwrite earlier ones). */
async function loadStepOutputs(runId: string): Promise<Record<string, unknown>> {
  const rows = await getWorkflowStore().listSucceededSteps(runId);
  const outputs: Record<string, unknown> = {};
  for (const row of rows) outputs[row.stepId] = parseRecord(row.outputJson);
  return outputs;
}

// ---------------------------------------------------------------------------
// Run context loading
// ---------------------------------------------------------------------------

interface RunContext {
  readonly run: WorkflowRun;
  readonly runId: string;
  readonly graph: WorkflowGraph;
  readonly revisitable: ReadonlySet<string>;
  readonly input: Record<string, unknown>;
}

/** A run row with its definition eagerly included (typed home for include). */
interface RunRowWithDef extends WorkflowRun {
  readonly def: WorkflowDef;
}

/** Build a RunContext from an already-loaded run row (graph is re-validated). */
function contextFromRun(run: RunRowWithDef): Result<RunContext> {
  const graph = validateGraph(parseRecord(run.def.graphJson));
  if (!graph.ok) {
    return err(
      domainError(
        'INTERNAL',
        `Workflow definition '${run.def.slug}' v${run.def.version} holds an invalid graph: ${graph.error.message}`,
        { retryable: false },
      ),
    );
  }
  return ok({
    run,
    runId: run.id,
    graph: graph.value,
    revisitable: revisitableSteps(graph.value),
    input: parseRecord(run.inputJson),
  });
}

async function loadRunContext(runId: string): Promise<Result<RunContext>> {
  const run = await getWorkflowStore().findRunWithDef(runId);
  if (run === null) {
    return err(
      domainError('WORKFLOW_RUN_NOT_FOUND', `Workflow run '${runId}' was not found.`, {
        details: { runId },
      }),
    );
  }
  return contextFromRun(run);
}

function firstCursorOfKind(ctx: RunContext, kind: WorkflowStepKind): CursorRef | null {
  for (const cursor of activeCursors(ctx.run)) {
    if (ctx.graph.steps[cursor.stepId]?.kind === kind) return cursor;
  }
  return null;
}

/**
 * The step a non-terminal run is currently waiting at (for views): the human
 * gate or timer it parked on, else a parked signal, else a join still
 * counting arrivals.
 */
export function parkedWaitingStep(run: WorkflowRun, graph: WorkflowGraph): string | undefined {
  const status = asRunStatus(run.status);
  if (isTerminalRunStatus(status)) return undefined;
  const ctx: RunContext = { run, runId: run.id, graph, revisitable: revisitableSteps(graph), input: {} };
  if (status === 'waiting_human') {
    return firstCursorOfKind(ctx, 'human_approval')?.stepId;
  }
  if (status === 'waiting_timer') {
    return firstCursorOfKind(ctx, 'timer')?.stepId;
  }
  const signal = firstCursorOfKind(ctx, 'signal');
  if (signal !== null) return signal.stepId;
  return firstCursorOfKind(ctx, 'join')?.stepId;
}

// ---------------------------------------------------------------------------
// Step timeout (race + discard; see module banner for the honest guarantee)
// ---------------------------------------------------------------------------

async function withStepTimeout<T>(
  promise: Promise<Result<T>>,
  timeoutMs: number | undefined,
): Promise<Result<T>> {
  if (timeoutMs === undefined || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return promise;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<Result<T>>((resolve) => {
    timer = setTimeout(() => {
      resolve(
        err(
          domainError('MODEL_TIMEOUT', `Step exceeded its ${timeoutMs}ms deadline.`, {
            details: { timeoutMs },
            retryable: true,
          }),
        ),
      );
    }, timeoutMs);
  });
  try {
    return await Promise.race([promise, deadline]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------
// Kind executors (attempt body)
// ---------------------------------------------------------------------------

async function runLlmStep(
  stepDef: WorkflowStepDef,
  params: Record<string, unknown>,
  timeoutMs: number | undefined,
): Promise<Result<Record<string, unknown>>> {
  const parsed = llmParamsSchema.safeParse(params);
  if (!parsed.success) return paramError(`llm_call step '${stepDef.id}' params`, parsed.error.issues);
  const p = parsed.data;
  const messages: ProviderMessage[] = [];
  if (p.system !== undefined) messages.push({ role: 'system', content: p.system });
  messages.push({ role: 'user', content: p.prompt });

  if (p.format === 'json') {
    // JSON mode: downstream jsonpath transforms need structured output, and a
    // null parse is a step failure (retry may produce valid JSON) rather than
    // a silent null propagating into every later placeholder.
    const res = await withStepTimeout(
      getWorkflowLlm().completeJson({
        messages,
        role: p.role ?? 'fast',
        maxTokens: p.maxTokens,
        temperature: p.temperature,
        schemaHint: p.schemaHint ?? DEFAULT_JSON_HINT,
      }),
      timeoutMs,
    );
    if (!res.ok) return err(res.error);
    if (!isRecord(res.value.parsed)) {
      return err(
        domainError(
          'INTERNAL',
          `llm_call step '${stepDef.id}' requested JSON but the model reply did not parse.`,
          { details: { stepId: stepDef.id }, retryable: true },
        ),
      );
    }
    return ok({
      content: res.value.content,
      parsed: res.value.parsed,
      model: res.value.usage.model,
      tokens: { in: res.value.usage.tokensIn, out: res.value.usage.tokensOut },
    });
  }

  const res = await withStepTimeout(
    getWorkflowLlm().complete({
      messages,
      role: p.role ?? 'fast',
      maxTokens: p.maxTokens,
      temperature: p.temperature,
    }),
    timeoutMs,
  );
  if (!res.ok) return err(res.error);
  return ok({
    content: res.value.content,
    model: res.value.model,
    tokens: { in: res.value.usage.tokensIn, out: res.value.usage.tokensOut },
  });
}

async function runToolStep(
  runId: string,
  stepDef: WorkflowStepDef,
  params: Record<string, unknown>,
  timeoutMs: number | undefined,
): Promise<Result<Record<string, unknown>>> {
  const parsed = toolParamsSchema.safeParse(params);
  if (!parsed.success) return paramError(`tool_call step '${stepDef.id}' params`, parsed.error.issues);
  const bridge = toolExecutorBridge();
  const res = await withStepTimeout(
    bridge(parsed.data.tool, parsed.data.args, runId),
    timeoutMs,
  );
  if (!res.ok) return err(res.error);
  return ok({ tool: parsed.data.tool, output: res.value.output });
}

function runTransformStep(
  stepDef: WorkflowStepDef,
  params: Record<string, unknown>,
  scope: ResolutionScope,
): Result<Record<string, unknown>> {
  const parsed = transformParamsSchema.safeParse(params);
  if (!parsed.success) {
    return paramError(`transform step '${stepDef.id}' params`, parsed.error.issues);
  }
  const p = parsed.data;
  switch (p.expression) {
    case 'template': {
      const value = resolvePlaceholders(p.template, scope);
      if (!value.ok) return value;
      // Whole-ref templates pass the typed value through ({result: ...} may
      // hold an object when the template is exactly one placeholder).
      return ok({ result: value.value });
    }
    case 'jsonpath': {
      // 'context' addresses the run input; anything else is a step id.
      const root = p.source === 'context' ? scope.input : scope.stepOutputs[p.source];
      if (root === undefined) {
        return err(
          domainError(
            'INVALID_INPUT',
            `transform step '${stepDef.id}': jsonpath source '${p.source}' is not 'context' and has no succeeded step output.`,
            { details: { stepId: stepDef.id, source: p.source } },
          ),
        );
      }
      const value = jsonpathQuery(root, p.path);
      if (!value.ok) return value;
      return ok({ result: value.value });
    }
    case 'concat': {
      const parts: string[] = [];
      for (const part of p.parts) {
        const value = resolvePlaceholders(part, scope);
        if (!value.ok) return value;
        parts.push(stringifyValue(value.value));
      }
      return ok({ result: parts.join(p.separator ?? '') });
    }
  }
}

// ---------------------------------------------------------------------------
// Run failure / completion
// ---------------------------------------------------------------------------

async function failRun(runId: string, message: string): Promise<void> {
  const store = getWorkflowStore();
  await store.updateRun(runId, { status: 'failed', errorText: message, finishedAt: new Date() });
  // Rows still 'running' (parked siblings, adopted attempts) are abandoned by
  // the failure — 'cancelled' states that plainly in the history.
  await store.settleRunningSteps(runId, { status: 'cancelled', finishedAt: new Date() });
  await noteEvent(runId, { type: 'run_failed', errorText: message });
}

async function completeRun(runId: string): Promise<void> {
  const outputs = await loadStepOutputs(runId);
  await getWorkflowStore().updateRun(runId, {
    status: 'succeeded',
    errorText: '',
    finishedAt: new Date(),
    outputJson: JSON.stringify({ steps: outputs }),
  });
  await noteEvent(runId, { type: 'run_succeeded', completedSteps: Object.keys(outputs).length });
}

// ---------------------------------------------------------------------------
// Park handlers (human / timer / signal)
// ---------------------------------------------------------------------------
// The idempotence token for a park is the step row (inputJson.parked === true)
// plus, for human/timer, the run status itself. Crash windows between the two
// writes at worst duplicate a card event on the next pass — the park itself
// can never be lost or double-resolved because resolution targets the row.

/** Result of the per-attempt loop of a payable step. */
type StepOutcome =
  | { readonly kind: 'advanced' }
  | { readonly kind: 'parked' }
  | { readonly kind: 'waiting' }
  | { readonly kind: 'failed' };

/**
 * Ensure a step row exists in the parked state. Adopts a 'running' row (crash
 * recovery), re-marks one whose park token was lost, or creates a fresh
 * attempt after a failure/revisit. Returns alreadyParked=true when both the
 * row token and (for human/timer) the run status confirm the park — the
 * caller then skips event emission to stay idempotent.
 */
async function ensureParkedRow(
  runId: string,
  stepId: string,
  parkedPayload: Record<string, unknown>,
  statusConfirmsPark: boolean,
): Promise<{ readonly row: WorkflowStepRun; readonly alreadyParked: boolean }> {
  const latest = await latestStepRow(runId, stepId);
  if (latest !== null && latest.status === 'running') {
    const stored = parseRecord(latest.inputJson);
    if (stored.parked === true && statusConfirmsPark) {
      return { row: latest, alreadyParked: true };
    }
    const row = await getWorkflowStore().updateStep(latest.id, {
      inputJson: JSON.stringify({ ...stored, ...parkedPayload, parked: true }),
    });
    return { row, alreadyParked: false };
  }
  const attempt = latest === null ? 1 : latest.attempt + 1;
  const row = await getWorkflowStore().insertStep({
    runId,
    stepId,
    attempt,
    status: 'running',
    inputJson: JSON.stringify({ ...parkedPayload, parked: true }),
    outputJson: '{}',
    errorText: '',
  });
  await noteEvent(runId, { type: 'step_started', stepId, attempt, input: parkedPayload });
  return { row, alreadyParked: false };
}

async function resolveStepParams(
  ctx: RunContext,
  stepDef: WorkflowStepDef,
): Promise<Result<Record<string, unknown>>> {
  const scope: ResolutionScope = {
    input: ctx.input,
    stepOutputs: await loadStepOutputs(ctx.runId),
  };
  const resolved = deepResolveParams(stepDef.params, scope);
  if (!resolved.ok) {
    return err(
      domainError(
        resolved.error.code,
        `step '${stepDef.id}': ${resolved.error.message}`,
        { details: resolved.error.details },
      ),
    );
  }
  if (!isRecord(resolved.value)) {
    return err(
      domainError('INVALID_INPUT', `step '${stepDef.id}' params must resolve to an object.`, {
        details: { stepId: stepDef.id },
      }),
    );
  }
  return ok(resolved.value);
}

async function runHumanPark(ctx: RunContext, cursor: CursorRef, stepDef: WorkflowStepDef): Promise<StepOutcome> {
  const resolved = await resolveStepParams(ctx, stepDef);
  if (!resolved.ok) {
    await failRun(ctx.runId, `human_approval step '${stepDef.id}' cannot resolve params: ${resolved.error.message}`);
    return { kind: 'failed' };
  }
  const parsed = humanParamsSchema.safeParse(resolved.value);
  if (!parsed.success) {
    await failRun(ctx.runId, `human_approval step '${stepDef.id}' has invalid params: ${parsed.error.issues[0]?.message ?? 'unknown'}`);
    return { kind: 'failed' };
  }
  const options = parsed.data.options ?? DEFAULT_APPROVAL_OPTIONS;
  const card = {
    question: parsed.data.question,
    options: [...options],
    context: parsed.data.context ?? '',
  };
  const parked = await ensureParkedRow(
    ctx.runId,
    stepDef.id,
    { ...card },
    asRunStatus(ctx.run.status) === 'waiting_human',
  );
  if (!parked.alreadyParked) {
    // The approval card IS the event: UIs render the newest 'note' of this
    // shape for the waiting run and route the answer to humanResolution().
    await recordEvent(ctx.runId, 'note', { type: 'human_approval_card', stepId: stepDef.id, ...card });
    await getWorkflowStore().updateRun(ctx.runId, { status: 'waiting_human' });
  }
  void cursor;
  return { kind: 'waiting' };
}

async function runTimerPark(ctx: RunContext, cursor: CursorRef, stepDef: WorkflowStepDef): Promise<StepOutcome> {
  const resolved = await resolveStepParams(ctx, stepDef);
  if (!resolved.ok) {
    await failRun(ctx.runId, `timer step '${stepDef.id}' cannot resolve params: ${resolved.error.message}`);
    return { kind: 'failed' };
  }
  const parsed = timerParamsSchema.safeParse(resolved.value);
  if (!parsed.success) {
    await failRun(ctx.runId, `timer step '${stepDef.id}' has invalid params: ${parsed.error.issues[0]?.message ?? 'unknown'}`);
    return { kind: 'failed' };
  }
  // The fire time is computed ONCE and persisted on the row — the tick never
  // re-derives it, so irregular scheduling can only fire late, never drift
  // the deadline (a durationMs recomputed per tick would slide forever).
  let fireAt: number;
  if (parsed.data.durationMs !== undefined) {
    fireAt = Date.now() + parsed.data.durationMs;
  } else if (typeof parsed.data.until === 'number') {
    fireAt = parsed.data.until;
  } else {
    const parsedDate = Date.parse(parsed.data.until ?? '');
    if (Number.isNaN(parsedDate)) {
      await failRun(ctx.runId, `timer step '${stepDef.id}' has an unparseable until value '${String(parsed.data.until)}'`);
      return { kind: 'failed' };
    }
    fireAt = parsedDate;
  }
  const parked = await ensureParkedRow(
    ctx.runId,
    stepDef.id,
    { fireAt, durationMs: parsed.data.durationMs, until: parsed.data.until },
    asRunStatus(ctx.run.status) === 'waiting_timer',
  );
  if (!parked.alreadyParked) {
    await noteEvent(ctx.runId, {
      type: 'timer_parked',
      stepId: stepDef.id,
      fireAt,
      durationMs: parsed.data.durationMs,
      until: parsed.data.until,
    });
    await getWorkflowStore().updateRun(ctx.runId, { status: 'waiting_timer' });
  }
  void cursor;
  return { kind: 'waiting' };
}

async function runSignalPark(ctx: RunContext, cursor: CursorRef, stepDef: WorkflowStepDef): Promise<StepOutcome> {
  const resolved = await resolveStepParams(ctx, stepDef);
  if (!resolved.ok) {
    await failRun(ctx.runId, `signal step '${stepDef.id}' cannot resolve params: ${resolved.error.message}`);
    return { kind: 'failed' };
  }
  const parsed = signalParamsSchema.safeParse(resolved.value);
  if (!parsed.success) {
    await failRun(ctx.runId, `signal step '${stepDef.id}' has invalid params: ${parsed.error.issues[0]?.message ?? 'unknown'}`);
    return { kind: 'failed' };
  }
  // A signal park does NOT change the run status: the run stays 'running' and
  // is simply parked on this step until fireSignal() matches the name. The
  // row token alone provides idempotence (no status to confirm it).
  const parked = await ensureParkedRow(ctx.runId, stepDef.id, { signal: parsed.data.signal }, false);
  if (!parked.alreadyParked) {
    await noteEvent(ctx.runId, { type: 'signal_parked', stepId: stepDef.id, signal: parsed.data.signal });
  }
  void cursor;
  return { kind: 'parked' };
}

// ---------------------------------------------------------------------------
// Fork & join
// ---------------------------------------------------------------------------

async function runFork(ctx: RunContext, cursor: CursorRef, stepDef: WorkflowStepDef): Promise<StepOutcome> {
  const branches = stepDef.next ?? [];
  if (branches.length < 2) {
    await failRun(ctx.runId, `parallel_fork step '${stepDef.id}' must list at least 2 branches`);
    return { kind: 'failed' };
  }
  // The fork itself is structural: it succeeds the moment the cursors are
  // spawned. The per-branch spawned_child events are written by
  // advanceCursors() so nested forks get the same history treatment.
  const row = await createStepRow(ctx.runId, stepDef.id, 1, { branches: [...branches] });
  await finishStepRow(row.id, 'succeeded', { branches: [...branches] }, '');
  await noteEvent(ctx.runId, { type: 'step_succeeded', stepId: stepDef.id, attempt: 1, output: { branches } });
  await advanceCursors(ctx.runId, cursor.branch, branches);
  return { kind: 'advanced' };
}

async function runJoin(ctx: RunContext, cursor: CursorRef, stepDef: WorkflowStepDef): Promise<StepOutcome> {
  const predecessors = stepsFlowingInto(ctx.graph, stepDef.id);
  if (predecessors.length === 0) {
    await failRun(ctx.runId, `join step '${stepDef.id}' has no incoming branches`);
    return { kind: 'failed' };
  }
  // Self-heal legacy defs that predate joinCount validation.
  const required = stepDef.joinCount ?? predecessors.length;
  // Count DISTINCT predecessor step ids: a predecessor may have several rows
  // (retries, loop iterations) but it only "arrived" once per iteration set.
  const arrived = await getWorkflowStore().findSucceededStepIds(ctx.runId, predecessors);
  if (arrived.length < required) {
    // Not all branches are in yet: park on the join. The run stays 'running'
    // and the tick (or the sibling branch's own processRun pass) re-checks.
    return { kind: 'parked' };
  }
  const row = await createStepRow(ctx.runId, stepDef.id, 1, { required, arrived });
  await finishStepRow(row.id, 'succeeded', { required, arrived: [...arrived] }, '');
  await noteEvent(ctx.runId, { type: 'step_succeeded', stepId: stepDef.id, attempt: 1, output: { required, arrived } });
  // Fold every cursor parked on this join into the join's continuation.
  await advanceCursors(ctx.runId, cursor.branch, stepDef.next ?? [], stepDef.id);
  return { kind: 'advanced' };
}

// ---------------------------------------------------------------------------
// Payable step attempt loop (llm_call / tool_call / transform)
// ---------------------------------------------------------------------------

/** Retry budget: explicit step override, else per-kind default. */
function retryBudgetFor(stepDef: WorkflowStepDef): number {
  if (stepDef.retryMax !== undefined) return stepDef.retryMax;
  if (stepDef.kind === 'transform') return TRANSFORM_RETRY_MAX;
  return DEFAULT_RETRY_MAX;
}

async function executePayableStep(
  ctx: RunContext,
  stepDef: WorkflowStepDef,
  params: Record<string, unknown>,
  scope: ResolutionScope,
): Promise<Result<Record<string, unknown>>> {
  switch (stepDef.kind) {
    case 'llm_call':
      return runLlmStep(stepDef, params, stepDef.timeoutMs);
    case 'tool_call':
      return runToolStep(ctx.runId, stepDef, params, stepDef.timeoutMs);
    case 'transform':
      return runTransformStep(stepDef, params, scope);
    default:
      return err(
        domainError('INTERNAL', `Step '${stepDef.id}' of kind '${stepDef.kind}' is not payable.`, {
          retryable: false,
        }),
      );
  }
}

async function runPayableStep(ctx: RunContext, cursor: CursorRef, stepDef: WorkflowStepDef): Promise<StepOutcome> {
  const maxAttempts = 1 + retryBudgetFor(stepDef);
  let latest = await latestStepRow(ctx.runId, stepDef.id);

  // Crash recovery: a previous pass exhausted the budget but died before
  // failing the run — settle it now instead of re-running forever.
  if (latest !== null && latest.status === 'failed' && latest.attempt >= maxAttempts) {
    await failRun(
      ctx.runId,
      `step '${stepDef.id}' exhausted ${maxAttempts} attempt(s): ${latest.errorText}`,
    );
    return { kind: 'failed' };
  }

  for (;;) {
    const resolved = await resolveStepParams(ctx, stepDef);
    let row: WorkflowStepRun;
    if (latest !== null && latest.status === 'running') {
      // Adopt the in-flight attempt (crash mid-execution). At-least-once: the
      // effect may already have committed; the tool bridge owns idempotency.
      row = latest;
      if (resolved.ok) {
        await getWorkflowStore().updateStep(row.id, {
          inputJson: JSON.stringify(resolved.value),
        });
      }
    } else {
      const attempt = latest === null ? 1 : latest.attempt + 1;
      if (!resolved.ok) {
        // A resolution failure burns an attempt (the referenced step output
        // may appear on a later pass when a sibling branch succeeds).
        const failedRow = await createStepRow(ctx.runId, stepDef.id, attempt, {
          resolutionError: resolved.error.message,
        });
        await finishStepRow(failedRow.id, 'failed', null, resolved.error.message);
        await noteEvent(ctx.runId, {
          type: 'step_failed',
          stepId: stepDef.id,
          attempt,
          code: resolved.error.code,
          error: resolved.error.message,
        });
        if (attempt >= maxAttempts) {
          await failRun(ctx.runId, `step '${stepDef.id}' failed after ${attempt} attempt(s): ${resolved.error.message}`);
          return { kind: 'failed' };
        }
        latest = failedRow;
        await sleep(backoffDelayMs(attempt, RETRY_BASE_DELAY_MS, RETRY_MAX_DELAY_MS));
        continue;
      }
      row = await createStepRow(ctx.runId, stepDef.id, attempt, resolved.value);
    }
    if (!resolved.ok) {
      // Adopted row + failed resolution: record the failure on the adopted
      // attempt and let the budget decide (identical to the fresh-row path).
      await finishStepRow(row.id, 'failed', null, resolved.error.message);
      await noteEvent(ctx.runId, {
        type: 'step_failed',
        stepId: stepDef.id,
        attempt: row.attempt,
        code: resolved.error.code,
        error: resolved.error.message,
      });
      if (row.attempt >= maxAttempts) {
        await failRun(ctx.runId, `step '${stepDef.id}' failed after ${row.attempt} attempt(s): ${resolved.error.message}`);
        return { kind: 'failed' };
      }
      latest = row;
      await sleep(backoffDelayMs(row.attempt, RETRY_BASE_DELAY_MS, RETRY_MAX_DELAY_MS));
      continue;
    }

    const scope: ResolutionScope = {
      input: ctx.input,
      stepOutputs: await loadStepOutputs(ctx.runId),
    };
    const executed = await executePayableStep(ctx, stepDef, resolved.value, scope);
    if (executed.ok) {
      await finishStepRow(row.id, 'succeeded', executed.value, '');
      await noteEvent(ctx.runId, {
        type: 'step_succeeded',
        stepId: stepDef.id,
        attempt: row.attempt,
        output: executed.value,
      });
      await advanceCursors(ctx.runId, cursor.branch, stepDef.next ?? []);
      return { kind: 'advanced' };
    }
    await finishStepRow(row.id, 'failed', null, executed.error.message);
    await noteEvent(ctx.runId, {
      type: 'step_failed',
      stepId: stepDef.id,
      attempt: row.attempt,
      code: executed.error.code,
      error: executed.error.message,
    });
    if (row.attempt >= maxAttempts) {
      await failRun(
        ctx.runId,
        `step '${stepDef.id}' failed after ${row.attempt} attempt(s): ${executed.error.message}`,
      );
      return { kind: 'failed' };
    }
    latest = row;
    await sleep(backoffDelayMs(row.attempt, RETRY_BASE_DELAY_MS, RETRY_MAX_DELAY_MS));
  }
}

// ---------------------------------------------------------------------------
// runOneStep — dispatch one cursor
// ---------------------------------------------------------------------------

async function runOneStep(ctx: RunContext, cursor: CursorRef): Promise<StepOutcome> {
  const stepDef = ctx.graph.steps[cursor.stepId];
  if (stepDef === undefined) {
    // Definition drift between def versions is impossible for a running def
    // (defs are immutable rows), so this is a corrupt graph, not a race.
    await failRun(ctx.runId, `run cursor points at unknown step '${cursor.stepId}'`);
    return { kind: 'failed' };
  }

  // Skip-replay: a NON-REVISITABLE step with a succeeded row already paid —
  // the process crashed between the row write and the cursor write. Revisit-
  // able steps (parking loops) deliberately fall through: their succeeded row
  // may belong to a previous loop iteration.
  const latest = await latestStepRow(ctx.runId, stepDef.id);
  if (latest !== null && latest.status === 'succeeded' && !ctx.revisitable.has(stepDef.id)) {
    await advanceCursors(ctx.runId, cursor.branch, stepDef.next ?? []);
    return { kind: 'advanced' };
  }

  switch (stepDef.kind) {
    case 'parallel_fork':
      return runFork(ctx, cursor, stepDef);
    case 'join':
      return runJoin(ctx, cursor, stepDef);
    case 'human_approval':
      return runHumanPark(ctx, cursor, stepDef);
    case 'timer':
      return runTimerPark(ctx, cursor, stepDef);
    case 'signal':
      return runSignalPark(ctx, cursor, stepDef);
    case 'llm_call':
    case 'tool_call':
    case 'transform':
      return runPayableStep(ctx, cursor, stepDef);
  }
}

// ---------------------------------------------------------------------------
// processRun — the main loop
// ---------------------------------------------------------------------------

/**
 * Drive the run forward while any cursor can progress. One "round" gives
 * every active cursor one step; rounds repeat until nothing moved. Human and
 * timer parks persist a waiting status but do NOT stop sibling branches from
 * advancing in the same pass — a human gate on branch A must never stall
 * branch B's independent work.
 */
async function processRunLocked(runId: string): Promise<Result<ProcessRunOutcome>> {
  try {
    let advancedAny = false;

    for (let round = 0; round < MAX_LOOP_ROUNDS; round += 1) {
      const loaded = await loadRunContext(runId);
      if (!loaded.ok) return err(loaded.error);
      const ctx = loaded.value;
      const status = asRunStatus(ctx.run.status);
      if (isTerminalRunStatus(status)) {
        return ok({ advanced: advancedAny, status });
      }

      const active = activeCursors(ctx.run);
      if (active.length === 0) {
        // No cursor left: every branch reached a terminal step.
        await completeRun(runId);
        return ok({ advanced: advancedAny, status: 'succeeded' });
      }

      const executedRows = await getWorkflowStore().countSteps(runId);
      if (executedRows >= MAX_STEP_EXECUTIONS_PER_RUN) {
        await failRun(
          runId,
          `run exceeded the ${MAX_STEP_EXECUTIONS_PER_RUN}-execution loop guard`,
        );
        return ok({ advanced: advancedAny, status: 'failed' });
      }

      let progressedThisRound = false;
      let waitingAt: string | undefined;
      for (const cursor of active) {
        const outcome = await runOneStep(ctx, cursor);
        if (outcome.kind === 'advanced') {
          progressedThisRound = true;
          advancedAny = true;
        } else if (outcome.kind === 'waiting') {
          waitingAt = cursor.stepId;
        } else if (outcome.kind === 'parked') {
          if (waitingAt === undefined) waitingAt = cursor.stepId;
        } else {
          return ok({ advanced: advancedAny, status: 'failed', waitingAt: cursor.stepId });
        }
      }

      if (!progressedThisRound) {
        // Parked (human/timer/signal/join): report the persisted status.
        const parked = await getWorkflowStore().findRun(runId);
        const parkedStatus = asRunStatus(parked?.status ?? 'running');
        return ok({ advanced: advancedAny, status: parkedStatus, waitingAt });
      }
    }

    // Round guard tripped (should be unreachable with the row budget above):
    // report the persisted truth rather than inventing a status.
    const final = await getWorkflowStore().findRun(runId);
    return ok({ advanced: advancedAny, status: asRunStatus(final?.status ?? 'running') });
  } catch (thrown) {
    return err(Errors.internal(thrown instanceof Error ? thrown.message : String(thrown)));
  }
}

// ---------------------------------------------------------------------------
// Park resolution (called by the lifecycle API in engine.ts)
// ---------------------------------------------------------------------------

/**
 * Resolve a parked human approval. approved=false fails the run with the
 * mandated errorText; approved=true completes the step and continues.
 */
async function resolveHumanLocked(
  runId: string,
  approved: boolean,
  note?: string,
): Promise<Result<ProcessRunOutcome>> {
  try {
    const run = await getWorkflowStore().findRunWithDef(runId);
    if (run === null) {
      return err(
        domainError('WORKFLOW_RUN_NOT_FOUND', `Workflow run '${runId}' was not found.`, {
          details: { runId },
        }),
      );
    }
    if (run.status !== 'waiting_human') {
      return err(
        domainError(
          'WORKFLOW_INVALID_TRANSITION',
          `Run '${runId}' is '${run.status}', not 'waiting_human' — there is no approval to resolve.`,
          { details: { runId, status: run.status } },
        ),
      );
    }
    const ctxResult = contextFromRun(run);
    if (!ctxResult.ok) return err(ctxResult.error);
    const ctx = ctxResult.value;
    const target = firstCursorOfKind(ctx, 'human_approval');
    if (target === null) {
      return err(
        domainError(
          'WORKFLOW_INVALID_TRANSITION',
          `Run '${runId}' is waiting_human but no human_approval step is active (inconsistent state).`,
          { details: { runId } },
        ),
      );
    }
    const row = await latestStepRow(runId, target.stepId);
    if (row === null || row.status !== 'running') {
      return err(
        domainError(
          'INTERNAL',
          `The approval step row for '${target.stepId}' is not in a parked state.`,
          { details: { runId, stepId: target.stepId }, retryable: false },
        ),
      );
    }
    await recordEvent(runId, 'human_resolved', {
      stepId: target.stepId,
      approved,
      note: note ?? '',
    });
    await finishStepRow(row.id, 'succeeded', { approved, note: note ?? '' }, '');
    if (!approved) {
      await failRun(runId, `human rejected: ${note ?? ''}`);
      return ok({ advanced: true, status: 'failed', waitingAt: target.stepId });
    }
    await getWorkflowStore().updateRun(runId, { status: 'running' });
    await advanceCursors(
      runId,
      target.branch,
      ctx.graph.steps[target.stepId]?.next ?? [],
    );
    return await processRunLocked(runId);
  } catch (thrown) {
    return err(Errors.internal(thrown instanceof Error ? thrown.message : String(thrown)));
  }
}

/**
 * Fire a named signal at a run parked on a matching signal step. Signals that
 * miss their wait window (run finished, or parked elsewhere) are
 * WORKFLOW_SIGNAL_TIMEOUT — external emitters treat that as a stale event.
 */
async function fireSignalLocked(
  runId: string,
  signal: string,
): Promise<Result<ProcessRunOutcome>> {
  try {
    const run = await getWorkflowStore().findRunWithDef(runId);
    if (run === null) {
      return err(
        domainError('WORKFLOW_RUN_NOT_FOUND', `Workflow run '${runId}' was not found.`, {
          details: { runId },
        }),
      );
    }
    const status = asRunStatus(run.status);
    if (isTerminalRunStatus(status)) {
      return err(
        domainError(
          'WORKFLOW_SIGNAL_TIMEOUT',
          `Signal '${signal}' arrived after run '${runId}' finished (${status}).`,
          { details: { runId, signal, status } },
        ),
      );
    }
    const ctxResult = contextFromRun(run);
    if (!ctxResult.ok) return err(ctxResult.error);
    const ctx = ctxResult.value;
    const target = firstCursorOfKind(ctx, 'signal');
    if (target === null) {
      return err(
        domainError(
          'WORKFLOW_SIGNAL_TIMEOUT',
          `Run '${runId}' is not currently waiting for a signal.`,
          { details: { runId, signal, status } },
        ),
      );
    }
    const stepDef = ctx.graph.steps[target.stepId];
    const parsed = signalParamsSchema.safeParse(stepDef?.params ?? {});
    const expected = parsed.success ? parsed.data.signal : '';
    if (expected !== signal) {
      return err(
        domainError(
          'INVALID_INPUT',
          `Run '${runId}' is parked on signal '${expected}' — '${signal}' does not match.`,
          { details: { runId, expected, received: signal } },
        ),
      );
    }
    const row = await latestStepRow(runId, target.stepId);
    if (row === null || row.status !== 'running') {
      return err(
        domainError(
          'INTERNAL',
          `The signal step row for '${target.stepId}' is not in a parked state.`,
          { details: { runId, stepId: target.stepId }, retryable: false },
        ),
      );
    }
    await recordEvent(runId, 'signal', { stepId: target.stepId, signal });
    await finishStepRow(row.id, 'succeeded', { signal, receivedAt: new Date().toISOString() }, '');
    await advanceCursors(runId, target.branch, stepDef?.next ?? []);
    return await processRunLocked(runId);
  } catch (thrown) {
    return err(Errors.internal(thrown instanceof Error ? thrown.message : String(thrown)));
  }
}

/**
 * Wake a waiting_timer run whose persisted fireAt is due. Drift-safe by
 * construction: the deadline was persisted once at park time and is only ever
 * COMPARED here, never recomputed. An inconsistent waiting_timer state (no
 * parked timer row) self-heals back to 'running' so the tick cannot spin on
 * it forever.
 */
async function fireDueTimerLocked(runId: string): Promise<Result<TimerFireOutcome>> {
  try {
    const run = await getWorkflowStore().findRunWithDef(runId);
    if (run === null) {
      return err(
        domainError('WORKFLOW_RUN_NOT_FOUND', `Workflow run '${runId}' was not found.`, {
          details: { runId },
        }),
      );
    }
    if (run.status !== 'waiting_timer') {
      return ok({ fired: false, outcome: null });
    }
    const ctxResult = contextFromRun(run);
    if (!ctxResult.ok) return err(ctxResult.error);
    const ctx = ctxResult.value;
    const target = firstCursorOfKind(ctx, 'timer');

    if (target === null) {
      await getWorkflowStore().updateRun(runId, { status: 'running' });
      await noteEvent(runId, { type: 'timer_inconsistent', note: 'waiting_timer without a parked timer step; reset to running' });
      return ok({ fired: false, outcome: null });
    }
    const row = await latestStepRow(runId, target.stepId);
    const stored = row === null ? null : parseRecord(row.inputJson);
    const fireAt =
      stored !== null && typeof stored.fireAt === 'number' && Number.isFinite(stored.fireAt)
        ? stored.fireAt
        : null;
    if (row === null || row.status !== 'running' || fireAt === null) {
      await getWorkflowStore().updateRun(runId, { status: 'running' });
      await noteEvent(runId, { type: 'timer_inconsistent', stepId: target.stepId, note: 'timer row missing or unparseable; reset to running' });
      return ok({ fired: false, outcome: null });
    }

    const now = Date.now();
    if (now < fireAt) {
      return ok({ fired: false, outcome: null });
    }
    const driftMs = now - fireAt;
    await recordEvent(runId, 'timer_fired', {
      stepId: target.stepId,
      fireAt,
      firedAt: now,
      driftMs,
    });
    await finishStepRow(row.id, 'succeeded', { fireAt, firedAt: now, driftMs }, '');
    await getWorkflowStore().updateRun(runId, { status: 'running' });
    await advanceCursors(runId, target.branch, ctx.graph.steps[target.stepId]?.next ?? []);
    const outcome = await processRunLocked(runId);
    if (!outcome.ok) return err(outcome.error);
    return ok({ fired: true, outcome: outcome.value });
  } catch (thrown) {
    return err(Errors.internal(thrown instanceof Error ? thrown.message : String(thrown)));
  }
}

// ---------------------------------------------------------------------------
// Public surface
// ---------------------------------------------------------------------------

export const executor = {
  /** Drive a run forward while progress is possible (locks per run). */
  async processRun(runId: string): Promise<Result<ProcessRunOutcome>> {
    return withRunLock(runId, () => processRunLocked(runId));
  },

  /** Resolve a parked human approval (approve or reject). */
  async resolveHuman(
    runId: string,
    approved: boolean,
    note?: string,
  ): Promise<Result<ProcessRunOutcome>> {
    return withRunLock(runId, () => resolveHumanLocked(runId, approved, note));
  },

  /** Deliver a named signal to a run parked on a signal step. */
  async fireSignal(runId: string, signal: string): Promise<Result<ProcessRunOutcome>> {
    return withRunLock(runId, () => fireSignalLocked(runId, signal));
  },

  /** Wake a due timer (used by the tick loop in engine.ts). */
  async fireDueTimer(runId: string): Promise<Result<TimerFireOutcome>> {
    return withRunLock(runId, () => fireDueTimerLocked(runId));
  },
} as const;
