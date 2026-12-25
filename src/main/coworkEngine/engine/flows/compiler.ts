// Flow compiler: draft to self-contained executable plan.

/**
 * Compiles a draft once into a JSON-safe plan persisted next to the flow so
 * runs — including crash-resumed ones — never recompile untrusted input.
 * Everything the runtime needs is decided here: structural analysis, deep
 * per-node param grammar, branch predicates compiled to ASTs, retry and
 * timeout resolution, join registration with clamped quorums, egress hosts
 * and the risk rollup. Failures are collect-all with stable paths; nothing
 * partial is ever produced.
 */

import type {
  CompiledEdge,
  CompiledFlowPlan,
  CompiledJoinGroup,
  CompiledNode,
  FlowDraft,
  FlowNodeDraft,
  FlowRiskRollup,
  FlowValidationIssue,
  JsonObject,
  JsonValue,
  ResolvedRetryPolicy,
} from './types';
import { EXTERNAL_NODE_KINDS, NODE_KIND_SPECS } from './types';
import { analyzeFlowGraph, buildFlowGraph, isValidNodeId, kindHistogram, outPortsFor, type FlowGraph, type GraphNode } from './graph';
import { compileExpression, validateExpression } from './expr';
import { validateMappingTemplate } from './mapping';
import { effectiveQuorum } from './quorum';
import { resolveFlowPolicy, validatePolicyDraft, type FlowsEngineConfig, type ResolvedFlowPolicy } from './policy';
import { globIssue } from './glob';
import { parseCronExpression } from './cron';

/** Compile outcome. */
export type CompileResult =
  | { readonly ok: true; readonly plan: CompiledFlowPlan; readonly policy: ResolvedFlowPolicy }
  | { readonly ok: false; readonly issues: readonly FlowValidationIssue[] };

/** Options supplied by the caller at compile time. */
export interface CompileOptions {
  readonly flowId: string;
  readonly version: number;
  readonly compiledAt: number;
  readonly config: FlowsEngineConfig;
  readonly maxNodes: number;
  readonly maxDelayNodeMs: number;
}

interface ParamCheckContext {
  readonly node: FlowNodeDraft;
  readonly params: Record<string, unknown>;
  readonly issues: FlowValidationIssue[];
}

function paramIssue(ctx: ParamCheckContext, param: string, message: string): void {
  ctx.issues.push({
    path: `nodes.${ctx.node.id}.params.${param}`,
    code: 'flows.bad_params',
    message,
    severity: 'error',
  });
}

function paramTypeProblem(
  type: string,
  enumValues: readonly string[] | undefined,
  value: unknown,
  maxLength: number | undefined,
  min: number | undefined,
  max: number | undefined,
): string | null {
  switch (type) {
    case 'string':
      if (typeof value !== 'string') return 'must be a string.';
      if (maxLength !== undefined && value.length > maxLength) return `exceeds ${maxLength} characters.`;
      return null;
    case 'secret-ref':
      return typeof value === 'string' && value.startsWith('sec_') ? null : 'must be a vault ref (sec_…).';
    case 'number': {
      if (typeof value !== 'number' || !Number.isFinite(value)) return 'must be a number.';
      if (min !== undefined && value < min) return `must be ≥ ${min}.`;
      if (max !== undefined && value > max) return `must be ≤ ${max}.`;
      return null;
    }
    case 'boolean':
      return typeof value === 'boolean' ? null : 'must be a boolean.';
    case 'object':
      return value !== null && typeof value === 'object' && !Array.isArray(value) ? null : 'must be an object.';
    case 'array':
      return Array.isArray(value) ? null : 'must be an array.';
    case 'enum':
      return typeof value === 'string' && enumValues !== undefined && enumValues.includes(value)
        ? null
        : `must be one of: ${enumValues?.join(', ') ?? ''}.`;
    case 'expression':
      return typeof value === 'string' ? null : 'must be an expression string.';
    case 'mapping':
      return null;
    default:
      return null;
  }
}

/** Deep, kind-specific param checks. Appends issues; never throws. */
function checkParamsForKind(ctx: ParamCheckContext): void {
  const { node, params } = ctx;
  switch (node.kind) {
    case 'trigger':
      if (params['label'] !== undefined && typeof params['label'] !== 'string') paramIssue(ctx, 'label', 'label must be a string.');
      break;
    case 'transform': {
      if (params['mapping'] === undefined) {
        paramIssue(ctx, 'mapping', "transform nodes require a 'mapping' template.");
        break;
      }
      const issue = validateMappingTemplate(params['mapping'], 'mapping');
      if (issue !== null) paramIssue(ctx, 'mapping', issue);
      const outputVar = params['outputVar'];
      if (outputVar !== undefined && (typeof outputVar !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(outputVar))) {
        paramIssue(ctx, 'outputVar', 'outputVar must match [A-Za-z0-9_-]{1,64}.');
      }
      break;
    }
    case 'branch': {
      const expression = params['expression'];
      if (typeof expression !== 'string') {
        paramIssue(ctx, 'expression', "branch nodes require an 'expression' string.");
        break;
      }
      const issue = validateExpression(expression);
      if (issue !== null) paramIssue(ctx, 'expression', issue);
      break;
    }
    case 'parallel': {
      const branches = params['branches'];
      if (!Array.isArray(branches) || branches.length === 0) {
        paramIssue(ctx, 'branches', "parallel nodes require 'branches': [{ id, name }] with at least one entry.");
        break;
      }
      if (branches.length > 16) paramIssue(ctx, 'branches', 'parallel nodes support at most 16 branches.');
      const seen = new Set<string>();
      branches.forEach((branch, index) => {
        if (branch === null || typeof branch !== 'object' || Array.isArray(branch)) {
          paramIssue(ctx, `branches[${index}]`, 'branches entries must be objects.');
          return;
        }
        const record = branch as Record<string, unknown>;
        const id = record['id'];
        if (typeof id !== 'string' || !isValidNodeId(id)) {
          paramIssue(ctx, `branches[${index}].id`, 'branch ids must match [A-Za-z0-9_-]{1,64}.');
          return;
        }
        if (seen.has(id)) paramIssue(ctx, `branches[${index}].id`, `duplicate branch id '${id}'.`);
        seen.add(id);
        if (record['name'] !== undefined && typeof record['name'] !== 'string') {
          paramIssue(ctx, `branches[${index}].name`, 'branch names must be strings.');
        }
      });
      break;
    }
    case 'join': {
      const policy = params['policy'];
      if (policy !== undefined && !['all', 'any', 'majority', 'quorum'].includes(policy as string)) {
        paramIssue(ctx, 'policy', "join policy must be 'all' | 'any' | 'majority' | 'quorum'.");
      }
      const quorum = params['quorum'];
      if (quorum !== undefined) {
        if (typeof quorum !== 'number' || !Number.isInteger(quorum) || quorum < 1 || quorum > 64) {
          paramIssue(ctx, 'quorum', 'quorum must be an integer in [1, 64].');
        } else if (policy !== 'quorum' && policy !== undefined) {
          paramIssue(ctx, 'quorum', "'quorum' is only meaningful when policy = 'quorum'.");
        }
      }
      break;
    }
    case 'delay': {
      const duration = params['durationMs'];
      if (typeof duration !== 'number' || !Number.isFinite(duration) || duration < 0) {
        paramIssue(ctx, 'durationMs', "delay nodes require 'durationMs': a non-negative number.");
      }
      break;
    }
    case 'http-call': {
      const url = params['url'];
      if (typeof url !== 'string' || url.trim().length === 0) {
        paramIssue(ctx, 'url', "http-call nodes require a 'url' string.");
      } else if (url.length > 2048) {
        paramIssue(ctx, 'url', 'url exceeds 2048 characters.');
      }
      const method = params['method'];
      if (method !== undefined && !['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'].includes(method as string)) {
        paramIssue(ctx, 'method', 'method must be GET | POST | PUT | PATCH | DELETE | HEAD.');
      }
      const headers = params['headers'];
      if (headers !== undefined) {
        if (headers === null || typeof headers !== 'object' || Array.isArray(headers)) {
          paramIssue(ctx, 'headers', 'headers must be an object of string values.');
        } else {
          for (const [key, value] of Object.entries(headers as Record<string, unknown>)) {
            if (!/^[A-Za-z0-9-]{1,64}$/.test(key)) {
              paramIssue(ctx, `headers.${key}`, 'header names must match [A-Za-z0-9-]{1,64}.');
              break;
            }
            if (typeof value !== 'string') {
              paramIssue(ctx, `headers.${key}`, 'header values must be strings.');
              break;
            }
          }
        }
      }
      for (const name of ['query', 'body'] as const) {
        const value = params[name];
        if (value !== undefined && (value === null || typeof value !== 'object' || Array.isArray(value))) {
          paramIssue(ctx, name, `${name} must be an object.`);
        }
      }
      const timeout = params['timeoutMs'];
      if (timeout !== undefined && (!Number.isInteger(timeout) || (timeout as number) < 1)) {
        paramIssue(ctx, 'timeoutMs', 'timeoutMs must be a positive integer.');
      }
      const retries = params['retries'];
      if (retries !== undefined && (!Number.isInteger(retries) || (retries as number) < 0 || (retries as number) > 8)) {
        paramIssue(ctx, 'retries', 'retries must be an integer in [0, 8].');
      }
      const statuses = params['successStatuses'];
      if (statuses !== undefined && (!Array.isArray(statuses) || statuses.some((s) => typeof s !== 'number' || s < 100 || s > 599))) {
        paramIssue(ctx, 'successStatuses', 'successStatuses entries must be numbers in [100, 599].');
      }
      break;
    }
    case 'task-step': {
      const title = params['title'];
      if (typeof title !== 'string' || title.trim().length === 0) {
        paramIssue(ctx, 'title', "task-step nodes require a 'title' string.");
      } else if (title.length > 200) {
        paramIssue(ctx, 'title', 'title exceeds 200 characters.');
      }
      const description = params['description'];
      if (description !== undefined && (typeof description !== 'string' || description.length > 8000)) {
        paramIssue(ctx, 'description', 'description must be a string of at most 8000 characters.');
      }
      for (const name of ['tags', 'successCriteria'] as const) {
        const list = params[name];
        if (list !== undefined && (!Array.isArray(list) || list.some((item) => typeof item !== 'string'))) {
          paramIssue(ctx, name, `${name} must be an array of strings.`);
        }
      }
      break;
    }
    case 'emit-event': {
      const type = params['type'];
      if (typeof type !== 'string' || type.trim().length === 0) {
        paramIssue(ctx, 'type', "emit-event nodes require a 'type' string.");
        break;
      }
      if (type.length > 120) paramIssue(ctx, 'type', 'type exceeds 120 characters.');
      if (type.startsWith('flows.')) paramIssue(ctx, 'type', "the 'flows.' event-type prefix is reserved.");
      const payload = params['payload'];
      if (payload !== undefined && (payload === null || typeof payload !== 'object' || Array.isArray(payload))) {
        paramIssue(ctx, 'payload', 'payload must be an object.');
      }
      break;
    }
    case 'checkpoint':
      if (params['label'] !== undefined && typeof params['label'] !== 'string') paramIssue(ctx, 'label', 'label must be a string.');
      break;
    case 'fail': {
      const message = params['message'];
      if (typeof message !== 'string' || message.trim().length === 0) paramIssue(ctx, 'message', "fail nodes require a 'message' string.");
      const code = params['code'];
      if (code !== undefined && (typeof code !== 'string' || code.length > 80)) paramIssue(ctx, 'code', 'code must be a string of at most 80 characters.');
      if (params['retryable'] !== undefined && typeof params['retryable'] !== 'boolean') paramIssue(ctx, 'retryable', 'retryable must be a boolean.');
      break;
    }
    default:
      break;
  }
}

function clampInt(value: number, fallback: number, min: number, max: number): number {
  const n = Math.round(Number.isFinite(value) ? value : fallback);
  return Math.min(Math.max(n, min), max);
}

/** Compile a draft into a plan. Collect-all on failure. */
export function compileFlowDraft(draft: FlowDraft, options: CompileOptions): CompileResult {
  const issues: FlowValidationIssue[] = [];
  const graph = buildFlowGraph(draft);

  const analysis = analyzeFlowGraph(graph, { maxNodes: options.maxNodes });
  for (const issue of analysis.issues) if (issue.severity === 'error') issues.push(issue);
  if (!analysis.ok) return { ok: false, issues };

  for (const node of draft.nodes) {
    const spec = NODE_KIND_SPECS[node.kind];
    const params = (node.params ?? {}) as Record<string, unknown>;
    const ctx: ParamCheckContext = { node, params, issues };
    for (const descriptor of spec.params) {
      const value = params[descriptor.name];
      if (value === undefined || value === null) {
        if (descriptor.required) paramIssue(ctx, descriptor.name, `required param '${descriptor.name}' (${descriptor.type}) is missing.`);
        continue;
      }
      const problem = paramTypeProblem(descriptor.type, descriptor.enumValues, value, descriptor.maxLength, descriptor.min, descriptor.max);
      if (problem !== null) paramIssue(ctx, descriptor.name, problem);
    }
    checkParamsForKind(ctx);
  }

  const policy = resolveFlowPolicy(draft.policy, options.config);
  issues.push(...validatePolicyDraft(draft.policy, options.config));
  for (const node of draft.nodes) {
    if (node.kind !== 'delay') continue;
    const duration = (node.params?.['durationMs'] as number | undefined) ?? 0;
    if (duration > options.maxDelayNodeMs) {
      issues.push({
        path: `nodes.${node.id}.params.durationMs`,
        code: 'flows.bad_params',
        message: `delay duration ${duration}ms exceeds the platform maximum (${options.maxDelayNodeMs}ms).`,
        severity: 'error',
      });
    }
  }
  issues.push(...validateTriggerDrafts(draft, options));
  if (issues.length > 0) return { ok: false, issues };

  const compiledNodes: CompiledNode[] = draft.nodes.map((node, order) =>
    compileNode(node, (node.params ?? {}) as Record<string, unknown>, policy, options, order),
  );
  const compiledEdges: CompiledEdge[] = graph.edges.map((edge) => ({
    from: edge.from,
    to: edge.to,
    fromPort: edge.fromPort,
    kind: edge.kind,
  }));

  const joinGroups: CompiledJoinGroup[] = [];
  for (const node of draft.nodes) {
    if (node.kind !== 'join') continue;
    const upstreamIds = (graph.incoming.get(node.id) ?? [])
      .map((edgeIndex) => graph.edges[edgeIndex]?.from)
      .filter((id): id is string => typeof id === 'string' && graph.nodes.has(id));
    const policyRaw = ((node.params?.['policy'] as string | undefined) ?? 'all') as CompiledJoinGroup['policy'];
    const quorumRaw = (node.params?.['quorum'] as number | undefined) ?? null;
    const group: CompiledJoinGroup = { nodeId: node.id, policy: policyRaw, quorum: quorumRaw, upstreamIds };
    void effectiveQuorum(group.policy, group.quorum, Math.max(upstreamIds.length, 1));
    joinGroups.push(group);
  }

  const plan: CompiledFlowPlan = {
    flowId: options.flowId,
    version: options.version,
    compiledAt: options.compiledAt,
    layers: analysis.layers,
    nodes: compiledNodes,
    edges: compiledEdges,
    triggerNodeIds: draft.nodes.filter((node) => node.kind === 'trigger').map((node) => node.id),
    joinGroups,
    egressHosts: extractEgressHosts(graph),
    warnings: analysis.issues.filter((item) => item.severity === 'warning'),
    riskRollup: buildRiskRollup(draft.nodes),
  };
  return { ok: true, plan, policy };
}

function compileNode(
  node: FlowNodeDraft,
  params: Record<string, unknown>,
  policy: ResolvedFlowPolicy,
  options: CompileOptions,
  order: number,
): CompiledNode {
  const spec = NODE_KIND_SPECS[node.kind];
  const timeoutMs = clampInt(node.timeoutMs ?? policy.nodeTimeoutMs, policy.nodeTimeoutMs, 1, options.config.maxNodeTimeoutMs);
  const retry: ResolvedRetryPolicy = {
    maxAttempts: clampInt((node.retries ?? policy.maxRetries) + 1, 1, 1, options.config.maxRetriesCap + 1),
    backoffBaseMs: policy.backoffBaseMs,
    backoffCapMs: policy.backoffCapMs,
  };
  const synthetic: GraphNode = {
    id: node.id,
    kind: node.kind,
    name: node.name ?? node.id,
    params: params as never,
    inputs: [],
    optional: false,
    timeoutMs: null,
    retries: null,
    order,
  };
  const base: CompiledNode = {
    id: node.id,
    kind: node.kind,
    name: typeof node.name === 'string' && node.name.length > 0 ? node.name : node.id,
    params: sanitizeParams(params),
    optional: node.optional === true,
    timeoutMs,
    retry,
    outPorts: outPortsFor(synthetic),
    templatedParams: spec.params.filter((param) => param.templated === true).map((param) => param.name),
    order,
  };
  if (node.kind === 'branch') {
    return { ...base, predicate: compileExpression((params['expression'] as string) ?? 'false') };
  }
  if (node.kind === 'join') {
    return {
      ...base,
      joinPolicy: {
        policy: ((params['policy'] as string | undefined) ?? 'all') as CompiledJoinGroup['policy'],
        quorum: typeof params['quorum'] === 'number' ? params['quorum'] : null,
      },
    };
  }
  if (node.kind === 'parallel') return { ...base, parallelBranchIds: base.outPorts };
  return base;
}

function validateTriggerDrafts(draft: FlowDraft, options: CompileOptions): readonly FlowValidationIssue[] {
  const issues: FlowValidationIssue[] = [];
  if (draft.triggers.length > options.config.maxTriggersPerFlow) {
    issues.push({
      path: 'triggers',
      code: 'flows.bad_params',
      message: `Flow exceeds the ${options.config.maxTriggersPerFlow}-trigger limit.`,
      severity: 'error',
    });
  }
  draft.triggers.forEach((trigger, index) => {
    const path = `triggers.${index}`;
    switch (trigger.kind) {
      case 'manual':
        break;
      case 'cron': {
        try {
          parseCronExpression(trigger.expression);
        } catch (error) {
          issues.push({
            path: `${path}.expression`,
            code: 'flows.cron_invalid',
            message: error instanceof Error ? error.message : 'invalid expression',
            severity: 'error',
          });
        }
        if (trigger.jitterMs !== undefined && (trigger.jitterMs < 0 || trigger.jitterMs > options.config.maxJitterMs)) {
          issues.push({ path: `${path}.jitterMs`, code: 'flows.bad_params', message: `jitterMs must be within [0, ${options.config.maxJitterMs}].`, severity: 'error' });
        }
        break;
      }
      case 'interval':
        if (typeof trigger.everyMs !== 'number' || !Number.isInteger(trigger.everyMs) || trigger.everyMs < 1000) {
          issues.push({ path: `${path}.everyMs`, code: 'flows.bad_params', message: 'interval triggers need everyMs ≥ 1000 (integer).', severity: 'error' });
        }
        break;
      case 'event': {
        const issue = globIssue(trigger.pattern);
        if (issue !== null) issues.push({ path: `${path}.pattern`, code: 'flows.bad_params', message: issue, severity: 'error' });
        if (trigger.payloadFilter !== undefined) {
          const exprIssue = validateExpression(trigger.payloadFilter);
          if (exprIssue !== null) issues.push({ path: `${path}.payloadFilter`, code: 'flows.expression_invalid', message: exprIssue, severity: 'error' });
        }
        break;
      }
      case 'webhook':
        if (trigger.secretRef !== undefined && (typeof trigger.secretRef !== 'string' || !trigger.secretRef.startsWith('sec_'))) {
          issues.push({ path: `${path}.secretRef`, code: 'flows.bad_params', message: 'secretRef must be a vault ref (sec_…).', severity: 'error' });
        }
        break;
      case 'file-watch':
        if (typeof trigger.path !== 'string' || trigger.path.trim().length === 0) {
          issues.push({ path: `${path}.path`, code: 'flows.bad_params', message: 'file-watch triggers need a path.', severity: 'error' });
        }
        break;
    }
  });
  return issues;
}

const ACTION_CLASS_RANK: Readonly<Record<string, number>> = Object.freeze({
  read: 0,
  compute: 1,
  write: 2,
  network: 3,
  exec: 4,
  external_send: 5,
  spend: 6,
  destructive: 7,
  irreversible: 8,
  identity: 9,
});

/** Roll node kinds into the honest risk shape used by run surfaces. */
export function buildRiskRollup(nodes: readonly FlowNodeDraft[]): FlowRiskRollup {
  const graphNodes: readonly GraphNode[] = nodes.map((node, order) => ({
    id: node.id,
    kind: node.kind,
    name: node.name ?? node.id,
    params: (node.params ?? {}) as never,
    inputs: [],
    optional: false,
    timeoutMs: null,
    retries: null,
    order,
  }));
  const nodeCounts = kindHistogram(graphNodes);
  const externalKinds = [...EXTERNAL_NODE_KINDS].filter((kind) => (nodeCounts[kind] ?? 0) > 0);
  let maxRank = 0;
  let maxClass = 'read';
  for (const node of nodes) {
    const riskClass = NODE_KIND_SPECS[node.kind].riskClass;
    const rank = ACTION_CLASS_RANK[riskClass] ?? 0;
    if (rank > maxRank) {
      maxRank = rank;
      maxClass = riskClass;
    }
  }
  return {
    nodeCounts,
    externalKinds,
    maxRiskClass: maxClass as FlowRiskRollup['maxRiskClass'],
    touchesExternal: externalKinds.length > 0,
  };
}

function sanitizeParams(params: Record<string, unknown>): JsonObject {
  const out: JsonObject = {};
  for (const key of Object.keys(params).sort()) {
    const value = params[key];
    if (value === undefined) continue;
    out[key] = value as JsonValue;
  }
  return out;
}

function extractEgressHosts(graph: FlowGraph): readonly string[] {
  const hosts = new Set<string>();
  for (const node of graph.nodes.values()) {
    if (node.kind !== 'http-call') continue;
    const url = node.params['url'];
    if (typeof url !== 'string') continue;
    const match = /^[A-Za-z][A-Za-z0-9+.-]*:\/\/([^/?#]+)/.exec(url);
    const authority = match?.[1] ?? '';
    const hostPart = authority.includes('@') ? authority.slice(authority.lastIndexOf('@') + 1) : authority;
    if (hostPart.includes('{{') || hostPart.includes('=')) {
      hosts.add('*dynamic*');
      continue;
    }
    const bare = hostPart.replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
    if (bare.length > 0) hosts.add(bare.toLowerCase());
  }
  return [...hosts].sort();
}

/** Convert compile issues into a single engine-facing message. */
export function compileIssueMessage(issues: readonly FlowValidationIssue[]): string {
  return `Invalid flow draft: ${issues.map((item) => `${item.path}: ${item.message}`).join('; ')}`;
}

export type { CompiledFlowPlan };
