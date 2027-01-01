import { describe, expect, it } from "vitest";
import {
  DEFAULT_ENERGY_STRATEGIES,
  EnergyCognitiveLoad,
  EnergyEngine,
  EnergyPriority,
  EnergySignalSource,
  EnergyTaskState,
  describeEnergyBand,
  phantomTaskId,
  taskSpoonCost,
  validateEnergySignal,
  type EnergyPlan,
  type EnergySignalSample,
  type EnergyStrategy,
  type EnergyTask,
} from "@co-think/energy";

const NOW = new Date(2026, 10, 19, 6, 0, 0).getTime();

function sample(
  source: (typeof EnergySignalSource)[keyof typeof EnergySignalSource],
  value: number,
  at = NOW,
  confidence = 0.9,
): EnergySignalSample {
  return { source, value, unit: "u", confidence, observedAt: at };
}

function task(
  id: string,
  spoonCost: number,
  load: (typeof EnergyCognitiveLoad)[keyof typeof EnergyCognitiveLoad],
  priority: number = EnergyPriority.Medium,
): EnergyTask {
  return {
    id: phantomTaskId(id) as EnergyTask["id"],
    title: id,
    state: EnergyTaskState.Scheduled,
    priority: priority as EnergyTask["priority"],
    spoonCost,
    load,
    createdAt: NOW,
    tags: [],
  };
}

function plan(tasks: readonly EnergyTask[]): EnergyPlan {
  return {
    id: "plan-1",
    title: "Today",
    tasks,
    totalSpoons: tasks.reduce((sum, entry) => sum + entry.spoonCost, 0),
    createdAt: NOW,
    horizonStart: NOW,
    horizonEnd: NOW + 86_400_000,
    energyVerdict: null,
  };
}

describe("signal ingestion and validation", () => {
  it("accepts valid samples and rejects malformed ones", () => {
    const engine = new EnergyEngine();
    expect(engine.ingest(sample(EnergySignalSource.Sleep, 7)).ok).toBe(true);

    const nan = engine.ingest(sample(EnergySignalSource.Steps, Number.NaN));
    expect(nan.ok).toBe(false);
    if (!nan.ok) expect(nan.error.code).toBe("common/invalid-input");

    const badUnit: EnergySignalSample = { ...sample(EnergySignalSource.Steps, 100), unit: "" };
    expect(engine.ingest(badUnit).ok).toBe(false);
    const badConfidence: EnergySignalSample = { ...sample(EnergySignalSource.Steps, 100), confidence: 2 };
    expect(engine.ingest(badConfidence).ok).toBe(false);
    expect(validateEnergySignal(sample(EnergySignalSource.Sleep, 8)).ok).toBe(true);
  });

  it("counts only accepted samples per source", () => {
    const engine = new EnergyEngine();
    expect(
      engine.ingestBatch([
        sample(EnergySignalSource.Sleep, 8),
        sample(EnergySignalSource.Sleep, 8, NOW + 1),
        sample(EnergySignalSource.HeartRate, 60),
        sample(EnergySignalSource.Sleep, Number.NaN),
      ]),
    ).toBe(3);
    expect(engine.sampleCensus()).toEqual({ sleep: 2, heart_rate: 1 });
    expect(engine.diagnostics().signalsIngested).toBe(3);
    expect(engine.latestSleepHours()).toBe(8);
  });
});

describe("snapshots and spoon budgets", () => {
  it("falls back to a low-confidence baseline with no signals", () => {
    const engine = new EnergyEngine();
    const snapshot = engine.snapshot(NOW);
    expect(snapshot.availableSpoons).toBe(12);
    expect(snapshot.confidence).toBe(0.3);
    expect(snapshot.contributors).toEqual([]);
    expect(snapshot.narrative).toContain("baseline");
    expect(engine.history()).toHaveLength(1);
  });

  it("shrinks the budget after short sleep and records recovery as a positive trend", () => {
    const engine = new EnergyEngine();
    engine.ingest(sample(EnergySignalSource.Sleep, 3));
    const depleted = engine.snapshot(NOW);
    expect(depleted.availableSpoons).toBeLessThan(6);
    expect(depleted.narrative).toContain("low");

    engine.ingest(sample(EnergySignalSource.Sleep, 8, NOW + 60_000));
    const recovered = engine.snapshot(NOW + 60_000);
    expect(recovered.availableSpoons).toBeGreaterThan(depleted.availableSpoons);
    expect(recovered.trend).toBeGreaterThan(0);
    expect(recovered.contributors).toEqual([EnergySignalSource.Sleep]);
  });

  it("clamps self reports and uses them as a budget signal", () => {
    const low = new EnergyEngine();
    low.report({ at: NOW, level: -3 });
    const high = new EnergyEngine();
    high.report({ at: NOW, level: 20 });
    expect(low.snapshot(NOW).availableSpoons).toBeLessThan(high.snapshot(NOW).availableSpoons);
    expect(high.snapshot(NOW).availableSpoons).toBeGreaterThan(12);
  });

  it("guarantees a floor of three spoons even for severe sleep debt", () => {
    const engine = new EnergyEngine(3);
    engine.ingest(sample(EnergySignalSource.Sleep, 2));
    expect(engine.dailyBudget(NOW)).toBeGreaterThanOrEqual(3);
    expect(engine.snapshot(NOW).availableSpoons).toBeGreaterThanOrEqual(1);
    expect(describeEnergyBand(engine.snapshot(NOW))).toBe("low");
  });
});

describe("peak scheduling", () => {
  it("predicts alternating peaks and troughs that are still ahead", () => {
    const engine = new EnergyEngine();
    engine.ingest(sample(EnergySignalSource.Sleep, 8));
    const windows = engine.predictWindows(NOW);
    expect(windows.length).toBeGreaterThanOrEqual(3);
    expect(windows.some((window) => window.peak)).toBe(true);
    expect(windows.some((window) => !window.peak)).toBe(true);
    for (const window of windows) {
      expect(window.end).toBeGreaterThan(NOW);
      expect(window.confidence).toBeGreaterThan(0.5);
    }
    for (let i = 1; i < windows.length; i++) {
      expect(windows[i].start).toBeGreaterThanOrEqual(windows[i - 1].start);
    }
  });

  it("drops windows that have already ended", () => {
    const engine = new EnergyEngine();
    const late = new Date(2026, 10, 19, 22, 0, 0).getTime();
    const windows = engine.predictWindows(late);
    expect(windows.every((window) => window.end > late)).toBe(true);
  });
});

describe("burnout risk", () => {
  it("stays low for healthy signals and reasonable load", () => {
    const engine = new EnergyEngine();
    engine.ingest(sample(EnergySignalSource.Sleep, 8));
    engine.ingest(sample(EnergySignalSource.HeartRate, 58));
    const risk = engine.assessBurnout(NOW, [6, 7, 5]);
    expect(risk.level).toBe("low");
    expect(risk.factors).toEqual([]);
  });

  it("escalates with sleep debt, elevated heart rate, heavy days and falling reports", () => {
    const engine = new EnergyEngine();
    engine.ingest(sample(EnergySignalSource.Sleep, 4));
    engine.ingest(sample(EnergySignalSource.HeartRate, 82));
    engine.report({ at: NOW - 2 * 86_400_000, level: 10 });
    engine.report({ at: NOW - 86_400_000, level: 8 });
    engine.report({ at: NOW, level: 5 });
    const risk = engine.assessBurnout(NOW, [12, 12, 12]);
    expect(risk.level).toBe("high");
    expect(risk.score).toBeGreaterThanOrEqual(0.65);
    expect(risk.factors).toContain("sleep debt (4.0h)");
    expect(risk.advice).toContain("recovery");
  });
});

describe("plan reconciliation", () => {
  it("keeps an affordable plan and reports its balance", () => {
    const engine = new EnergyEngine();
    const verdict = engine.reconcile(plan([task("deep", 3, EnergyCognitiveLoad.Heavy)]), NOW);
    expect(verdict.planned).toBe(3);
    expect(verdict.balance).toBe(9);
    expect(verdict.reshaping).toHaveLength(0);
    expect(engine.diagnostics().plansReconciled).toBe(1);
  });

  it("warns about heavy work with no remaining peak window", () => {
    const engine = new EnergyEngine();
    const late = new Date(2026, 10, 19, 21, 0, 0).getTime();
    const verdict = engine.reconcile(plan([task("deep", 3, EnergyCognitiveLoad.Heavy)]), late);
    expect(verdict.warnings.some((warning) => warning.includes("no peak window"))).toBe(true);
  });

  it("shrinks low-priority work first when a plan exceeds the budget", () => {
    const engine = new EnergyEngine();
    engine.ingest(sample(EnergySignalSource.Sleep, 3));
    const vision = plan([
      task("deep", 3, EnergyCognitiveLoad.Heavy, EnergyPriority.Low),
      task("triage", 2, EnergyCognitiveLoad.Medium, EnergyPriority.Medium),
      task("file", 1, EnergyCognitiveLoad.Light, EnergyPriority.Critical),
    ]);
    const verdict = engine.reconcile(vision, NOW);
    expect(verdict.reshaping.length).toBeGreaterThan(0);
    expect(verdict.reshaping[0].action).toBe("shrink");
    expect(verdict.reshaping[0].fromSpoons).toBeGreaterThan(verdict.reshaping[0].toSpoons);
    expect(verdict.warnings.some((warning) => warning.includes("one easy win"))).toBe(true);
    expect(engine.diagnostics().tasksReshaped).toBe(verdict.reshaping.length);
  });

  it("splits a heavy task when the overshoot is small", () => {
    const engine = new EnergyEngine(13);
    engine.ingest(sample(EnergySignalSource.Sleep, 3));
    const verdict = engine.reconcile(
      plan([
        task("deep", 3, EnergyCognitiveLoad.Heavy, EnergyPriority.Low),
        task("admin", 2, EnergyCognitiveLoad.Light, EnergyPriority.Critical),
      ]),
      NOW,
    );
    expect(verdict.reshaping[0].action).toBe("split");
    expect(verdict.reshaping[0].toSpoons).toBe(1);
  });

  it("defers a small task when no other reshape fits", () => {
    const engine = new EnergyEngine(8);
    engine.ingest(sample(EnergySignalSource.Sleep, 4));
    const verdict = engine.reconcile(
      plan([
        task("a", 1.5, EnergyCognitiveLoad.Light),
        task("b", 1.5, EnergyCognitiveLoad.Light),
        task("c", 1.5, EnergyCognitiveLoad.Light),
      ]),
      NOW,
    );
    expect(verdict.reshaping[0].action).toBe("defer");
    expect(verdict.reshaping[0].toSpoons).toBe(0);
  });
});

describe("strategies and helpers", () => {
  it("applies the default strategies without mutating the input", () => {
    const engine = new EnergyEngine();
    engine.ingest(sample(EnergySignalSource.Sleep, 4));
    const snapshot = engine.snapshot(NOW);
    for (const strategy of DEFAULT_ENERGY_STRATEGIES) engine.useStrategy(strategy);

    const tasks = [
      task("admin", 1, EnergyCognitiveLoad.Light, EnergyPriority.Low),
      task("deep", 3, EnergyCognitiveLoad.Heavy, EnergyPriority.Critical),
    ];
    const before = tasks.map((entry) => entry.spoonCost);
    const shaped = engine.applyStrategies(tasks, snapshot);
    expect(shaped[0].title).toBe("deep");
    expect(shaped[0].spoonCost).toBeLessThan(3);
    expect(shaped.some((entry) => entry.tags.includes("downshifted-for-energy"))).toBe(true);
    expect(tasks.map((entry) => entry.spoonCost)).toEqual(before);
  });

  it("honours a custom strategy in registration order", () => {
    const engine = new EnergyEngine();
    const mark: EnergyStrategy = (tasks) => tasks.map((entry) => ({ ...entry, detail: "seen" }));
    engine.useStrategy(mark);
    const shaped = engine.applyStrategies([task("one", 1, EnergyCognitiveLoad.Light)], engine.snapshot(NOW));
    expect(shaped[0].detail).toBe("seen");
  });

  it("exposes spoon costs and stable task ids", () => {
    expect(taskSpoonCost(EnergyCognitiveLoad.Heavy)).toBe(3);
    expect(taskSpoonCost(EnergyCognitiveLoad.Passive)).toBe(0.5);
    expect(phantomTaskId("x")).toBe("task_x");
  });
});
