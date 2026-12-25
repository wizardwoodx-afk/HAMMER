// Scenario authoring surface: collect-all validation, stable content hashing,
// canonical expression scopes, and objective resolution. Expression syntax is
// checked here so defects surface when a scenario is defined, not mid-run.

import { collectIdentifiers, compileExpression, evaluateExpression } from './expr';
import type { EvalScope, ExprAst } from './expr';
import { fnv1a32 } from './rng';
import { SIM_LIMITS } from './types';
import type {
  AttrKind, AttrValue, EntitySpec, EventSpec, FlowSpec, HaltSpec, MetricKind,
  MetricSpec, MetricStat, PolicyVariant, ScenarioDefinition, ValidationIssue, ValidationResult
} from './types';

const IDENTIFIER_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const RESERVED = new Set(['t', 'dt', 'params', 'metrics', 'count', 'occurrence', 'objective', 'seed', 'ticks', 'status', 'true', 'false', 'if']);
const ATTR_KINDS: readonly AttrKind[] = Object.freeze(['number', 'boolean', 'string']);
const STATS: readonly MetricStat[] = Object.freeze(['mean', 'last', 'first', 'median', 'min', 'max', 'p95', 'integral']);

export function isIdentifierSafe(name: string): boolean {
  return name.length > 0 && name.length <= 64 && IDENTIFIER_RE.test(name) && !RESERVED.has(name);
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value !== null && typeof value === 'object') {
    const output: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      output[key] = canonicalize((value as Record<string, unknown>)[key]);
    }
    return output;
  }
  return value;
}

export function scenarioHash(definition: ScenarioDefinition): string {
  const json = JSON.stringify(canonicalize(definition));
  return `${fnv1a32(json).toString(16).padStart(8, '0')}${json.length.toString(16)}`;
}

function defaultInitial(kind: AttrKind): AttrValue {
  return kind === 'number' ? 0 : kind === 'boolean' ? false : '';
}

function checkExpression(
  source: string, path: string, scope: EvalScope, issues: ValidationIssue[], options: { truthyIsSuspicious?: boolean } = {}
): ExprAst | null {
  if (typeof source !== 'string' || source.trim().length === 0) {
    issues.push({ path, code: 'expr.empty', severity: 'error', message: 'expression is required' });
    return null;
  }
  let ast: ExprAst;
  try {
    ast = compileExpression(source, SIM_LIMITS.maxExpressionLength);
  } catch (error) {
    issues.push({ path, code: 'expr.syntax', severity: 'error', message: error instanceof Error ? error.message : String(error) });
    return null;
  }
  try {
    const value = evaluateExpression(ast, scope);
    if (!Number.isFinite(value)) {
      issues.push({ path, code: 'expr.nonfinite', severity: 'warning', message: 'expression evaluates to a non-finite value' });
    } else if (options.truthyIsSuspicious === true && value !== 0) {
      issues.push({ path, code: 'expr.immediate', severity: 'warning', message: 'expression is already truthy at tick 1' });
    }
  } catch (error) {
    issues.push({ path, code: 'expr.reference', severity: 'error', message: error instanceof Error ? error.message : String(error) });
  }
  return ast;
}

export function stateScope(
  definition: ScenarioDefinition,
  state: Readonly<Record<string, Readonly<Record<string, AttrValue>>>>,
  params: Readonly<Record<string, number>>,
  tick: number,
  extras: Readonly<Record<string, number>> = {}
): EvalScope {
  const root: Record<string, unknown> = { t: tick, dt: 1, params: { ...params }, ...extras };
  for (const entity of definition.entities) {
    const live = state[entity.id];
    const attrs: Record<string, AttrValue> = {};
    for (const [name, spec] of Object.entries(entity.attrs ?? {})) {
      const kind: AttrKind = spec.kind ?? 'number';
      attrs[name] = live !== undefined && live[name] !== undefined ? live[name] : (spec.initial ?? defaultInitial(kind));
    }
    root[entity.id] = attrs;
  }
  return { root, params };
}

export function finalScope(
  definition: ScenarioDefinition,
  state: Readonly<Record<string, Readonly<Record<string, AttrValue>>>>,
  params: Readonly<Record<string, number>>,
  metricSummaries: Readonly<Record<string, Readonly<Record<string, number>>>> = {}
): EvalScope {
  const root: Record<string, unknown> = { t: definition.horizon.ticks, dt: 1, params: { ...params }, metrics: {} };
  const metrics = root.metrics as Record<string, unknown>;
  const keys = ['count', 'mean', 'median', 'stddev', 'min', 'max', 'p5', 'p50', 'p95', 'first', 'last', 'integral', 'rollingMean'];
  for (const metric of definition.metrics ?? []) {
    const summary = metricSummaries[metric.id];
    const row: Record<string, number> = {};
    for (const key of keys) row[key] = summary?.[key] ?? 0;
    metrics[metric.id] = row;
  }
  for (const entity of definition.entities) root[entity.id] = { ...(state[entity.id] ?? {}) };
  return { root, params };
}

export interface ObjectiveBinding {
  readonly metricId: string;
  readonly stat: MetricStat;
  readonly kind: MetricKind;
  readonly direction: 'maximize' | 'minimize';
}

export function resolveObjective(definition: ScenarioDefinition, metricId?: string): ObjectiveBinding | null {
  const metrics = definition.metrics ?? [];
  const chosen = metricId === undefined
    ? metrics.find((metric) => metric.objective !== undefined) ?? metrics[0]
    : metrics.find((metric) => metric.id === metricId);
  if (chosen === undefined) return null;
  const kind: MetricKind = chosen.kind ?? 'gauge';
  return {
    metricId: chosen.id,
    stat: chosen.stat ?? (kind === 'cumulative' ? 'last' : 'mean'),
    kind,
    direction: chosen.objective ?? 'maximize'
  };
}

export function validateScenarioDefinition(value: unknown): ValidationResult {
  const issues: ValidationIssue[] = [];
  const push = (path: string, code: string, message: string): void => {
    issues.push({ path, code, severity: 'error', message });
  };

  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return { ok: false, issues: [{ path: '$', code: 'schema.type', severity: 'error', message: 'scenario definition must be an object' }] };
  }
  const definition = value as ScenarioDefinition;

  if (typeof definition.name !== 'string' || definition.name.trim().length === 0) push('$.name', 'name.required', 'scenario name is required');
  else if (definition.name.length > 200) push('$.name', 'name.length', 'name exceeds 200 characters');
  if (definition.seed !== undefined && (typeof definition.seed !== 'number' || !Number.isFinite(definition.seed))) {
    push('$.seed', 'seed.type', 'seed must be a finite number');
  }

  const horizon = definition.horizon;
  if (horizon === undefined || horizon === null || typeof horizon !== 'object') {
    push('$.horizon', 'horizon.required', 'horizon is required');
  } else {
    if (typeof horizon.ticks !== 'number' || !Number.isInteger(horizon.ticks) || horizon.ticks < 1) {
      push('$.horizon.ticks', 'horizon.ticks', 'horizon.ticks must be a positive integer');
    } else if (horizon.ticks > SIM_LIMITS.maxTicks) {
      push('$.horizon.ticks', 'horizon.ticks.cap', `horizon.ticks exceeds the ${SIM_LIMITS.maxTicks} cap`);
    }
  }

  const params = definition.params ?? {};
  for (const [name, paramValue] of Object.entries(params)) {
    if (!isIdentifierSafe(name)) push(`$.params.${name}`, 'params.ident', 'param names must be identifier-safe');
    else if (typeof paramValue !== 'number' || !Number.isFinite(paramValue)) push(`$.params.${name}`, 'params.type', 'param values must be finite numbers');
  }

  const entities: readonly EntitySpec[] = Array.isArray(definition.entities) ? definition.entities : [];
  if (entities.length === 0) push('$.entities', 'entities.required', 'at least one entity is required');
  if (entities.length > SIM_LIMITS.maxEntities) push('$.entities', 'entities.cap', 'too many entities');
  const entityIds = new Set<string>();
  const numericAttrOf = (entityId: string, attrName: string): boolean => {
    const entity = entities.find((item) => item.id === entityId);
    const spec = entity?.attrs?.[attrName];
    return spec !== undefined && (spec.kind ?? 'number') === 'number';
  };

  entities.forEach((entity, index) => {
    const path = `$.entities[${index}]`;
    if (entity === null || typeof entity !== 'object') { push(path, 'entity.type', 'entity must be an object'); return; }
    if (typeof entity.id !== 'string' || !isIdentifierSafe(entity.id)) push(`${path}.id`, 'entity.ident', 'entity ids must be identifier-safe');
    else if (entityIds.has(entity.id)) push(`${path}.id`, 'entity.duplicate', `duplicate entity id "${entity.id}"`);
    else {
      entityIds.add(entity.id);
      if (entity.id in params) push(`${path}.id`, 'entity.param_collision', `entity id "${entity.id}" collides with a param`);
    }
    const attrs = entity.attrs ?? {};
    if (Object.keys(attrs).length === 0) push(`${path}.attrs`, 'entity.attrs', 'entity requires at least one attribute');
    const numericAttrs = new Set<string>();
    for (const [name, spec] of Object.entries(attrs)) {
      const attrPath = `${path}.attrs.${name}`;
      if (!isIdentifierSafe(name)) { push(attrPath, 'attr.ident', 'attribute names must be identifier-safe'); continue; }
      if (spec === null || typeof spec !== 'object') { push(attrPath, 'attr.spec', 'attribute spec must be an object'); continue; }
      const kind: AttrKind = spec.kind ?? 'number';
      if (!ATTR_KINDS.includes(kind)) { push(`${attrPath}.kind`, 'attr.kind', 'unknown attribute kind'); continue; }
      if (kind === 'number') numericAttrs.add(name);
      if (spec.initial !== undefined) {
        const matches = kind === 'number' ? typeof spec.initial === 'number' && Number.isFinite(spec.initial)
          : kind === 'boolean' ? typeof spec.initial === 'boolean' : typeof spec.initial === 'string';
        if (!matches) push(`${attrPath}.initial`, 'attr.initial_type', `initial value does not match kind "${kind}"`);
      }
      if (spec.initialExpr !== undefined) {
        if (kind !== 'number') push(`${attrPath}.initialExpr`, 'attr.initial_expr_kind', 'initialExpr is only valid for number attributes');
        else checkExpression(String(spec.initialExpr), `${attrPath}.initialExpr`, stateScope(definition, {}, params, 0), issues);
      }
      if (spec.min !== undefined && spec.max !== undefined && spec.min > spec.max) push(attrPath, 'attr.bounds', 'attr min must be <= max');
    }
    for (const [name, expression] of Object.entries(entity.update ?? {})) {
      const updatePath = `${path}.update.${name}`;
      if (!numericAttrs.has(name)) { push(updatePath, 'update.target', `update targets "${name}" which is not a numeric attribute`); continue; }
      checkExpression(String(expression), updatePath, stateScope(definition, {}, params, 1), issues);
    }
  });

  const flows: readonly FlowSpec[] = Array.isArray(definition.flows) ? definition.flows : [];
  if (flows.length > SIM_LIMITS.maxFlows) push('$.flows', 'flows.cap', 'too many flows');
  const flowIds = new Set<string>();
  flows.forEach((flow, index) => {
    const path = `$.flows[${index}]`;
    if (flow === null || typeof flow !== 'object') { push(path, 'flow.type', 'flow must be an object'); return; }
    if (typeof flow.id !== 'string' || !isIdentifierSafe(flow.id)) push(`${path}.id`, 'flow.ident', 'flow ids must be identifier-safe');
    else if (flowIds.has(flow.id)) push(`${path}.id`, 'flow.duplicate', `duplicate flow id "${flow.id}"`);
    else flowIds.add(flow.id);
    if (flow.from === flow.to && flow.sourceAttr === flow.sinkAttr) push(path, 'flow.self', 'flow endpoints must differ');
    if (!entityIds.has(flow.from ?? '') || !numericAttrOf(flow.from, flow.sourceAttr)) push(`${path}.sourceAttr`, 'flow.attr', 'source endpoint/attribute is invalid');
    if (!entityIds.has(flow.to ?? '') || !numericAttrOf(flow.to, flow.sinkAttr)) push(`${path}.sinkAttr`, 'flow.attr', 'sink endpoint/attribute is invalid');
    if (flow.rateExpr !== undefined) checkExpression(String(flow.rateExpr), `${path}.rateExpr`, stateScope(definition, {}, params, 1), issues);
    else if (typeof flow.fixedRate !== 'number' || !Number.isFinite(flow.fixedRate) || flow.fixedRate < 0) push(`${path}.fixedRate`, 'flow.rate', 'flow requires rateExpr or non-negative fixedRate');
    if (flow.efficiency !== undefined && (typeof flow.efficiency !== 'number' || flow.efficiency <= 0 || flow.efficiency > 1)) {
      push(`${path}.efficiency`, 'flow.efficiency', 'efficiency must be in (0, 1]');
    }
    if (flow.jitter !== undefined && (typeof flow.jitter !== 'number' || flow.jitter < 0 || flow.jitter > 2)) {
      push(`${path}.jitter`, 'flow.jitter', 'jitter must be in [0, 2]');
    }
  });

  const events: readonly EventSpec[] = Array.isArray(definition.events) ? definition.events : [];
  if (events.length > SIM_LIMITS.maxEvents) push('$.events', 'events.cap', 'too many events');
  events.forEach((event, index) => {
    const path = `$.events[${index}]`;
    if (event === null || typeof event !== 'object') { push(path, 'event.type', 'event must be an object'); return; }
    const target = typeof event.target === 'string' ? event.target : '';
    const dot = target.indexOf('.');
    if (dot <= 0 || !numericAttrOf(target.slice(0, dot), target.slice(dot + 1))) {
      push(`${path}.target`, 'event.target', 'target must be an existing entityId.numericAttr');
    }
    if (event.kind === 'arrival' && event.rateExpr === undefined) push(`${path}.rateExpr`, 'event.rate', 'arrival events require rateExpr');
    if (event.kind === 'spike' && (typeof event.atTick !== 'number' || !Number.isInteger(event.atTick) || event.atTick < 1)) {
      push(`${path}.atTick`, 'event.at_tick', 'spike events require a positive integer atTick');
    }
    if (event.kind === 'schedule' && event.everyExpr === undefined) push(`${path}.everyExpr`, 'event.every', 'schedule events require everyExpr');
    if (!['arrival', 'spike', 'schedule'].includes(event.kind)) push(`${path}.kind`, 'event.kind', 'event kind must be arrival|spike|schedule');
    const extras = { count: 1, occurrence: 0 };
    checkExpression(String(event.effectExpr ?? ''), `${path}.effectExpr`, stateScope(definition, {}, params, 1, extras), issues);
    if (event.rateExpr !== undefined) checkExpression(String(event.rateExpr), `${path}.rateExpr`, stateScope(definition, {}, params, 1), issues);
    if (event.everyExpr !== undefined) checkExpression(String(event.everyExpr), `${path}.everyExpr`, stateScope(definition, {}, params, 1), issues);
  });

  const metrics: readonly MetricSpec[] = Array.isArray(definition.metrics) ? definition.metrics : [];
  if (metrics.length > SIM_LIMITS.maxMetrics) push('$.metrics', 'metrics.cap', 'too many metrics');
  const metricIds = new Set<string>();
  metrics.forEach((metric, index) => {
    const path = `$.metrics[${index}]`;
    if (metric === null || typeof metric !== 'object') { push(path, 'metric.type', 'metric must be an object'); return; }
    if (typeof metric.id !== 'string' || !isIdentifierSafe(metric.id)) push(`${path}.id`, 'metric.ident', 'metric ids must be identifier-safe');
    else if (metricIds.has(metric.id)) push(`${path}.id`, 'metric.duplicate', `duplicate metric id "${metric.id}"`);
    else metricIds.add(metric.id);
    checkExpression(String(metric.expr ?? ''), `${path}.expr`, stateScope(definition, {}, params, 1), issues);
    if (metric.kind !== undefined && metric.kind !== 'gauge' && metric.kind !== 'cumulative') push(`${path}.kind`, 'metric.kind', 'metric kind must be gauge|cumulative');
    if (metric.stat !== undefined && !STATS.includes(metric.stat)) push(`${path}.stat`, 'metric.stat', 'unknown reduction stat');
  });

  const halts: readonly HaltSpec[] = Array.isArray(definition.halts) ? definition.halts : [];
  halts.forEach((halt, index) => {
    if (halt === null || typeof halt !== 'object') { push(`$.halts[${index}]`, 'halt.type', 'halt must be an object'); return; }
    checkExpression(String(halt.expr ?? ''), `$.halts[${index}].expr`, stateScope(definition, {}, params, 1), issues, { truthyIsSuspicious: true });
  });

  const policies: readonly PolicyVariant[] = Array.isArray(definition.policies) ? definition.policies : [];
  if (policies.length > SIM_LIMITS.maxPolicyVariants) push('$.policies', 'policies.cap', 'too many policy variants');
  const policyIds = new Set<string>();
  policies.forEach((variant, index) => {
    const path = `$.policies[${index}]`;
    if (variant === null || typeof variant !== 'object') { push(path, 'policy.type', 'policy variant must be an object'); return; }
    if (typeof variant.id !== 'string' || variant.id.length === 0) push(`${path}.id`, 'policy.id', 'variant id is required');
    else if (policyIds.has(variant.id)) push(`${path}.id`, 'policy.duplicate', `duplicate variant id "${variant.id}"`);
    else policyIds.add(variant.id);
    for (const [name, value] of Object.entries(variant.overlay ?? {})) {
      if (!isIdentifierSafe(name) || typeof value !== 'number' || !Number.isFinite(value)) {
        push(`${path}.overlay.${name}`, 'policy.overlay', 'overlay keys must be identifier-safe with numeric values');
      }
    }
    for (const constraint of variant.constraints ?? []) {
      const ast = checkExpression(String(constraint), `${path}.constraints`, stateScope(definition, {}, params, 1), issues);
      if (ast !== null && collectIdentifiers(ast).length === 0) {
        issues.push({ path: `${path}.constraints`, code: 'policy.constant', severity: 'warning', message: 'constraint is a constant expression' });
      }
    }
  });

  return { ok: issues.every((issue) => issue.severity !== 'error'), issues };
}
