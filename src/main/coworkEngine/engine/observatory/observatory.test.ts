import { describe, expect, it } from "vitest";
import {
  advanceAlertState,
  buildFlamegraphLayers,
  buildFoldedStacks,
  buildSpanTree,
  computeBurnRate,
  computeErrorBudget,
  continueFromHeader,
  createMetricWindowStore,
  createSamplingStore,
  createSilenceStore,
  createSloStores,
  evaluateMultiWindow,
  foldedToText,
  isSampledFlag,
  MetricsRollupEngine,
  parseTraceParent,
  parseTraceState,
  QuantileSketch,
  resolveObservatoryConfig,
  SamplerEngine,
  selfTimeMs,
  SilenceBook,
  silenceMatches,
  SloEngine,
  withSampledFlag,
  type SpanRecord,
  type SloEvaluation,
  type SloStateRecord,
  type TraceRecord,
} from "./index";

const TRACE_ID = "0af7651916cd43dd8448eb211c80319c";
const PARENT_ID = "b7ad6b7169203331";
const SPAN_ID = "1111222233334444";

function traceParent(sampled = true): string {
  return `00-${TRACE_ID}-${PARENT_ID}-${sampled ? "01" : "00"}`;
}

function span(overrides: Partial<SpanRecord> = {}): SpanRecord {
  return {
    spanId: "s1",
    traceId: TRACE_ID,
    parentSpanId: null,
    name: "root",
    kind: "internal",
    status: "ok",
    statusCode: null,
    startedAt: 0,
    endedAt: 100,
    durationMs: 100,
    attributes: {},
    events: [],
    createdAt: 0,
    ...overrides,
  };
}

function trace(overrides: Partial<TraceRecord> = {}): TraceRecord {
  return {
    traceId: TRACE_ID,
    name: "test",
    rootSpanId: "s1",
    status: "ok",
    startedAt: 0,
    endedAt: 100,
    durationMs: 100,
    spanCount: 1,
    errorCount: 0,
    attributes: {},
    endState: "completed",
    ...overrides,
  };
}

function evaluation(overrides: Partial<SloEvaluation> = {}): SloEvaluation {
  return {
    objectiveId: "o1",
    at: 1_000,
    totalEvents: 100,
    badEvents: 0,
    budgetTotal: 1,
    budgetUsed: 0,
    budgetRemainingFraction: 1,
    budgetConsumedFraction: 0,
    burnWindows: [],
    errorBudgetExhausted: false,
    ...overrides,
  };
}

function state(overrides: Partial<SloStateRecord> = {}): SloStateRecord {
  return {
    objectiveId: "o1",
    state: "healthy",
    since: 0,
    lastEvalAt: null,
    lastEval: null,
    breachTicks: 0,
    recoveryTicks: 0,
    mutedState: null,
    acknowledgedBy: null,
    acknowledgedAt: null,
    ...overrides,
  };
}

const sloConfig = {
  armingMs: 100,
  breachMs: 200,
  recoveryMs: 10,
  ackTtlMs: 500,
  recoveryFactor: 0.5,
  tickMs: 10,
};

describe("W3C traceparent continuation", () => {
  it("parses a valid version-00 header", () => {
    const parsed = parseTraceParent(traceParent());
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.context.traceId).toBe(TRACE_ID);
      expect(parsed.context.parentId).toBe(PARENT_ID);
      expect(parsed.context.flags).toBe("01");
    }
  });

  it("rejects all-zero ids, bad versions and whitespace", () => {
    expect(parseTraceParent(traceParent()).ok).toBe(true);
    expect(parseTraceParent(`00-${"0".repeat(32)}-${PARENT_ID}-01`).ok).toBe(false);
    expect(parseTraceParent(`ff-${TRACE_ID}-${PARENT_ID}-01`).ok).toBe(false);
    expect(parseTraceParent(`00 ${TRACE_ID}-${PARENT_ID}-01`).ok).toBe(false);
    expect(parseTraceParent("").ok).toBe(false);
  });

  it("continues an upstream context with the local span as parent", () => {
    const continued = continueFromHeader(traceParent(false), SPAN_ID, true);
    expect(continued).not.toBeNull();
    expect(continued?.traceId).toBe(TRACE_ID);
    expect(continued?.parentId).toBe(SPAN_ID);
    expect(continued?.flags).toBe("01");
    expect(continued?.version).toBe("00");
  });

  it("returns null for an invalid header so callers start a fresh root", () => {
    expect(continueFromHeader("not-a-header", SPAN_ID, true)).toBeNull();
  });

  it("toggles only the sampled bit and preserves other flag bits", () => {
    expect(isSampledFlag("03")).toBe(true);
    expect(isSampledFlag("02")).toBe(false);
    expect(withSampledFlag("03", false)).toBe("02");
    expect(withSampledFlag("02", true)).toBe("03");
  });

  it("parses and validates tracestate members", () => {
    const parsed = parseTraceState("congo=t61rcWkgMzE,rojo=00f067aa0ba902b7");
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.entries.map((entry) => entry.key)).toEqual(["congo", "rojo"]);
    expect(parseTraceState("BadKey=value").ok).toBe(false);
  });
});

describe("sampling decisions", () => {
  function sampler(
    strategy: "always" | "never" | "probabilistic" | "rate_limited",
    overrides: { ratio?: number; ratePerSecond?: number } = {},
  ) {
    let now = 0;
    let id = 0;
    const store = createSamplingStore();
    const config = resolveObservatoryConfig({ sampling: { strategy, ...overrides } });
    const engine = new SamplerEngine({
      now: () => now,
      newDecisionId: () => `d${++id}`,
      store,
      config: config.sampling,
    });
    return {
      engine,
      store,
      advance: (ms: number) => {
        now += ms;
      },
    };
  }

  it("always and never sample unconditionally", () => {
    expect(sampler("always").engine.headSample(TRACE_ID, false).sampled).toBe(true);
    expect(sampler("never").engine.headSample(TRACE_ID, false).sampled).toBe(false);
  });

  it("makes deterministic probabilistic decisions for one trace id", () => {
    const { engine } = sampler("probabilistic", { ratio: 0.5 });
    const first = engine.headSample(TRACE_ID, false);
    const second = engine.headSample(TRACE_ID, false);
    expect(second.sampled).toBe(first.sampled);
    expect(second.strategy).toBe("probabilistic");
  });

  it("force-samples regardless of strategy", () => {
    const decision = sampler("never").engine.headSample(TRACE_ID, true);
    expect(decision.sampled).toBe(true);
    expect(decision.strategy).toBe("forced");
  });

  it("rate-limits with a refillable bucket", () => {
    const { engine, advance } = sampler("rate_limited", { ratePerSecond: 2 });
    expect(engine.headSample("a", false).sampled).toBe(true);
    expect(engine.headSample("b", false).sampled).toBe(true);
    expect(engine.headSample("c", false).sampled).toBe(false);
    advance(1000);
    expect(engine.headSample("d", false).sampled).toBe(true);
  });

  it("tail-keeps error and slow traces, and applies the keep cap", () => {
    const now = 0;
    let id = 0;
    const store = createSamplingStore();
    const config = resolveObservatoryConfig({
      sampling: {
        strategy: "probabilistic",
        tail: { keepErrors: true, slowThresholdMs: 50, residualKeepRatio: 0, keepPerMinuteCap: 1 },
      },
    });
    const engine = new SamplerEngine({
      now: () => now,
      newDecisionId: () => `d${++id}`,
      store,
      config: config.sampling,
    });
    expect(engine.tailEvaluate(trace(), [span({ status: "error" })])).toBe("keep_forced");
    expect(engine.tailEvaluate(trace({ durationMs: 80 }), [span()])).toBe("keep_forced");
    expect(engine.tailEvaluate(trace({ traceId: "a".repeat(32), durationMs: 10 }), [span()])).toBe("drop");
  });

  it("records every decision in the store", () => {
    const { engine, store } = sampler("always");
    engine.headSample(TRACE_ID, false);
    expect(store.samplerDecisionStats().headSampled).toBe(1);
  });
});

describe("quantile sketch and rollup pyramid", () => {
  it("computes exact quantiles before compression", () => {
    const sketch = new QuantileSketch(32);
    for (const value of [1, 2, 3, 4, 5]) sketch.add(value);
    expect(sketch.quantile(0.5)).toBe(3);
    expect(sketch.quantile(0)).toBe(1);
    expect(sketch.quantile(1)).toBe(5);
    expect(sketch.isExact).toBe(true);
  });

  it("bounds memory and merges sketches", () => {
    const sketch = new QuantileSketch(16);
    for (let i = 0; i < 100; i++) sketch.add(i);
    expect(sketch.compressed).toBeGreaterThan(0);
    expect(sketch.size).toBe(100);
    const other = new QuantileSketch(16);
    other.add(1000);
    sketch.merge(other);
    expect(sketch.max).toBe(1000);
  });

  it("flushes samples into raw windows and queries p95", () => {
    const now = 0;
    const store = createMetricWindowStore();
    const engine = new MetricsRollupEngine({
      now: () => now,
      store,
      config: { maxBufferedSamples: 1000, maxSeries: 10, sketchCap: 64 },
    });
    for (const value of [10, 20, 30, 40]) engine.ingest({ name: "latency", labels: {}, value });
    expect(engine.bufferedCount()).toBe(4);
    engine.flush();
    const result = engine.query({ name: "latency", from: 0, to: 60_000, tier: "raw" });
    expect(result.buckets).toHaveLength(1);
    expect(result.buckets[0]?.count).toBe(4);
    expect(result.buckets[0]?.p95).toBeCloseTo(40, 0);
  });

  it("rejects invalid samples", () => {
    const engine = new MetricsRollupEngine({
      now: () => 0,
      store: createMetricWindowStore(),
      config: { maxBufferedSamples: 10, maxSeries: 2, sketchCap: 16 },
    });
    expect(engine.ingest({ name: "", labels: {}, value: 1 }).ok).toBe(false);
    expect(engine.ingest({ name: "x", labels: {}, value: Number.NaN }).ok).toBe(false);
  });

  it("downsamples raw windows into the 5m tier", () => {
    const now = 10 * 60_000;
    const store = createMetricWindowStore();
    const engine = new MetricsRollupEngine({
      now: () => now,
      store,
      config: { maxBufferedSamples: 1000, maxSeries: 10, sketchCap: 64 },
    });
    engine.ingest({ name: "x", labels: {}, value: 5, at: 1000 });
    engine.flush();
    const report = engine.downsample();
    expect(report.rawTo5m).toBeGreaterThan(0);
    expect(store.countWindowsByTier()["5m"]).toBeGreaterThan(0);
  });
});

describe("flamegraph projections", () => {
  it("computes self time using the child interval union", () => {
    const root = span({ spanId: "r", startedAt: 0, endedAt: 100, durationMs: 100 });
    const a = span({ spanId: "a", parentSpanId: "r", startedAt: 10, endedAt: 60, durationMs: 50 });
    const b = span({ spanId: "b", parentSpanId: "r", startedAt: 20, endedAt: 70, durationMs: 50 });
    // Union of [10,60] and [20,70] is [10,70] = 60ms; a plain sum would
    // double-count the overlap and report 0ms of self time.
    expect(selfTimeMs(root, [a, b])).toBe(40);
    const tree = buildSpanTree([root, a, b]);
    expect(tree).toHaveLength(1);
    expect(tree[0]?.children).toHaveLength(2);
  });

  it("produces normalized JSON layers and folded stacks", () => {
    const root = span({ spanId: "r", startedAt: 0, endedAt: 100, durationMs: 100 });
    const child = span({ spanId: "c", name: "child", parentSpanId: "r", startedAt: 10, endedAt: 40, durationMs: 30 });
    const layers = buildFlamegraphLayers(TRACE_ID, [root, child], { groupSiblings: false });
    expect(layers.layers[0]?.nodes[0]?.width).toBeCloseTo(1);
    expect(layers.layers[1]?.nodes[0]?.name).toBe("child");
    const folded = buildFoldedStacks(TRACE_ID, [root, child]);
    expect(folded.lines.some((line) => line.stack === "root;child")).toBe(true);
    expect(foldedToText(folded)).toContain("root;child");
  });
});

describe("burn-rate math and alert state machine", () => {
  it("computes an error budget and burn rate", () => {
    const budget = computeErrorBudget({ target: 0.99, totalEvents: 1000, badEvents: 20 });
    expect(budget.budgetTotal).toBeCloseTo(10);
    expect(budget.consumedFraction).toBeCloseTo(2);
    expect(budget.exhausted).toBe(true);
    const burn = computeBurnRate({ target: 0.99, totalEvents: 100, badEvents: 2 });
    expect(burn.burnRate).toBeCloseTo(2);
  });

  it("requires all windows to breach and all to recover", () => {
    const verdict = evaluateMultiWindow(
      0.99,
      [
        { windowMs: 60_000, factor: 10, totalEvents: 100, badEvents: 20 },
        { windowMs: 300_000, factor: 5, totalEvents: 100, badEvents: 10 },
      ],
      0.5,
    );
    expect(verdict.multiWindowBreach).toBe(true);
    expect(verdict.recovered).toBe(false);
    const calm = evaluateMultiWindow(
      0.99,
      [
        { windowMs: 60_000, factor: 10, totalEvents: 100, badEvents: 0 },
        { windowMs: 300_000, factor: 5, totalEvents: 100, badEvents: 0 },
      ],
      0.5,
    );
    expect(calm.recovered).toBe(true);
  });

  it("advances healthy -> arming -> breaching -> breached", () => {
    const breach = { multiWindowBreach: true, recovered: false };
    const calm = { multiWindowBreach: false, recovered: true };
    let current = advanceAlertState(state(), breach, evaluation(), sloConfig, 0).state;
    expect(current.state).toBe("arming");
    current = advanceAlertState(current, breach, evaluation({ at: 200 }), sloConfig, 200).state;
    expect(current.state).toBe("breaching");
    current = advanceAlertState(
      current,
      breach,
      evaluation({ at: 500, errorBudgetExhausted: true }),
      sloConfig,
      500,
    ).state;
    expect(current.state).toBe("breached");
    current = advanceAlertState(current, calm, evaluation({ at: 600 }), sloConfig, 600).state;
    expect(current.state).toBe("breached");
    current = advanceAlertState(current, calm, evaluation({ at: 610 }), sloConfig, 610).state;
    expect(current.state).toBe("healthy");
  });

  it("acknowledges a firing objective and expires back to its muted state", () => {
    const stores = createSloStores();
    stores.states.upsertState(state({ state: "breached", since: 0 }));
    stores.objectives.insertObjective({
      id: "o1",
      name: "latency",
      kind: "latency_ms",
      metric: { name: "latency" },
      totalMetric: null,
      threshold: 500,
      comparison: "gte",
      target: 0.99,
      windowMs: 1000,
      burnAlerts: [{ windowMs: 100, factor: 10 }],
      enabled: true,
      createdAt: 0,
      updatedAt: 0,
    });
    let now = 100;
    const engine = new SloEngine({
      now: () => now,
      newObjectiveId: () => "new",
      objectiveStore: stores.objectives,
      stateStore: stores.states,
      dataSource: () => ({ totalEvents: 100, badEvents: 20, bucketCount: 1 }),
      config: sloConfig,
    });
    const ack = engine.acknowledge("o1", "ops");
    expect(ack.ok).toBe(true);
    expect(engine.stateOf("o1")?.state).toBe("acknowledged");
    now = 700;
    engine.evaluate(now);
    expect(engine.stateOf("o1")?.state).toBe("breached");
  });

  it("emits transitions from the state machine", () => {
    const transitions: string[] = [];
    const stores = createSloStores();
    const objective = {
      id: "o1",
      name: "errors",
      kind: "error_ratio" as const,
      metric: { name: "errors" },
      totalMetric: { name: "requests" },
      threshold: 0,
      comparison: "gte" as const,
      target: 0.99,
      windowMs: 1000,
      burnAlerts: [{ windowMs: 100, factor: 10 }],
      enabled: true,
      createdAt: 0,
      updatedAt: 0,
    };
    stores.objectives.insertObjective(objective);
    stores.states.upsertState(state());
    const now = 0;
    const engine = new SloEngine({
      now: () => now,
      newObjectiveId: () => "n",
      objectiveStore: stores.objectives,
      stateStore: stores.states,
      dataSource: () => ({ totalEvents: 100, badEvents: 50, bucketCount: 1 }),
      config: sloConfig,
      onTransition: (transition) => transitions.push(transition.toState),
    });
    engine.evaluate(0);
    expect(transitions).toEqual(["arming"]);
  });
});

describe("silence rules", () => {
  function book() {
    let now = 1000;
    let id = 0;
    const store = createSilenceStore();
    return {
      store,
      book: new SilenceBook({
        now: () => now,
        newSilenceId: () => `sil-${++id}`,
        store,
      }),
      advance: (ms: number) => {
        now += ms;
      },
    };
  }

  it("matches global, objective, rule and metric scopes", () => {
    const global = { ...silenceBase(), scope: { kind: "global" as const } };
    const objective = { ...silenceBase(), scope: { kind: "objective" as const, objectiveId: "o1" } };
    const metric = { ...silenceBase(), scope: { kind: "metric" as const, name: "latency" } };
    expect(silenceMatches(global, {})).toBe(true);
    expect(silenceMatches(objective, { objectiveId: "o1" })).toBe(true);
    expect(silenceMatches(objective, { objectiveId: "o2" })).toBe(false);
    expect(silenceMatches(metric, { metricName: "latency" })).toBe(true);
  });

  it("creates a validated silence with a reason and a bounded window", () => {
    const { book: rules } = book();
    const created = rules.create({
      scope: { kind: "global" },
      endsAt: 5000,
      reason: "maintenance",
      createdBy: "ops",
    });
    expect(created.ok).toBe(true);
    if (created.ok) expect(created.value.endsAt).toBe(5000);
    expect(rules.create({ scope: { kind: "global" }, endsAt: 10, reason: "x", createdBy: "ops" }).ok).toBe(false);
    expect(rules.create({ scope: { kind: "global" }, endsAt: 5000, reason: "  ", createdBy: "ops" }).ok).toBe(false);
  });

  it("finds an active silence and ignores expired or cancelled ones", () => {
    const ctx = book();
    const created = ctx.book.create({
      scope: { kind: "metric", name: "latency" },
      endsAt: 2000,
      reason: "maintenance",
      createdBy: "ops",
    });
    expect(created.ok).toBe(true);
    expect(ctx.book.isSilenced({ metricName: "latency" })?.reason).toBe("maintenance");
    ctx.advance(1500);
    expect(ctx.book.isSilenced({ metricName: "latency" })).toBeNull();
  });

  it("cancels a silence early", () => {
    const ctx = book();
    const created = ctx.book.create({
      scope: { kind: "global" },
      endsAt: 5000,
      reason: "maintenance",
      createdBy: "ops",
    });
    expect(created.ok).toBe(true);
    if (created.ok) {
      expect(ctx.book.cancel(created.value.id)).toBe(true);
      expect(ctx.book.isSilenced({})).toBeNull();
      expect(ctx.book.list({ includeExpired: true })).toHaveLength(1);
    }
  });
});

function silenceBase() {
  return {
    id: "s",
    startsAt: 0,
    endsAt: 100,
    reason: "maintenance",
    createdBy: "ops",
    createdAt: 0,
    cancelledAt: null,
  };
}
