// Discrete-tick simulation engine. One run is fully determined by the
// scenario definition, seed, effective params and initial state. The tick loop
// has five fixed phases — events, flows, staged updates, halts, metrics — and
// every random draw comes from a seeded stream forked per event and flow.

import { compileExpression, evaluateExpression } from './expr';
import type { EvalScope, ExprAst } from './expr';
import { createRng } from './rng';
import { fin, mean, median, minMax, quantile, stddev, sum } from './stats';
import { SIM_LIMITS, SIM_EXPRESSION_VERSION, SIM_MODULE_VERSION, DEFAULT_RNG_KIND } from './types';
import type {
  AttrValue, EntitySpec, EventOccurrence, EventSpec, FlowSpec, HaltInfo,
  MetricKind, MetricPoint, MetricSpec, MetricStat, MetricSummary, RngKind,
  RunDiagnostics, RunOutcome, RunStatus, ScenarioDefinition, SimSeed, EntityStateSnapshot
} from './types';
import { scenarioHash } from './scenario';

interface CompiledAttr {
  readonly name: string;
  readonly min: number | null;
  readonly max: number | null;
  readonly initialAst: ExprAst | null;
  readonly initial: AttrValue;
}

interface CompiledEntity {
  readonly spec: EntitySpec;
  readonly attrs: readonly CompiledAttr[];
  readonly updates: readonly { readonly attr: string; readonly ast: ExprAst }[];
}

interface CompiledFlow {
  readonly spec: FlowSpec;
  readonly rateAst: ExprAst | null;
  readonly fixedRate: number;
  readonly capacityAst: ExprAst | null;
  readonly capacity: number;
  readonly efficiency: number;
  readonly jitterMu: number | null;
  readonly jitterSigma: number;
  readonly allowNegativeSource: boolean;
}

interface CompiledEvent {
  readonly spec: EventSpec;
  readonly targetEntity: string;
  readonly targetAttr: string;
  readonly effectAst: ExprAst;
  readonly rateAst: ExprAst | null;
  readonly magnitudeAst: ExprAst | null;
  readonly atTick: number | null;
  readonly everyAst: ExprAst | null;
  readonly maxPerTick: number;
}

interface CompiledMetric {
  readonly spec: MetricSpec;
  readonly kind: MetricKind;
  readonly stat: MetricStat;
  readonly rolling: number;
  readonly ast: ExprAst;
}

interface CompiledHalt {
  readonly id: string;
  readonly label: string;
  readonly ast: ExprAst;
}

export interface CompiledScenario {
  readonly definition: ScenarioDefinition;
  readonly entities: readonly CompiledEntity[];
  readonly flows: readonly CompiledFlow[];
  readonly events: readonly CompiledEvent[];
  readonly metrics: readonly CompiledMetric[];
  readonly halts: readonly CompiledHalt[];
  readonly ticks: number;
  readonly baseParams: Readonly<Record<string, number>>;
}

export function compileScenario(definition: ScenarioDefinition, tickLimit?: number): CompiledScenario {
  const cache = new Map<string, ExprAst>();
  const compile = (source: string): ExprAst => {
    const cached = cache.get(source);
    if (cached !== undefined) return cached;
    const ast = compileExpression(source, SIM_LIMITS.maxExpressionLength);
    cache.set(source, ast);
    return ast;
  };

  const entities: CompiledEntity[] = definition.entities.map((spec) => {
    const attrs: CompiledAttr[] = Object.entries(spec.attrs ?? {}).map(([name, attrSpec]) => {
      const kind = attrSpec.kind ?? 'number';
      const numeric = kind === 'number';
      let initial: AttrValue;
      if (kind === 'number') initial = typeof attrSpec.initial === 'number' ? attrSpec.initial : 0;
      else if (kind === 'boolean') initial = typeof attrSpec.initial === 'boolean' ? attrSpec.initial : false;
      else initial = typeof attrSpec.initial === 'string' ? attrSpec.initial : '';
      return {
        name,
        min: numeric && typeof attrSpec.min === 'number' ? attrSpec.min : null,
        max: numeric && typeof attrSpec.max === 'number' ? attrSpec.max : null,
        initial,
        initialAst: numeric && attrSpec.initialExpr !== undefined ? compile(String(attrSpec.initialExpr)) : null
      };
    });
    const updates = Object.entries(spec.update ?? {})
      .filter(([name]) => (spec.attrs?.[name]?.kind ?? 'number') === 'number')
      .map(([name, source]) => ({ attr: name, ast: compile(String(source)) }));
    return { spec, attrs, updates };
  });

  const isNumericAttr = (entityId: string, attrName: string): boolean => {
    const entity = definition.entities.find((item) => item.id === entityId);
    const spec = entity?.attrs?.[attrName];
    return spec !== undefined && (spec.kind ?? 'number') === 'number';
  };

  const flows: CompiledFlow[] = (definition.flows ?? []).map((spec) => {
    const efficiency = typeof spec.efficiency === 'number' && spec.efficiency > 0 && spec.efficiency <= 1 ? spec.efficiency : 1;
    const coefficient = typeof spec.jitter === 'number' && spec.jitter > 0 ? spec.jitter : 0;
    const sigma = Math.sqrt(Math.log(1 + coefficient * coefficient));
    return {
      spec,
      rateAst: spec.rateExpr !== undefined ? compile(String(spec.rateExpr)) : null,
      fixedRate: typeof spec.fixedRate === 'number' && Number.isFinite(spec.fixedRate) ? Math.max(0, spec.fixedRate) : 0,
      capacityAst: spec.capacityExpr !== undefined ? compile(String(spec.capacityExpr)) : null,
      capacity: typeof spec.capacity === 'number' && spec.capacity >= 0 ? spec.capacity : Number.POSITIVE_INFINITY,
      efficiency,
      jitterMu: coefficient > 0 ? -(sigma * sigma) / 2 : null,
      jitterSigma: sigma,
      allowNegativeSource: spec.allowNegativeSource === true
    };
  }).filter((flow) => isNumericAttr(flow.spec.from, flow.spec.sourceAttr) && isNumericAttr(flow.spec.to, flow.spec.sinkAttr));

  const events: CompiledEvent[] = (definition.events ?? []).map((spec) => {
    const dot = typeof spec.target === 'string' ? spec.target.indexOf('.') : -1;
    return {
      spec,
      targetEntity: dot > 0 ? spec.target.slice(0, dot) : '',
      targetAttr: dot > 0 ? spec.target.slice(dot + 1) : '',
      effectAst: compile(String(spec.effectExpr ?? '0')),
      rateAst: spec.rateExpr !== undefined ? compile(String(spec.rateExpr)) : null,
      magnitudeAst: spec.magnitudeExpr !== undefined ? compile(String(spec.magnitudeExpr)) : null,
      atTick: typeof spec.atTick === 'number' ? Math.floor(spec.atTick) : null,
      everyAst: spec.everyExpr !== undefined ? compile(String(spec.everyExpr)) : null,
      maxPerTick: typeof spec.maxPerTick === 'number' && spec.maxPerTick > 0 ? spec.maxPerTick : Number.POSITIVE_INFINITY
    };
  }).filter((event) => isNumericAttr(event.targetEntity, event.targetAttr));

  const metrics: CompiledMetric[] = (definition.metrics ?? []).map((spec) => {
    const kind: MetricKind = spec.kind ?? 'gauge';
    return {
      spec, kind,
      stat: spec.stat ?? (kind === 'cumulative' ? 'last' : 'mean'),
      rolling: typeof spec.rolling === 'number' && spec.rolling >= 2 ? Math.floor(spec.rolling) : 0,
      ast: compile(String(spec.expr))
    };
  });

  const halts: CompiledHalt[] = (definition.halts ?? []).map((spec) => ({
    id: spec.id, label: typeof spec.label === 'string' ? spec.label : spec.id, ast: compile(String(spec.expr))
  }));

  const bounded = Math.min(Math.max(1, Math.floor(definition.horizon.ticks)), SIM_LIMITS.maxTicks);
  const ticks = tickLimit !== undefined ? Math.max(1, Math.min(bounded, Math.floor(tickLimit))) : bounded;
  return { definition, entities, flows, events, metrics, halts, ticks, baseParams: { ...(definition.params ?? {}) } };
}

export interface EngineOptions {
  readonly seed: SimSeed;
  readonly effectiveParams?: Readonly<Record<string, number>>;
  readonly tickLimit?: number;
  readonly captureSeries?: boolean;
  readonly rngKind?: RngKind;
  readonly shouldCancel?: () => boolean;
  readonly onTick?: (tick: number, values: Readonly<Record<string, number>>) => void;
  readonly onProgress?: (fraction: number, label: string) => void;
  readonly yieldEvery?: number;
  readonly yielder?: () => Promise<void>;
  readonly now?: () => number;
  readonly runId?: string;
  readonly scenarioId?: string;
  readonly label?: string | null;
  readonly initialState?: EntityStateSnapshot;
}

interface Collector {
  readonly id: string;
  readonly kind: MetricKind;
  readonly stat: MetricStat;
  readonly values: number[];
  readonly rolling: number[];
  readonly series: MetricPoint[];
  readonly stride: number;
}

function finalizeCollector(collector: Collector): MetricSummary {
  const values = collector.values;
  const bounds = minMax(values);
  const rollingMean = collector.rolling.length > 0 && values.length >= Math.min(collector.rolling.length, values.length)
    ? mean(collector.rolling)
    : null;
  return {
    id: collector.id, kind: collector.kind, stat: collector.stat, count: values.length,
    mean: values.length > 0 ? mean(values) : 0,
    median: median(values), stddev: stddev(values),
    min: bounds.min, max: bounds.max,
    p5: quantile(values, 0.05), p50: quantile(values, 0.5), p95: quantile(values, 0.95),
    first: values.length > 0 ? values[0] : 0,
    last: values.length > 0 ? values[values.length - 1] : 0,
    integral: sum(values), rollingMean
  };
}

export async function runScenario(definition: ScenarioDefinition, options: EngineOptions): Promise<RunOutcome> {
  const compiled = compileScenario(definition, options.tickLimit);
  const params = options.effectiveParams ?? compiled.baseParams;
  const rngKind: RngKind = options.rngKind ?? DEFAULT_RNG_KIND;
  const rng = createRng(options.seed, rngKind);
  const eventStreams = new Map<string, ReturnType<typeof createRng>>();
  const flowStreams = new Map<string, ReturnType<typeof createRng>>();
  for (const event of compiled.events) eventStreams.set(event.spec.id, rng.fork(`event:${event.spec.id}`));
  for (const flow of compiled.flows) {
    if (flow.jitterMu !== null) flowStreams.set(flow.spec.id, rng.fork(`flow:${flow.spec.id}`));
  }

  const now = options.now ?? ((): number => 0);
  const startedAt = now();
  const captureSeries = options.captureSeries !== false;
  const stride = Math.max(1, Math.ceil(compiled.ticks / SIM_LIMITS.maxSeriesPoints));
  const yieldEvery = Math.max(1, options.yieldEvery ?? 32);
  const yielder = options.yielder ?? (async (): Promise<void> => { await Promise.resolve(); });

  const state: Record<string, Record<string, AttrValue>> = {};
  const warnings: string[] = [];
  const seenWarnings = new Set<string>();
  let numericWarnings = 0;
  const eventLog: EventOccurrence[] = [];
  const warningSink = (message: string): void => {
    numericWarnings++;
    if (!seenWarnings.has(message) && warnings.length < 10) {
      seenWarnings.add(message);
      warnings.push(message);
    }
  };

  const root: Record<string, unknown> = { t: 0, dt: 1, params };
  const scope = (): EvalScope => ({ root, params, onWarn: warningSink });
  const clamp = (value: number, min: number | null, max: number | null): number => {
    const finite = Number.isFinite(value) ? value : 0;
    if (min !== null && finite < min) return min;
    if (max !== null && finite > max) return max;
    return finite;
  };
  const findBounds = (entityId: string, attrName: string): { min: number | null; max: number | null } => {
    const entity = compiled.entities.find((item) => item.spec.id === entityId);
    const attr = entity?.attrs.find((item) => item.name === attrName);
    return { min: attr?.min ?? null, max: attr?.max ?? null };
  };

  for (const entity of compiled.entities) {
    const attrs: Record<string, AttrValue> = {};
    root[entity.spec.id] = attrs;
    state[entity.spec.id] = attrs;
    for (const attr of entity.attrs) {
      attrs[attr.name] = attr.initialAst !== null
        ? clamp(fin(evaluateExpression(attr.initialAst, scope())), attr.min, attr.max)
        : attr.initial;
    }
  }
  if (options.initialState !== undefined) {
    for (const [entityId, attrs] of Object.entries(options.initialState)) {
      const live = state[entityId];
      if (live === undefined) continue;
      for (const [attrName, value] of Object.entries(attrs)) {
        const compiledEntity = compiled.entities.find((item) => item.spec.id === entityId);
        const attr = compiledEntity?.attrs.find((item) => item.name === attrName);
        if (attr === undefined) continue;
        if (typeof value === 'number') live[attrName] = clamp(value, attr.min, attr.max);
        else if (typeof value === typeof attr.initial) live[attrName] = value;
      }
    }
  }

  const collectors = new Map<string, Collector>();
  for (const metric of compiled.metrics) {
    collectors.set(metric.spec.id, {
      id: metric.spec.id, kind: metric.kind, stat: metric.stat,
      values: [], rolling: [], series: [], stride: captureSeries ? stride : Number.POSITIVE_INFINITY
    });
  }

  let status: RunStatus = 'completed';
  let halt: HaltInfo | null = null;
  let failure: { code: string; message: string } | null = null;
  let ticksExecuted = 0;

  try {
    for (let tick = 1; tick <= compiled.ticks; tick++) {
      if (options.shouldCancel?.() === true) { status = 'cancelled'; break; }
      root.t = tick;

      for (const event of compiled.events) {
        const target = state[event.targetEntity];
        if (target === undefined) continue;
        let occurrences = 0;
        let totalDelta = 0;
        if (event.spec.kind === 'arrival' && event.rateAst !== null) {
          const lambda = Math.max(0, fin(evaluateExpression(event.rateAst, scope())));
          occurrences = Math.min(eventStreams.get(event.spec.id)?.poisson(lambda) ?? 0, event.maxPerTick);
        } else if (event.spec.kind === 'spike') {
          if (event.atTick !== tick) continue;
          occurrences = 1;
        } else if (event.spec.kind === 'schedule' && event.everyAst !== null) {
          const every = fin(evaluateExpression(event.everyAst, scope()));
          const interval = Math.max(1, Math.ceil(every));
          if (tick % interval !== 0) continue;
          occurrences = 1;
        } else {
          continue;
        }
        for (let i = 0; i < occurrences; i++) {
          root.count = occurrences;
          root.occurrence = i;
          const perOccurrence = event.spec.kind === 'spike' && event.magnitudeAst !== null
            ? fin(evaluateExpression(event.magnitudeAst, scope()))
            : fin(evaluateExpression(event.effectAst, scope()));
          delete root.count;
          delete root.occurrence;
          totalDelta += perOccurrence;
        }
        if (occurrences === 0 && totalDelta === 0) continue;
        const bounds = findBounds(event.targetEntity, event.targetAttr);
        const current = target[event.targetAttr];
        const base = typeof current === 'number' ? current : 0;
        target[event.targetAttr] = clamp(base + totalDelta, bounds.min, bounds.max);
        if (eventLog.length < SIM_LIMITS.maxEventLogEntries) {
          eventLog.push({ eventId: event.spec.id, tick, count: occurrences, delta: fin(totalDelta) });
        }
      }

      for (const flow of compiled.flows) {
        const source = state[flow.spec.from];
        const sink = state[flow.spec.to];
        if (source === undefined || sink === undefined) continue;
        let desired = flow.rateAst !== null ? fin(evaluateExpression(flow.rateAst, scope())) : flow.fixedRate;
        if (desired < 0) desired = 0;
        if (flow.jitterMu !== null) {
          const stream = flowStreams.get(flow.spec.id);
          if (stream !== undefined) {
            desired *= stream.lognormal(flow.jitterMu, flow.jitterSigma);
            if (!Number.isFinite(desired) || desired < 0) desired = 0;
          }
        }
        const rawCapacity = flow.capacityAst !== null ? fin(evaluateExpression(flow.capacityAst, scope())) : flow.capacity;
        const capacity = Number.isFinite(rawCapacity) && rawCapacity >= 0 ? rawCapacity : Number.POSITIVE_INFINITY;
        const rawSource = typeof source[flow.spec.sourceAttr] === 'number' ? source[flow.spec.sourceAttr] as number : 0;
        const available = flow.allowNegativeSource ? Number.POSITIVE_INFINITY : Math.max(0, rawSource);
        const transferred = Math.min(desired, available, capacity);
        const sourceBounds = findBounds(flow.spec.from, flow.spec.sourceAttr);
        const sinkBounds = findBounds(flow.spec.to, flow.spec.sinkAttr);
        source[flow.spec.sourceAttr] = clamp(
          rawSource - transferred,
          flow.allowNegativeSource ? sourceBounds.min : Math.max(sourceBounds.min ?? 0, 0),
          sourceBounds.max
        );
        const rawSink = typeof sink[flow.spec.sinkAttr] === 'number' ? sink[flow.spec.sinkAttr] as number : 0;
        sink[flow.spec.sinkAttr] = clamp(rawSink + transferred * flow.efficiency, sinkBounds.min, sinkBounds.max);
      }

      const staged: { target: Record<string, AttrValue>; attr: string; value: number; min: number | null; max: number | null }[] = [];
      for (const entity of compiled.entities) {
        for (const update of entity.updates) {
          const bounds = findBounds(entity.spec.id, update.attr);
          staged.push({
            target: state[entity.spec.id], attr: update.attr,
            value: fin(evaluateExpression(update.ast, scope())),
            min: bounds.min, max: bounds.max
          });
        }
      }
      for (const item of staged) item.target[item.attr] = clamp(item.value, item.min, item.max);

      for (const condition of compiled.halts) {
        if (fin(evaluateExpression(condition.ast, scope())) !== 0) {
          halt = { haltId: condition.id, tick, label: condition.label };
          break;
        }
      }

      const values: Record<string, number> = {};
      for (const metric of compiled.metrics) {
        const value = fin(evaluateExpression(metric.ast, scope()));
        values[metric.spec.id] = value;
        const collector = collectors.get(metric.spec.id);
        if (collector !== undefined) {
          collector.values.push(value);
          if (collector.rolling.length > 0 || metric.rolling > 0) {
            if (metric.rolling > 0) {
              collector.rolling.push(value);
              if (collector.rolling.length > metric.rolling) collector.rolling.shift();
            }
          }
          if (collector.stride <= 1 || tick % collector.stride === 0 || tick === 1) {
            collector.series.push({ tick, value });
          }
        }
      }
      options.onTick?.(tick, values);
      ticksExecuted = tick;

      if (halt !== null) { status = 'halted'; break; }
      if (tick % yieldEvery === 0) {
        options.onProgress?.(tick / compiled.ticks, `tick ${tick}/${compiled.ticks}`);
        await yielder();
        if (options.shouldCancel?.() === true) { status = 'cancelled'; break; }
      }
    }
  } catch (error) {
    status = 'failed';
    failure = { code: 'simulab.engine.expression', message: error instanceof Error ? error.message : String(error) };
  }

  const finishedAt = now();
  const metricSummaries: Record<string, MetricSummary> = {};
  const series: Record<string, readonly MetricPoint[]> = {};
  for (const [id, collector] of collectors) {
    metricSummaries[id] = finalizeCollector(collector);
    if (captureSeries) series[id] = [...collector.series];
  }
  const diagnostics: RunDiagnostics = { numericWarnings, warnings: [...warnings] };
  const snapshot: EntityStateSnapshot = Object.fromEntries(
    Object.entries(state).map(([entityId, attrs]) => [entityId, { ...attrs }])
  );

  return {
    runId: options.runId ?? '', scenarioId: options.scenarioId ?? '', seed: options.seed,
    status, halt, ticksExecuted, metrics: metricSummaries, series, finalState: snapshot,
    events: [...eventLog], diagnostics,
    manifest: {
      moduleVersion: SIM_MODULE_VERSION, expressionVersion: SIM_EXPRESSION_VERSION,
      scenarioHash: scenarioHash(definition), seed: options.seed, params: { ...params },
      ticks: compiled.ticks, rngKind, label: options.label ?? null
    },
    startedAt, finishedAt, durationMs: Math.max(0, finishedAt - startedAt), error: failure
  };
}
