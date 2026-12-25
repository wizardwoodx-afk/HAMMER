// ============================================================================
// Workflow graph schema: the step-graph vocabulary and its validator.
// ----------------------------------------------------------------------------
// A durable workflow is a JSON graph of typed steps. This module is the single
// source of truth for what a graph MAY contain and every structural rule a
// graph MUST satisfy before a WorkflowDef row is ever written:
//
//   * zod deep-validates the wire shape (ids, kinds, params, budgets);
//   * graph checks then prove the STRUCTURE is executable:
//       - the entry step exists;
//       - every `next` target exists (dangling edges would strand a run);
//       - record keys equal the embedded step id (a JSON object with duplicate
//         keys collapses silently at parse time — the inner `id` is the
//         author's intent, so a mismatch is always a copy/paste bug);
//       - parallel_fork steps fan out to >= 2 branches;
//       - join steps declare joinCount == the number of steps flowing into
//         them (otherwise fan-in either deadlocks or fires early);
//       - cycles are rejected UNLESS the cycle passes through a parking step
//         (human_approval / timer / signal). WHY: a loop made only of
//         llm_call / tool_call / transform steps can never pause, so the
//         executor would spin it forever inside a single processRun() pass —
//         an infinite-loop risk. Parking loops are the point of a durable
//         engine: each iteration halts at the park until the world moves.
//   * unreachable steps are a WARNING (returned, not an error): a draft step
//     the author disconnected is annoying but cannot corrupt a run.
//
// Pure analytics (reachableSteps / graphDepth / stepsFlowingInto /
// revisitableSteps) are exported for the executor and for tooling surfaces.
//
// This module is SERVER-ONLY — it must never be imported from client code.
// ============================================================================

import { z } from 'zod';
import { domainError, err, ok, type Result } from './types';
import {
  WORKFLOW_STEP_KINDS,
  type WorkflowStepKind,
} from '../shared/domainConstants';

// ---------------------------------------------------------------------------
// Vocabulary
// ---------------------------------------------------------------------------

/**
 * One node of the workflow graph. `params` is kind-specific and validated
 * again by the executor at execution time (see executor.ts) — the graph-level
 * validation only proves it is a JSON object, because placeholders such as
 * `{{context.owner}}` must survive storage untouched.
 */
export interface WorkflowStepDef {
  readonly id: string;
  readonly kind: WorkflowStepKind;
  readonly name: string;
  /** Successors. 0 = terminal, 1 = sequential, >= 2 = fan-out. */
  readonly next?: ReadonlyArray<string>;
  /** Kind-specific parameters; may embed {{context.*}} / {{steps.*}} refs. */
  readonly params: Record<string, unknown>;
  /** For join steps: number of incoming branches that must arrive. */
  readonly joinCount?: number;
  /** Wall-clock budget for a single attempt (llm_call / tool_call). */
  readonly timeoutMs?: number;
  /** Retries after the first failed attempt (executor default: 2). */
  readonly retryMax?: number;
}

/** The whole graph: entry point + steps keyed by id. */
export interface WorkflowGraph {
  readonly entry: string;
  readonly steps: Readonly<Record<string, WorkflowStepDef>>;
}

/**
 * Step kinds that PARK a run until an external event resumes it. Loops are
 * legal exactly when they pass through one of these — the park is what makes
 * the loop finite per processRun() pass.
 */
export const PARKING_STEP_KINDS: ReadonlyArray<WorkflowStepKind> = [
  'human_approval',
  'timer',
  'signal',
];

export function isParkingKind(kind: WorkflowStepKind): boolean {
  return (PARKING_STEP_KINDS as readonly string[]).includes(kind);
}

// ---------------------------------------------------------------------------
// zod wire schemas (external input boundary)
// ---------------------------------------------------------------------------

/**
 * Step ids are kebab/snake-safe tokens. They appear inside placeholder paths
 * ({{steps.gather-context.content}}) and as SQLite index values, so a tight
 * charset keeps both parseable.
 */
const stepIdSchema = z.string().min(1).max(64).regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/);

const stepDefSchema = z.object({
  id: stepIdSchema,
  kind: z.enum(WORKFLOW_STEP_KINDS),
  name: z.string().min(1).max(120),
  next: z.array(stepIdSchema).min(0).max(16).optional(),
  params: z.record(z.string(), z.unknown()).default({}),
  joinCount: z.number().int().min(1).max(64).optional(),
  // One day cap: timers and step deadlines far beyond that are configuration
  // mistakes (epoch confusion), not workflow intent.
  timeoutMs: z.number().int().min(1).max(86_400_000).optional(),
  retryMax: z.number().int().min(0).max(10).optional(),
});

/** The full graph schema — exported for reuse by executor.ts (stored graphs). */
export const workflowGraphSchema = z.object({
  entry: stepIdSchema,
  steps: z.record(stepIdSchema, stepDefSchema),
});

/** Folds a zod failure into the house INVALID_INPUT error with a path. */
function zodError(scope: string, issues: readonly z.ZodIssue[]): Result<never> {
  const first = issues[0];
  const path = first === undefined ? '' : first.path.join('.');
  const message = first === undefined ? 'unknown shape' : first.message;
  return err(
    domainError('INVALID_INPUT', `${scope}${path.length > 0 ? ` at '${path}'` : ''}: ${message}`, {
      details: { scope, path, issueCount: issues.length },
    }),
  );
}

// ---------------------------------------------------------------------------
// Cycle detection (DFS three-color marking with the parking exemption)
// ---------------------------------------------------------------------------

/**
 * Find every cycle in the graph that is NOT exempted by a parking step.
 *
 * Classic white/gray/black DFS: hitting a GRAY node mid-recursion is a back
 * edge, so the cycle is the path slice from that ancestor to the current node
 * plus the ancestor again. Each discovered cycle is checked against
 * PARKING_STEP_KINDS; a parking cycle is recorded as a warning (the loop is
 * the feature) and a pure compute cycle is returned as the error.
 */
function findIllegalCycles(graph: WorkflowGraph, warnings: string[]): string[] | null {
  const WHITE = 0;
  const GRAY = 1;
  const BLACK = 2;
  const color: Record<string, number> = {};
  const path: string[] = [];

  const visit = (stepId: string): string[] | null => {
    color[stepId] = GRAY;
    path.push(stepId);
    const step = graph.steps[stepId];
    for (const target of step?.next ?? []) {
      if (graph.steps[target] === undefined) continue; // dangling edge: reported separately
      const state = color[target] ?? WHITE;
      if (state === GRAY) {
        // Back edge: the cycle is path[targetIndex .. end] + target.
        const start = path.indexOf(target);
        const cycle = [...path.slice(start), target];
        const parksAt = cycle.find((id) => {
          const kind = graph.steps[id]?.kind;
          return kind !== undefined && isParkingKind(kind);
        });
        if (parksAt === undefined) return cycle;
        warnings.push(
          `cycle ${cycle.join(' -> ')} parks at '${parksAt}' (${graph.steps[parksAt]?.kind ?? '?'}); ` +
            'the run will wait there between iterations',
        );
        continue;
      }
      if (state === WHITE) {
        const found = visit(target);
        if (found !== null) return found;
      }
    }
    path.pop();
    color[stepId] = BLACK;
    return null;
  };

  for (const stepId of Object.keys(graph.steps)) {
    if ((color[stepId] ?? WHITE) === WHITE) {
      const found = visit(stepId);
      if (found !== null) return found;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// validateGraph / validateGraphDetailed
// ---------------------------------------------------------------------------

/** Validation output: the parsed graph plus non-fatal authoring warnings. */
export interface GraphValidation {
  readonly graph: WorkflowGraph;
  readonly warnings: ReadonlyArray<string>;
}

/**
 * Deep-validate a caller-supplied graph. zod proves the shape; the structural
 * pass proves executability (see the module banner for the WHY of each rule).
 * Warnings (unreachable steps, parking cycles, implicit fan-outs) travel in
 * the value — they never block a definition.
 */
export function validateGraphDetailed(graph: unknown): Result<GraphValidation> {
  const warnings: string[] = [];

  // --- shape -----------------------------------------------------------------
  const parsed = workflowGraphSchema.safeParse(graph);
  if (!parsed.success) {
    return zodError('workflow graph', parsed.error.issues);
  }
  const typed: WorkflowGraph = {
    entry: parsed.data.entry,
    steps: parsed.data.steps,
  };

  const stepIds = Object.keys(typed.steps);
  if (stepIds.length === 0) {
    return err(
      domainError('INVALID_INPUT', 'A workflow graph needs at least one step.', {
        details: { scope: 'workflow graph' },
      }),
    );
  }

  // --- entry -----------------------------------------------------------------
  if (typed.steps[typed.entry] === undefined) {
    return err(
      domainError('INVALID_INPUT', `Entry step '${typed.entry}' is not defined in steps.`, {
        details: { scope: 'entry', entry: typed.entry },
      }),
    );
  }

  // --- record key vs embedded id (duplicate-JSON-key mitigation) -------------
  for (const [key, step] of Object.entries(typed.steps)) {
    if (key !== step.id) {
      return err(
        domainError(
          'INVALID_INPUT',
          `Step key '${key}' must equal the step's own id '${step.id}'.`,
          { details: { scope: 'steps', key, id: step.id } },
        ),
      );
    }
  }

  // --- edges -----------------------------------------------------------------
  for (const step of Object.values(typed.steps)) {
    const seen = new Set<string>();
    for (const target of step.next ?? []) {
      if (typed.steps[target] === undefined) {
        return err(
          domainError(
            'INVALID_INPUT',
            `Step '${step.id}' points at unknown step '${target}'.`,
            { details: { scope: 'next', stepId: step.id, target } },
          ),
        );
      }
      if (seen.has(target)) {
        return err(
          domainError(
            'INVALID_INPUT',
            `Step '${step.id}' lists '${target}' more than once in next.`,
            { details: { scope: 'next', stepId: step.id, target } },
          ),
        );
      }
      seen.add(target);
    }
    if (step.kind === 'parallel_fork' && (step.next?.length ?? 0) < 2) {
      return err(
        domainError(
          'INVALID_INPUT',
          `parallel_fork step '${step.id}' must fan out to at least 2 branches.`,
          { details: { scope: 'parallel_fork', stepId: step.id, branches: step.next?.length ?? 0 } },
        ),
      );
    }
    if (step.kind !== 'parallel_fork' && (step.next?.length ?? 0) >= 2) {
      // Legal (the executor fans out on any multi-next) but almost always an
      // accident when the step is not declared a fork — surface it loudly.
      warnings.push(
        `step '${step.id}' (${step.kind}) fans out to ${step.next?.length ?? 0} successors ` +
          'without being a parallel_fork; the executor will treat it as one',
      );
    }
  }

  // --- join arity --------------------------------------------------------------
  for (const step of Object.values(typed.steps)) {
    if (step.kind !== 'join') continue;
    const incoming = stepsFlowingInto(typed, step.id);
    if (step.joinCount === undefined) {
      return err(
        domainError('INVALID_INPUT', `join step '${step.id}' must declare joinCount.`, {
          details: { scope: 'joinCount', stepId: step.id },
        }),
      );
    }
    if (step.joinCount !== incoming.length) {
      return err(
        domainError(
          'INVALID_INPUT',
          `join step '${step.id}' declares joinCount ${step.joinCount} but ${incoming.length} ` +
            `step(s) flow into it (${incoming.join(', ')}).`,
          {
            details: { scope: 'joinCount', stepId: step.id, declared: step.joinCount, incoming: incoming.length },
          },
        ),
      );
    }
  }

  // --- cycles (parking-exempt) --------------------------------------------------
  const illegalCycle = findIllegalCycles(typed, warnings);
  if (illegalCycle !== null) {
    return err(
      domainError(
        'LOOP_DETECTED',
        `Cycle ${illegalCycle.join(' -> ')} contains no parking step ` +
          '(human_approval / timer / signal). Pure compute loops cannot pause, so the ' +
          'executor would spin forever. Route the loop through a park, or remove it.',
        { details: { scope: 'cycle', cycle: illegalCycle.join('->') }, retryable: false },
      ),
    );
  }

  // --- reachability (warnings only) ----------------------------------------------
  const reachable = new Set(reachableSteps(typed));
  for (const stepId of stepIds) {
    if (!reachable.has(stepId)) {
      warnings.push(`step '${stepId}' is unreachable from entry '${typed.entry}'`);
    }
  }

  return ok({ graph: typed, warnings: [...warnings] });
}

/** Strict variant used by callers that only want the graph (or the error). */
export function validateGraph(graph: unknown): Result<WorkflowGraph> {
  const detailed = validateGraphDetailed(graph);
  if (!detailed.ok) return err(detailed.error);
  return ok(detailed.value.graph);
}

// ---------------------------------------------------------------------------
// Pure graph analytics
// ---------------------------------------------------------------------------

/** BFS from the entry following `next` edges; returns discovery order. */
export function reachableSteps(graph: WorkflowGraph): string[] {
  if (graph.steps[graph.entry] === undefined) return [];
  const visited = new Set<string>([graph.entry]);
  const queue: string[] = [graph.entry];
  const order: string[] = [];
  while (queue.length > 0) {
    const current = queue.shift() as string;
    order.push(current);
    for (const target of graph.steps[current]?.next ?? []) {
      if (graph.steps[target] !== undefined && !visited.has(target)) {
        visited.add(target);
        queue.push(target);
      }
    }
  }
  return order;
}

/** Steps whose `next` includes `stepId` (the fan-in set of a join). */
export function stepsFlowingInto(graph: WorkflowGraph, stepId: string): string[] {
  const incoming: string[] = [];
  for (const step of Object.values(graph.steps)) {
    if ((step.next ?? []).includes(stepId)) incoming.push(step.id);
  }
  // Deterministic order across serialized/parsed copies of the same graph.
  return incoming.sort();
}

/**
 * Steps that can execute MORE THAN ONCE in a single run: every node on a
 * (parking) cycle plus everything reachable from such a node. The executor
 * uses this set to decide between skip-replay crash recovery (a step that can
 * only ever run once never pays twice) and at-least-once re-execution
 * (revisitable steps must re-run because "a succeeded row exists" is ambiguous
 * between "this visit already finished" and "a previous loop iteration did").
 */
export function revisitableSteps(graph: WorkflowGraph): ReadonlySet<string> {
  const result = new Set<string>();

  // 1. Collect every node that sits on a cycle (DFS back edges).
  const WHITE = 0;
  const GRAY = 1;
  const BLACK = 2;
  const color: Record<string, number> = {};
  const path: string[] = [];
  const visit = (stepId: string): void => {
    color[stepId] = GRAY;
    path.push(stepId);
    for (const target of graph.steps[stepId]?.next ?? []) {
      if (graph.steps[target] === undefined) continue;
      const state = color[target] ?? WHITE;
      if (state === GRAY) {
        // Everything on the path slice from the ancestor onwards is on the
        // cycle and will be re-entered on the next iteration.
        for (const id of path.slice(path.indexOf(target))) result.add(id);
        continue;
      }
      if (state === WHITE) visit(target);
    }
    path.pop();
    color[stepId] = BLACK;
  };
  for (const stepId of Object.keys(graph.steps)) {
    if ((color[stepId] ?? WHITE) === WHITE) visit(stepId);
  }

  // 2. Everything reachable from a cycle node is also revisited per iteration.
  const frontier: string[] = [...result];
  while (frontier.length > 0) {
    const current = frontier.pop() as string;
    for (const target of graph.steps[current]?.next ?? []) {
      if (graph.steps[target] !== undefined && !result.has(target)) {
        result.add(target);
        frontier.push(target);
      }
    }
  }
  return result;
}

/**
 * Longest path from the entry, counted in edges, under SIMPLE-path semantics
 * (each step counted once — parking loops count a single iteration). Purely
 * exponential in theory, so a visit budget bounds adversarial graphs; real
 * workflow graphs are tiny.
 */
export function graphDepth(graph: WorkflowGraph): number {
  if (graph.steps[graph.entry] === undefined) return 0;
  let budget = 10_000;
  let best = 0;
  const onPath = new Set<string>();
  const stack: string[] = [];
  const visit = (stepId: string): void => {
    if (budget <= 0) return;
    budget -= 1;
    stack.push(stepId);
    onPath.add(stepId);
    if (stack.length - 1 > best) best = stack.length - 1;
    for (const target of graph.steps[stepId]?.next ?? []) {
      if (graph.steps[target] !== undefined && !onPath.has(target)) visit(target);
    }
    stack.pop();
    onPath.delete(stepId);
  };
  visit(graph.entry);
  return best;
}

// ---------------------------------------------------------------------------
// Input schema (schema-lite: a JSON-serializable zod subset)
// ---------------------------------------------------------------------------
// WorkflowDef.inputSchemaJson must survive a DB round-trip, so it cannot hold
// live zod schemas. We support a deliberately tiny subset — enough to enforce
// required keys and primitive types at start() time. Unknown input keys are
// ALLOWED on purpose: a v2 definition must still accept inputs written for v1
// (forward compatibility between definition versions).

export type WorkflowInputType = 'string' | 'number' | 'integer' | 'boolean' | 'object' | 'array';

export interface WorkflowInputPropertySchema {
  readonly type: WorkflowInputType;
  readonly description?: string;
}

export interface WorkflowInputSchema {
  readonly type: 'object';
  readonly required?: ReadonlyArray<string>;
  readonly properties?: Readonly<Record<string, WorkflowInputPropertySchema>>;
}

const inputPropertySchema = z.object({
  type: z.enum(['string', 'number', 'integer', 'boolean', 'object', 'array']),
  description: z.string().max(2_000).optional(),
});

export const workflowInputSchemaZod = z.object({
  type: z.literal('object'),
  required: z.array(z.string().min(1).max(64)).max(32).optional(),
  properties: z.record(z.string().min(1).max(64), inputPropertySchema).optional(),
});

/** Narrow an unknown stored value into a WorkflowInputSchema (or null). */
export function parseInputSchema(raw: unknown): WorkflowInputSchema | null {
  const parsed = workflowInputSchemaZod.safeParse(raw);
  if (!parsed.success) return null;
  return parsed.data;
}

/** Type check for one property under schema-lite semantics. */
function valueMatchesType(value: unknown, type: WorkflowInputType): boolean {
  switch (type) {
    case 'string':
      return typeof value === 'string';
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'integer':
      return typeof value === 'number' && Number.isInteger(value);
    case 'boolean':
      return typeof value === 'boolean';
    case 'object':
      return typeof value === 'object' && value !== null && !Array.isArray(value);
    case 'array':
      return Array.isArray(value);
  }
}

/**
 * Validate a start() input against a schema-lite definition. Returns the
 * narrowed input record on success; the first violation wins. An absent or
 * malformed schema accepts any object input (a def without an input contract
 * must still be startable — legacy rows default inputSchemaJson to '{}').
 */
export function validateWorkflowInput(
  schema: unknown,
  input: unknown,
): Result<Record<string, unknown>> {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return err(
      domainError('INVALID_INPUT', 'Workflow input must be a JSON object.', {
        details: { scope: 'input' },
      }),
    );
  }
  const narrowed = parseInputSchema(schema);
  if (narrowed === null) return ok(input as Record<string, unknown>);

  for (const key of narrowed.required ?? []) {
    if (!(key in (input as Record<string, unknown>))) {
      return err(
        domainError('INVALID_INPUT', `Workflow input is missing required key '${key}'.`, {
          details: { scope: 'input', field: key },
        }),
      );
    }
  }
  for (const [key, property] of Object.entries(narrowed.properties ?? {})) {
    const value = (input as Record<string, unknown>)[key];
    if (value === undefined) continue; // absent optional keys are fine
    if (!valueMatchesType(value, property.type)) {
      return err(
        domainError(
          'INVALID_INPUT',
          `Workflow input key '${key}' must be of type ${property.type}.`,
          { details: { scope: 'input', field: key, expected: property.type } },
        ),
      );
    }
  }
  return ok(input as Record<string, unknown>);
}

// ---------------------------------------------------------------------------
// WORKFLOW_GRAPH_EXAMPLE — the canonical onboarding template
// ---------------------------------------------------------------------------
// Eight business steps (gather, research, draft, review-checklist, approve,
// publish, cool-down, wrap-up) plus the structural fan-out/fan-in pair. Used
// verbatim as the 'onboarding-flow' template in templates.ts, so the seed and
// this example can never drift apart. The cool-down timer exists both because
// a real onboarding waits for the member to actually use the workspace before
// wrapping up, and so the template set exercises the timer machinery.

export const WORKFLOW_GRAPH_EXAMPLE: WorkflowGraph = {
  entry: 'gather-context',
  steps: {
    'gather-context': {
      id: 'gather-context',
      kind: 'llm_call',
      name: 'Gather onboarding context',
      next: ['fan-out'],
      params: {
        role: 'fast',
        format: 'json',
        system: 'You prepare onboarding briefs. Reply with a single JSON object only.',
        schemaHint:
          'Return {"summary": string, "topics": string[], "risks": string[]} — a short ' +
          'summary of the new member context, the topics to research, and onboarding risks.',
        prompt:
          'New member {{context.userName}} is joining the {{context.workspaceName}} workspace ' +
          'on team {{context.team}}. Summarize what we know, list the three most useful ' +
          'research topics for their onboarding, and flag any risks ' +
          '(role: {{context.role}}).',
        maxTokens: 800,
      },
    },
    'fan-out': {
      id: 'fan-out',
      kind: 'parallel_fork',
      name: 'Run research, drafting and checklist in parallel',
      next: ['research', 'draft', 'review-checklist'],
      params: {},
    },
    research: {
      id: 'research',
      kind: 'llm_call',
      name: 'Research the member context',
      next: ['converge'],
      params: {
        role: 'reasoner',
        prompt:
          'Using this onboarding brief:\n{{steps.gather-context.parsed.summary}}\n\n' +
          'Draft a focused orientation plan for {{context.userName}} covering the team ' +
          'norms, the systems they need access to, and a first-week reading list.',
        maxTokens: 1200,
      },
    },
    draft: {
      id: 'draft',
      kind: 'llm_call',
      name: 'Draft the welcome pack',
      next: ['converge'],
      params: {
        role: 'synthesizer',
        prompt:
          'Write a warm, concise welcome pack for {{context.userName}} joining ' +
          '{{context.workspaceName}}. Context brief:\n{{steps.gather-context.parsed.summary}}\n' +
          'Include a first-day checklist and a 30/60/90 day outline.',
        maxTokens: 1600,
      },
    },
    'review-checklist': {
      id: 'review-checklist',
      kind: 'llm_call',
      name: 'Generate the review checklist',
      next: ['converge'],
      params: {
        role: 'fast',
        format: 'json',
        schemaHint:
          'Return {"checks": string[], "summary": string} — the reviewer checklist ' +
          'and a one-line readiness summary.',
        prompt:
          'Onboarding risks flagged for {{context.userName}}: ' +
          '{{steps.gather-context.parsed.risks}}. Produce a reviewer checklist that ' +
          'verifies each risk is handled before the welcome pack ships.',
        maxTokens: 600,
      },
    },
    converge: {
      id: 'converge',
      kind: 'join',
      name: 'Wait for all three branches',
      joinCount: 3,
      next: ['human-approval'],
      params: {},
    },
    'human-approval': {
      id: 'human-approval',
      kind: 'human_approval',
      name: 'Approve the welcome pack',
      next: ['publish'],
      params: {
        question:
          'Publish the onboarding pack for {{context.userName}} ({{context.role}} on ' +
          '{{context.team}})?',
        options: ['approve', 'reject'],
        context:
          'Research plan:\n{{steps.research.content}}\n\nWelcome pack draft:\n' +
          '{{steps.draft.content}}\n\nReviewer checklist status: ' +
          '{{steps.review-checklist.parsed.summary}}',
      },
    },
    publish: {
      id: 'publish',
      kind: 'tool_call',
      name: 'Publish the welcome pack artifact',
      next: ['cool-down'],
      params: {
        tool: 'artifact.update',
        args: {
          title: 'Onboarding pack — {{context.userName}}',
          format: 'markdown',
          content: '{{steps.draft.content}}',
        },
      },
      retryMax: 2,
      timeoutMs: 60_000,
    },
    'cool-down': {
      id: 'cool-down',
      kind: 'timer',
      name: 'Wait for the first-week cool-down',
      next: ['wrap-up'],
      params: {
        // Three days: the member actually uses the workspace before we wrap
        // up. The persisted fireAt (not this duration) drives the wake-up, so
        // a late tick simply fires late instead of re-deriving a deadline.
        durationMs: 3 * 24 * 60 * 60 * 1000,
      },
    },
    'wrap-up': {
      id: 'wrap-up',
      kind: 'transform',
      name: 'Assemble the wrap-up note',
      params: {
        expression: 'template',
        template:
          'Onboarding for {{context.userName}} finished.\n' +
          'Welcome pack: {{steps.publish.output}}\n' +
          'Cool-down completed; no further action required.',
      },
    },
  },
};
