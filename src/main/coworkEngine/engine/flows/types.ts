// Flow graph vocabulary, compiled-plan shapes and the local result adapter.

/**
 * Flows are event-triggered task automation DAGs: a typed node graph compiled
 * once into a self-contained plan, executed through a checkpointed runtime,
 * and driven by triggers. This file is the shared vocabulary for every other
 * file in the module. Everything here is JSON-safe and environment-free.
 */

import type { Result as SharedResult } from '../shared/result';
import type { DomainError } from '../shared/wireErrors';

/** Result envelope whose error channel defaults to the wire domain error. */
export type Result<T, E = DomainError> = SharedResult<T, E>;
export { ok, err } from '../shared/result';
export { domainError, Errors } from '../shared/wireErrors';
export type { DomainError, ErrorCode } from '../shared/wireErrors';

/** JSON scalar leaves. */
export type JsonPrimitive = string | number | boolean | null;
/** JSON-safe value. */
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };
/** JSON object (arrays excluded). */
export type JsonObject = { [key: string]: JsonValue };
/** Epoch milliseconds. */
export type Millis = number;

/* -------------------------------------------------------------------------- */
/* Node grammar                                                               */
/* -------------------------------------------------------------------------- */

/** Kinds a flow graph may contain. */
export type FlowNodeKind =
  | 'trigger'
  | 'transform'
  | 'branch'
  | 'parallel'
  | 'join'
  | 'delay'
  | 'http-call'
  | 'task-step'
  | 'emit-event'
  | 'checkpoint'
  | 'fail';

/** Frozen node-kind vocabulary. */
export const FLOW_NODE_KINDS: readonly FlowNodeKind[] = Object.freeze([
  'trigger',
  'transform',
  'branch',
  'parallel',
  'join',
  'delay',
  'http-call',
  'task-step',
  'emit-event',
  'checkpoint',
  'fail',
]);

/** World-effect class of a node kind. */
export type ConnectorSideEffect = 'read' | 'local' | 'external';

/** Honest risk classes used by the rollup. */
export type FlowRiskClass =
  | 'read'
  | 'compute'
  | 'write'
  | 'network'
  | 'exec'
  | 'external_send'
  | 'spend'
  | 'destructive'
  | 'irreversible'
  | 'identity';

/** One node param descriptor: JSON-schema flavoured and runtime-checked. */
export interface NodeParamDescriptor {
  readonly name: string;
  readonly type: 'string' | 'number' | 'boolean' | 'object' | 'array' | 'enum' | 'expression' | 'mapping' | 'secret-ref';
  readonly required: boolean;
  readonly description: string;
  readonly enumValues?: readonly string[];
  readonly default?: JsonValue;
  readonly min?: number;
  readonly max?: number;
  readonly maxLength?: number;
  readonly templated?: boolean;
}

/** Full grammar of one node kind. */
export interface NodeKindSpec {
  readonly kind: FlowNodeKind;
  readonly description: string;
  readonly outPorts: readonly string[] | 'dynamic';
  readonly supportsErrorPort: boolean;
  readonly params: readonly NodeParamDescriptor[];
  readonly sideEffect: ConnectorSideEffect;
  readonly riskClass: FlowRiskClass;
}

/** The frozen graph grammar, also the source for connector documentation. */
export const NODE_KIND_SPECS: Readonly<Record<FlowNodeKind, NodeKindSpec>> = Object.freeze({
  trigger: {
    kind: 'trigger',
    description: 'Entry anchor: execution starts at trigger nodes. A graph needs at least one.',
    outPorts: ['out'],
    supportsErrorPort: false,
    sideEffect: 'local',
    riskClass: 'compute',
    params: [{ name: 'label', type: 'string', required: false, description: 'Human label for rendering.', maxLength: 120 }],
  },
  transform: {
    kind: 'transform',
    description: 'JSONata-lite mapping over run scope; output is the produced value.',
    outPorts: ['out'],
    supportsErrorPort: true,
    sideEffect: 'local',
    riskClass: 'compute',
    params: [
      { name: 'mapping', type: 'mapping', required: true, description: 'Mapping template over the run scope.' },
      { name: 'outputVar', type: 'string', required: false, description: 'Run-scoped variable to store the output under.', maxLength: 64 },
    ],
  },
  branch: {
    kind: 'branch',
    description: 'Evaluate a safe expression; route via the true or false out port.',
    outPorts: ['true', 'false'],
    supportsErrorPort: true,
    sideEffect: 'local',
    riskClass: 'compute',
    params: [{ name: 'expression', type: 'expression', required: true, description: 'Safe predicate over run scope.' }],
  },
  parallel: {
    kind: 'parallel',
    description: 'Fan-out: activates every declared branch port in parallel.',
    outPorts: 'dynamic',
    supportsErrorPort: false,
    sideEffect: 'local',
    riskClass: 'compute',
    params: [{ name: 'branches', type: 'array', required: true, description: 'Declared branch ports: [{ id, name }].' }],
  },
  join: {
    kind: 'join',
    description: 'Barrier: waits for incoming edges under a quorum policy, then merges outputs.',
    outPorts: ['out'],
    supportsErrorPort: true,
    sideEffect: 'local',
    riskClass: 'compute',
    params: [
      {
        name: 'policy',
        type: 'enum',
        required: false,
        description: 'all | any | majority | quorum',
        enumValues: ['all', 'any', 'majority', 'quorum'],
        default: 'all',
      },
      { name: 'quorum', type: 'number', required: false, description: 'Required successes when policy = quorum.', min: 1 },
    ],
  },
  delay: {
    kind: 'delay',
    description: 'Park the run for a duration; the timer survives a restart.',
    outPorts: ['out'],
    supportsErrorPort: true,
    sideEffect: 'local',
    riskClass: 'compute',
    params: [{ name: 'durationMs', type: 'number', required: true, description: 'Wait duration in milliseconds.', min: 0 }],
  },
  'http-call': {
    kind: 'http-call',
    description: 'HTTP request through the loopback-guarded egress policy.',
    outPorts: ['out'],
    supportsErrorPort: true,
    sideEffect: 'external',
    riskClass: 'network',
    params: [
      {
        name: 'method',
        type: 'enum',
        required: false,
        description: 'HTTP method.',
        enumValues: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'],
        default: 'GET',
      },
      { name: 'url', type: 'string', required: true, description: 'Target URL (templated).', maxLength: 2048, templated: true },
      { name: 'headers', type: 'object', required: false, description: 'Header map; values may be secret refs (templated).' },
      { name: 'query', type: 'object', required: false, description: 'Query parameters (templated).' },
      { name: 'body', type: 'object', required: false, description: 'JSON body (templated).' },
      { name: 'timeoutMs', type: 'number', required: false, description: 'Per-request timeout.', min: 1 },
      { name: 'retries', type: 'number', required: false, description: 'Extra attempts after the first.', min: 0 },
      { name: 'successStatuses', type: 'array', required: false, description: 'Status codes treated as success.' },
    ],
  },
  'task-step': {
    kind: 'task-step',
    description: 'Enqueue a mission step description through an injected port.',
    outPorts: ['out'],
    supportsErrorPort: true,
    sideEffect: 'external',
    riskClass: 'write',
    params: [
      { name: 'title', type: 'string', required: true, description: 'Short step title (templated).', maxLength: 200, templated: true },
      { name: 'description', type: 'string', required: false, description: 'Step description (templated).', maxLength: 8000, templated: true },
      { name: 'tags', type: 'array', required: false, description: 'Tags applied to the task.' },
      { name: 'successCriteria', type: 'array', required: false, description: 'Criteria attached to the task.' },
    ],
  },
  'emit-event': {
    kind: 'emit-event',
    description: 'Publish a JSON payload on the bus. The `flows.` prefix is reserved.',
    outPorts: ['out'],
    supportsErrorPort: true,
    sideEffect: 'local',
    riskClass: 'write',
    params: [
      { name: 'type', type: 'string', required: true, description: 'Event type; must not start with `flows.`.', maxLength: 120 },
      { name: 'payload', type: 'object', required: false, description: 'Payload object (templated).' },
    ],
  },
  checkpoint: {
    kind: 'checkpoint',
    description: 'Explicit durable-state marker with a label.',
    outPorts: ['out'],
    supportsErrorPort: true,
    sideEffect: 'local',
    riskClass: 'compute',
    params: [{ name: 'label', type: 'string', required: false, description: 'Checkpoint label.', maxLength: 120 }],
  },
  fail: {
    kind: 'fail',
    description: 'Terminal failure with a typed error unless an error-port edge exists.',
    outPorts: [],
    supportsErrorPort: false,
    sideEffect: 'local',
    riskClass: 'write',
    params: [
      { name: 'message', type: 'string', required: true, description: 'Failure message (templated).', maxLength: 500, templated: true },
      { name: 'code', type: 'string', required: false, description: 'Machine error code.', maxLength: 80 },
      { name: 'retryable', type: 'boolean', required: false, description: 'Whether the failure is retryable.' },
    ],
  },
});

/** Kinds that reach an injected external port, keyed by manual-run gating. */
export const EXTERNAL_NODE_KINDS: readonly FlowNodeKind[] = Object.freeze(['http-call', 'task-step']);

/** Compact port schema used by inspection surfaces. */
export interface PortSchema {
  readonly type: 'object' | 'string' | 'number' | 'boolean' | 'array' | 'any';
  readonly description?: string;
  readonly properties?: Readonly<Record<string, PortSchema>>;
  readonly items?: PortSchema;
  readonly required?: readonly string[];
}

/* -------------------------------------------------------------------------- */
/* Drafts                                                                     */
/* -------------------------------------------------------------------------- */

/** One node as submitted in a draft. */
export interface FlowNodeDraft {
  readonly id: string;
  readonly kind: FlowNodeKind;
  readonly name?: string;
  readonly params?: JsonObject;
  readonly inputs?: readonly string[];
  readonly optional?: boolean;
  readonly timeoutMs?: number;
  readonly retries?: number;
}

/** One edge as submitted in a draft. */
export interface FlowEdgeDraft {
  readonly from: string;
  readonly to: string;
  readonly fromPort?: string;
  readonly kind?: 'data' | 'control';
}

/** How a trigger that came due while the engine was away is handled. */
export type FlowTriggerMissPolicy = 'fire-once' | 'skip' | 'deadline';

/** Six trigger kinds. */
export type FlowTriggerDraft =
  | { readonly kind: 'manual' }
  | {
      readonly kind: 'cron';
      readonly expression: string;
      readonly jitterMs?: number;
      readonly missPolicy?: FlowTriggerMissPolicy;
      readonly deadlineMs?: number;
      readonly maxCatchUp?: number;
    }
  | {
      readonly kind: 'interval';
      readonly everyMs: number;
      readonly jitterMs?: number;
      readonly missPolicy?: FlowTriggerMissPolicy;
      readonly deadlineMs?: number;
    }
  | {
      readonly kind: 'event';
      readonly pattern: string;
      readonly debounceMs?: number;
      readonly payloadFilter?: string;
      readonly allowInternal?: boolean;
    }
  | {
      readonly kind: 'webhook';
      readonly secretRef?: string;
      readonly signatureHeader?: string;
      readonly scheme?: 'hex_hmac_sha256' | 'v1_timestamped';
      readonly maxBodyBytes?: number;
      readonly timestampHeader?: string;
    }
  | {
      readonly kind: 'file-watch';
      readonly path: string;
      readonly events?: readonly ('change' | 'create' | 'rename' | 'unlink')[];
      readonly debounceMs?: number;
    };

/** Per-flow policy draft, clamped against the engine config at compile time. */
export interface FlowPolicyDraft {
  readonly maxConcurrentRuns?: number;
  readonly nodeTimeoutMs?: number;
  readonly maxRetries?: number;
  readonly backoffBaseMs?: number;
  readonly backoffCapMs?: number;
  readonly runRetentionMs?: number;
  readonly egress?: {
    readonly mode?: 'loopback-only' | 'allowlist';
    readonly allowlist?: readonly string[];
  };
  readonly triggerJitterMs?: number;
}

/** Full submitted flow definition. */
export interface FlowDraft {
  readonly name: string;
  readonly description?: string;
  readonly nodes: readonly FlowNodeDraft[];
  readonly edges?: readonly FlowEdgeDraft[];
  readonly triggers: readonly FlowTriggerDraft[];
  readonly policy?: FlowPolicyDraft;
  readonly enabled?: boolean;
}

/* -------------------------------------------------------------------------- */
/* Records                                                                    */
/* -------------------------------------------------------------------------- */

/** Stored flow definition with its compiled plan version. */
export interface FlowRecord {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly enabled: boolean;
  readonly version: number;
  readonly draft: FlowDraft;
  readonly plan: CompiledFlowPlan;
  readonly createdAt: Millis;
  readonly updatedAt: Millis;
  readonly riskRollup: FlowRiskRollup;
}

/** Historical draft snapshot. */
export interface FlowVersionRecord {
  readonly flowId: string;
  readonly version: number;
  readonly draft: FlowDraft;
  readonly createdAt: Millis;
  readonly note: string;
}

/** Honest risk rollup over node kinds. */
export interface FlowRiskRollup {
  readonly nodeCounts: Readonly<Record<FlowNodeKind, number>>;
  readonly externalKinds: readonly FlowNodeKind[];
  readonly maxRiskClass: FlowRiskClass;
  readonly touchesExternal: boolean;
}

/* -------------------------------------------------------------------------- */
/* Compiled plan                                                              */
/* -------------------------------------------------------------------------- */

/** Safe expression AST produced by the parser, stored in the plan. */
export type ExprAst =
  | { readonly kind: 'literal'; readonly value: JsonPrimitive }
  | { readonly kind: 'field'; readonly path: readonly string[] }
  | { readonly kind: 'unary'; readonly op: 'not' | 'minus'; readonly operand: ExprAst }
  | { readonly kind: 'binary'; readonly op: ExprBinaryOp; readonly left: ExprAst; readonly right: ExprAst }
  | { readonly kind: 'logical'; readonly op: 'and' | 'or'; readonly operands: readonly ExprAst[] }
  | { readonly kind: 'in'; readonly operand: ExprAst; readonly values: readonly ExprAst[] }
  | { readonly kind: 'list'; readonly items: readonly ExprAst[] }
  | { readonly kind: 'call'; readonly name: string; readonly args: readonly ExprAst[] };

/** Binary operators supported by the safe expression language. */
export type ExprBinaryOp = '==' | '!=' | '<' | '<=' | '>' | '>=' | '+' | '-' | '*' | '/' | '%';

/** Retry policy resolved per node. */
export interface ResolvedRetryPolicy {
  readonly maxAttempts: number;
  readonly backoffBaseMs: Millis;
  readonly backoffCapMs: Millis;
}

/** One compiled node: everything the runtime needs, nothing it doesn't. */
export interface CompiledNode {
  readonly id: string;
  readonly kind: FlowNodeKind;
  readonly name: string;
  readonly params: JsonObject;
  readonly optional: boolean;
  readonly timeoutMs: Millis;
  readonly retry: ResolvedRetryPolicy;
  readonly outPorts: readonly string[];
  readonly templatedParams: readonly string[];
  readonly predicate?: ExprAst;
  readonly joinPolicy?: { readonly policy: 'all' | 'any' | 'majority' | 'quorum'; readonly quorum: number | null };
  readonly parallelBranchIds?: readonly string[];
  readonly order: number;
}

/** One compiled edge with resolved ports. */
export interface CompiledEdge {
  readonly from: string;
  readonly to: string;
  readonly fromPort: string | null;
  readonly kind: 'data' | 'control';
}

/** Join barrier registration. */
export interface CompiledJoinGroup {
  readonly nodeId: string;
  readonly policy: 'all' | 'any' | 'majority' | 'quorum';
  readonly quorum: number | null;
  readonly upstreamIds: readonly string[];
}

/** Self-contained executable plan persisted next to the flow. */
export interface CompiledFlowPlan {
  readonly flowId: string;
  readonly version: number;
  readonly compiledAt: Millis;
  readonly layers: readonly (readonly string[])[];
  readonly nodes: readonly CompiledNode[];
  readonly edges: readonly CompiledEdge[];
  readonly triggerNodeIds: readonly string[];
  readonly joinGroups: readonly CompiledJoinGroup[];
  readonly egressHosts: readonly string[];
  readonly warnings: readonly FlowValidationIssue[];
  readonly riskRollup: FlowRiskRollup;
}

/* -------------------------------------------------------------------------- */
/* Triggers                                                                   */
/* -------------------------------------------------------------------------- */

/** Stored trigger with its scheduler cursor. */
export interface FlowTriggerRecord {
  readonly id: string;
  readonly flowId: string;
  readonly kind: FlowTriggerDraft['kind'];
  readonly spec: FlowTriggerDraft;
  readonly enabled: boolean;
  readonly nextFireAt: Millis | null;
  readonly lastFiredAt: Millis | null;
  readonly lastStatus: 'fired' | 'skipped' | 'failed' | null;
  readonly lastDetail: string | null;
  readonly createdAt: Millis;
}

/** One scheduler decision, kept as the miss-policy audit trail. */
export interface FlowTriggerFireRecord {
  readonly triggerId: string;
  readonly flowId: string;
  readonly dueAt: Millis;
  readonly firedAt: Millis | null;
  readonly decision: 'fired' | 'skipped' | 'deferred' | 'error';
  readonly detail: string;
  readonly runId?: string;
}

/* -------------------------------------------------------------------------- */
/* Runs                                                                       */
/* -------------------------------------------------------------------------- */

/** Run lifecycle statuses. */
export type FlowRunStatus = 'queued' | 'running' | 'waiting' | 'completed' | 'failed' | 'cancelled';
/** Frozen run-status vocabulary. */
export const FLOW_RUN_STATUSES: readonly FlowRunStatus[] = Object.freeze([
  'queued',
  'running',
  'waiting',
  'completed',
  'failed',
  'cancelled',
]);

/** Per-node status inside a run. */
export type FlowNodeRunStatus =
  | 'pending'
  | 'running'
  | 'waiting'
  | 'succeeded'
  | 'failed'
  | 'skipped'
  | 'cancelled';

/** Frozen node-status vocabulary. */
export const FLOW_NODE_RUN_STATUSES: readonly FlowNodeRunStatus[] = Object.freeze([
  'pending',
  'running',
  'waiting',
  'succeeded',
  'failed',
  'skipped',
  'cancelled',
]);

/** Terminal node statuses. */
export const TERMINAL_NODE_STATUSES: readonly FlowNodeRunStatus[] = Object.freeze([
  'succeeded',
  'failed',
  'skipped',
  'cancelled',
]);

/** Who started a run. */
export interface FlowRunTriggerInfo {
  readonly triggerId: string;
  readonly triggerKind: FlowTriggerDraft['kind'] | 'resume';
  readonly triggerLabel: string;
  readonly dueAt?: Millis;
  readonly eventType?: string;
}

/** Typed error payload carried by failed nodes and attempts. */
export interface FlowNodeErrorRecord {
  readonly code: string;
  readonly message: string;
  readonly retryable: boolean;
}

/** Mutable node state inside a checkpoint. */
export interface PersistedNodeState {
  readonly status: FlowNodeRunStatus;
  readonly attempts: number;
  readonly output: JsonValue | null;
  readonly error: FlowNodeErrorRecord | null;
  readonly startedAt: Millis | null;
  readonly finishedAt: Millis | null;
  readonly resumeAt: Millis | null;
  readonly activePorts: readonly string[] | null;
}

/** One structured attempt record. */
export interface FlowAttemptRecord {
  readonly id: string;
  readonly runId: string;
  readonly nodeId: string;
  readonly attempt: number;
  readonly startedAt: Millis;
  readonly finishedAt: Millis | null;
  readonly durationMs: number | null;
  readonly status: 'succeeded' | 'failed' | 'timeout' | 'cancelled';
  readonly error: FlowNodeErrorRecord | null;
  readonly output: JsonValue | null;
}

/** One step in the run's decision trace. */
export interface FlowRunEventRecord {
  readonly id: string;
  readonly runId: string;
  readonly at: Millis;
  readonly type: string;
  readonly nodeId: string | null;
  readonly data: JsonObject;
}

/** Full run record. */
export interface FlowRunRecord {
  readonly id: string;
  readonly flowId: string;
  readonly flowVersion: number;
  readonly status: FlowRunStatus;
  readonly trigger: FlowRunTriggerInfo;
  readonly input: JsonValue;
  readonly output: JsonValue | null;
  readonly error: FlowNodeErrorRecord | null;
  readonly nodes: readonly (PersistedNodeState & { readonly nodeId: string })[];
  readonly attemptsTotal: number;
  readonly checkpointSeq: number;
  readonly createdAt: Millis;
  readonly startedAt: Millis | null;
  readonly finishedAt: Millis | null;
}

/** Compact run listing shape. */
export interface FlowRunSummary {
  readonly id: string;
  readonly flowId: string;
  readonly flowVersion: number;
  readonly status: FlowRunStatus;
  readonly triggerKind: string;
  readonly attemptsTotal: number;
  readonly createdAt: Millis;
  readonly finishedAt: Millis | null;
}

/* -------------------------------------------------------------------------- */
/* Validation                                                                 */
/* -------------------------------------------------------------------------- */

/** One validation failure addressed by a JSON path or node/edge id. */
export interface FlowValidationIssue {
  readonly path: string;
  readonly code: string;
  readonly message: string;
  readonly severity: 'error' | 'warning';
}

/** Compile/validate outcome. */
export type FlowValidationResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly issues: readonly FlowValidationIssue[] };

/** Report shape returned by validation surfaces. */
export interface FlowValidationReport {
  readonly valid: boolean;
  readonly issues: readonly FlowValidationIssue[];
  readonly warnings: readonly FlowValidationIssue[];
  readonly layers?: readonly (readonly string[])[];
  readonly riskRollup?: FlowRiskRollup;
  readonly nodeCount?: number;
}

/* -------------------------------------------------------------------------- */
/* Checkpoints                                                                */
/* -------------------------------------------------------------------------- */

/** Durable snapshot persisted after each node transition; higher seq wins. */
export interface FlowCheckpoint {
  readonly seq: number;
  readonly runId: string;
  readonly flowId: string;
  readonly flowVersion: number;
  readonly status: FlowRunStatus;
  readonly input: JsonValue;
  readonly vars: JsonObject;
  readonly nodeStates: Readonly<Record<string, PersistedNodeState>>;
  readonly pendingTimers: readonly { readonly nodeId: string; readonly resumeAt: Millis }[];
  readonly updatedAt: Millis;
}

/* -------------------------------------------------------------------------- */
/* Ports and error codes                                                      */
/* -------------------------------------------------------------------------- */

/** Injected task-submission port for `task-step` nodes. */
export interface TaskSubmitInput {
  readonly goalText: string;
  readonly successCriteria?: readonly string[];
  readonly tags?: readonly string[];
}

/** Injected task port. Missing binding degrades the node, never construction. */
export interface TaskPort {
  submit(input: TaskSubmitInput): Promise<Result<{ readonly id: string }>>;
}

/** Bus event emission port. */
export interface EventPort {
  emit(type: string, payload: JsonObject): void;
}

/** Stable module error codes. */
export const FLOWS_ERROR_CODES = Object.freeze({
  badArgs: 'flows.bad_args',
  invalidDraft: 'flows.invalid_draft',
  unknownFlow: 'flows.unknown_flow',
  unknownRun: 'flows.unknown_run',
  duplicateNode: 'flows.duplicate_node',
  badEdge: 'flows.bad_edge',
  badParams: 'flows.bad_params',
  cycleDetected: 'flows.cycle_detected',
  disabled: 'flows.flow_disabled',
  concurrencyCapped: 'flows.concurrency_capped',
  egressBlocked: 'flows.egress_blocked',
  nodeTimeout: 'flows.node_timeout',
  joinQuorumUnreachable: 'flows.join_quorum_unreachable',
  cancelled: 'flows.cancelled',
  checkpointCorrupt: 'flows.checkpoint_corrupt',
  expressionInvalid: 'flows.expression_invalid',
  cronInvalid: 'flows.cron_invalid',
  notRunning: 'flows.not_running',
  validation: 'flows.validation',
});

/* -------------------------------------------------------------------------- */
/* JSON helpers                                                               */
/* -------------------------------------------------------------------------- */

/** Defensive JSON stringify; never throws. */
export function safeJsonStringify(value: unknown): string {
  try {
    return JSON.stringify(value) ?? 'null';
  } catch {
    return 'null';
  }
}

/** Defensive JSON parse; null on corruption or non-JSON values. */
export function safeJsonParse(text: string | null | undefined): JsonValue | null {
  if (text === null || text === undefined || text === '') return null;
  try {
    const parsed: unknown = JSON.parse(text);
    if (
      parsed === null ||
      typeof parsed === 'object' ||
      typeof parsed === 'number' ||
      typeof parsed === 'string' ||
      typeof parsed === 'boolean'
    ) {
      return parsed as JsonValue;
    }
    return null;
  } catch {
    return null;
  }
}

/** Narrow an unknown value to a JSON object (arrays excluded). */
export function asJsonObject(value: unknown): JsonObject | null {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    return value as JsonObject;
  }
  return null;
}

/** Classify an unknown thrown value into a typed node error. */
export function toFlowNodeError(error: unknown, fallbackCode = 'flows.node_error'): FlowNodeErrorRecord {
  if (error !== null && typeof error === 'object') {
    const record = error as { code?: unknown; message?: unknown; retryable?: unknown };
    if (typeof record.message === 'string') {
      return {
        code: typeof record.code === 'string' ? record.code : fallbackCode,
        message: record.message,
        retryable: record.retryable === true,
      };
    }
  }
  if (typeof error === 'string' && error.length > 0) {
    return { code: fallbackCode, message: error, retryable: true };
  }
  return { code: fallbackCode, message: 'Unknown node failure', retryable: true };
}

/** Stable trigger id inside a flow: `flt_<index>`. */
export function flowTriggerIdAt(index: number): string {
  return `flt_${index}`;
}
