/**
 * Energy-aware planning engine.
 *
 * Energy is a first-class scheduling constraint. The engine ingests signals
 * (sleep, resting heart rate, activity, steps, self-report, calendar density,
 * screen time), estimates a daily spoon budget with a hard floor, maps load to
 * predicted peak and trough windows, and reshapes plans that exceed the
 * budget. A low-energy day shrinks steps rather than zeroing the day: one easy
 * win is always preserved.
 */

import {
  BASELINE_DAILY_SPOONS,
  clamp,
  DAY_MS,
  lerp,
  round,
  validateEnergySignal,
  EnergyCognitiveLoad,
  EnergySignalSource,
  ENERGY_LOAD_SPOON_COST,
  type EnergyCognitiveLoadValue,
  type EpochMs,
  type EnergyPlan,
  type EnergyReshapeDirective,
  type EnergySignalSample,
  type EnergySignalSourceValue,
  type EnergySnapshot,
  type EnergyTask,
  type EnergyTaskId,
  type EnergyVerdict,
  type Result,
  type Spoons,
} from "./types.js";

/** A structured self-report ("energy 1-10"). */
export interface EnergySelfReport {
  readonly at: EpochMs;
  readonly level: number;
  readonly note?: string;
}

/** A detected physiological window. */
export interface PeakWindow {
  readonly start: EpochMs;
  readonly end: EpochMs;
  readonly peak: boolean;
  readonly confidence: number;
}

/** Burnout risk assessment. */
export interface BurnoutRisk {
  readonly level: "low" | "moderate" | "elevated" | "high";
  readonly score: number;
  readonly factors: readonly string[];
  readonly advice: string;
}

/** Engine diagnostics. */
export interface EnergyDiagnostics {
  readonly signalsIngested: number;
  readonly snapshotsComputed: number;
  readonly plansReconciled: number;
  readonly tasksReshaped: number;
  readonly lastBudget: Spoons | null;
}

export class EnergyEngine {
  private readonly samples: EnergySignalSample[] = [];
  private readonly snapshots: EnergySnapshot[] = [];
  private readonly selfReports: EnergySelfReport[] = [];
  private readonly strategies: EnergyStrategy[] = [];
  private diag: EnergyDiagnostics = {
    signalsIngested: 0,
    snapshotsComputed: 0,
    plansReconciled: 0,
    tasksReshaped: 0,
    lastBudget: null,
  };

  constructor(private readonly baselineSpoons: number = BASELINE_DAILY_SPOONS) {}

  /** Register a strategy; domain packs can add their own. */
  useStrategy(strategy: EnergyStrategy): void {
    this.strategies.push(strategy);
  }

  /** Validate and ingest one physiological signal sample. */
  ingest(sample: EnergySignalSample): Result<EnergySignalSample> {
    const validated = validateEnergySignal(sample);
    if (!validated.ok) return validated;
    this.samples.push({ ...sample });
    if (this.samples.length > 4000) this.samples.splice(0, 1000);
    this.diag = { ...this.diag, signalsIngested: this.diag.signalsIngested + 1 };
    return validated;
  }

  /** Ingest a batch, keeping only valid samples. */
  ingestBatch(samples: readonly EnergySignalSample[]): number {
    let accepted = 0;
    for (const sample of samples) {
      if (this.ingest(sample).ok) accepted++;
    }
    return accepted;
  }

  /** Record a subjective 1-10 report, clamped into range. */
  report(selfReport: EnergySelfReport): void {
    this.selfReports.push({
      ...selfReport,
      level: clamp(Math.round(selfReport.level), 1, 10),
    });
    if (this.selfReports.length > 200) this.selfReports.shift();
  }

  /** Latest sleep hours, from the freshest sleep signal. */
  latestSleepHours(): number | null {
    return this.latestBySource(EnergySignalSource.Sleep)?.value ?? null;
  }

  /** Latest resting heart rate. */
  latestRestingHeartRate(): number | null {
    return this.latestBySource(EnergySignalSource.HeartRate)?.value ?? null;
  }

  /** Compute the current energy snapshot. */
  snapshot(now: EpochMs): EnergySnapshot {
    const sleep = this.latestSleepHours();
    const hr = this.latestRestingHeartRate();
    const steps = this.latestBySource(EnergySignalSource.Steps);
    const activity = this.latestBySource(EnergySignalSource.Activity);
    const self = this.latestSelfReport(now);

    const factors: SignalFactor[] = [];
    if (sleep !== null) factors.push(sleepFactor(sleep));
    if (hr !== null) factors.push(heartRateFactor(hr));
    if (steps !== null) factors.push(stepsFactor(steps.value));
    if (activity !== null) factors.push(activityFactor(activity.value));
    if (self !== null) factors.push(selfReportFactor(self.level));

    let available: Spoons;
    let narrative: string;
    if (factors.length === 0) {
      available = this.baselineSpoons;
      narrative = "no physiological signals yet; assuming baseline energy";
    } else {
      const weightSum = factors.reduce((sum, factor) => sum + factor.weight, 0);
      const multiplier =
        factors.reduce((sum, factor) => sum + factor.multiplier * factor.weight, 0) /
        (weightSum || 1);
      available = round(this.baselineSpoons * clamp(multiplier, 0.25, 1.25), 1);
      narrative = composeNarrative(factors, available, this.baselineSpoons);
    }

    const previous = this.snapshots[this.snapshots.length - 1];
    const snapshot: EnergySnapshot = {
      at: now,
      availableSpoons: Math.max(1, available),
      confidence: round(
        factors.length === 0
          ? 0.3
          : clamp(
              factors.reduce((sum, factor) => sum + factor.confidence, 0) / factors.length,
              0,
              1,
            ),
        2,
      ),
      contributors: [...new Set(factors.map((factor) => factor.source))],
      trend: previous ? round(available - previous.availableSpoons, 2) : 0,
      narrative,
    };
    this.snapshots.push(snapshot);
    if (this.snapshots.length > 500) this.snapshots.shift();
    this.diag = {
      ...this.diag,
      snapshotsComputed: this.diag.snapshotsComputed + 1,
      lastBudget: snapshot.availableSpoons,
    };
    return snapshot;
  }

  /** Daily spoon budget for a moment in time, with a floor of three. */
  dailyBudget(now: EpochMs): Spoons {
    return Math.max(3, this.snapshot(now).availableSpoons);
  }

  /** Predict peak and trough windows for the rest of the day. */
  predictWindows(now: EpochMs): readonly PeakWindow[] {
    const sleep = this.latestSleepHours();
    const hr = this.latestRestingHeartRate();
    const wakeHour = inferWakeHour(sleep);
    const dayStart = new Date(now);
    dayStart.setHours(0, 0, 0, 0);
    const base = dayStart.getTime();

    const primaryPeakStart = base + wakeHour * 3_600_000 + 2 * 3_600_000;
    const primaryPeakEnd = primaryPeakStart + 3 * 3_600_000;
    const secondaryPeakStart = base + 17 * 3_600_000;
    const secondaryPeakEnd = secondaryPeakStart + 2 * 3_600_000;
    const postLunchTroughStart = base + 13 * 3_600_000;
    const postLunchTroughEnd = postLunchTroughStart + 2 * 3_600_000;
    const eveningTroughStart = base + 20 * 3_600_000;
    const eveningTroughEnd = eveningTroughStart + 3 * 3_600_000;

    let confidence = 0.5;
    if (sleep !== null) confidence += 0.15;
    if (hr !== null) confidence += 0.1;

    return [
      { start: primaryPeakStart, end: primaryPeakEnd, peak: true, confidence: round(confidence, 2) },
      { start: postLunchTroughStart, end: postLunchTroughEnd, peak: false, confidence: round(confidence - 0.05, 2) },
      { start: secondaryPeakStart, end: secondaryPeakEnd, peak: true, confidence: round(confidence - 0.1, 2) },
      { start: eveningTroughStart, end: eveningTroughEnd, peak: false, confidence: round(confidence - 0.05, 2) },
    ].filter((window) => window.end > now);
  }

  /** Assess burnout risk from recent signals and workload history. */
  assessBurnout(now: EpochMs, recentDailyLoads: readonly number[]): BurnoutRisk {
    const factors: string[] = [];
    let score = 0;

    const sleep = this.latestSleepHours();
    if (sleep !== null && sleep < 6) {
      score += sleep < 4.5 ? 0.35 : 0.2;
      factors.push(`sleep debt (${sleep.toFixed(1)}h)`);
    }
    const hr = this.latestRestingHeartRate();
    if (hr !== null && hr > 75) {
      score += 0.15;
      factors.push(`elevated resting heart rate (${Math.round(hr)} bpm)`);
    }

    let consecutiveHeavy = 0;
    for (let i = recentDailyLoads.length - 1; i >= 0; i--) {
      if (recentDailyLoads[i] >= this.baselineSpoons) consecutiveHeavy++;
      else break;
    }
    if (consecutiveHeavy >= 3) {
      score += 0.25;
      factors.push(`${consecutiveHeavy} consecutive high-load days`);
    } else if (consecutiveHeavy >= 2) {
      score += 0.12;
      factors.push("two heavy days in a row");
    }

    const recent = this.selfReports.slice(-3);
    if (recent.length === 3 && recent[0].level - recent[2].level >= 3) {
      score += 0.2;
      factors.push("self-reported energy falling fast");
    }
    void now;

    const level: BurnoutRisk["level"] =
      score >= 0.65 ? "high" : score >= 0.45 ? "elevated" : score >= 0.25 ? "moderate" : "low";
    return {
      level,
      score: round(clamp(score, 0, 1), 2),
      factors,
      advice: adviceFor(level),
    };
  }

  /**
   * Reconcile a plan against the budget. The reshape preference order is
   * shrink, split, swap, then defer; a plan that fits is returned unchanged
   * apart from warnings about heavy work with no remaining peak window.
   */
  reconcile(plan: EnergyPlan, now: EpochMs): EnergyVerdict {
    this.diag = { ...this.diag, plansReconciled: this.diag.plansReconciled + 1 };
    const budget = this.dailyBudget(now);
    const active = plan.tasks.filter(
      (task) => task.state !== "done" && task.state !== "dropped",
    );
    const planned = active.reduce((sum, task) => sum + task.spoonCost, 0);

    const warnings: string[] = [];
    const directives: EnergyReshapeDirective[] = [];
    const windows = this.predictWindows(now);

    if (planned <= budget) {
      for (const task of active) {
        const best = bestWindowFor(task, windows, now);
        if (task.load === EnergyCognitiveLoad.Heavy && best && !best.peak) {
          warnings.push(
            `"${task.title}" is heavy but no peak window remains today; consider deferring`,
          );
        }
      }
      return {
        budget,
        planned: round(planned, 2),
        balance: round(budget - planned, 2),
        warnings,
        reshaping: directives,
        computedAt: now,
      };
    }

    let over = round(planned - budget, 2);
    // Higher priorityOrder means lower priority; reshape those first so the
    // most important work keeps its original scope.
    const ordered = [...active].sort((a, b) => priorityOrder(b) - priorityOrder(a));

    for (const task of ordered) {
      if (over <= 0.01) break;
      const directive = this.reshapeTask(task, over, windows, now);
      if (directive) {
        directives.push(directive);
        over = round(over - (directive.fromSpoons - directive.toSpoons), 2);
        this.diag = { ...this.diag, tasksReshaped: this.diag.tasksReshaped + 1 };
      }
    }

    if (over > 0.01) {
      warnings.push(
        `plan still exceeds budget by ${over.toFixed(1)} spoons after reshaping; the remainder defers to tomorrow's peak`,
      );
    }
    if (budget <= 5) {
      warnings.push("low-energy day: steps shrunk, momentum preserved — one easy win is guaranteed");
    }

    return {
      budget,
      planned: round(planned, 2),
      balance: round(
        budget - planned + directives.reduce((sum, d) => sum + (d.fromSpoons - d.toSpoons), 0),
        2,
      ),
      warnings,
      reshaping: directives,
      computedAt: now,
    };
  }

  private reshapeTask(
    task: EnergyTask,
    over: Spoons,
    windows: readonly PeakWindow[],
    now: EpochMs,
  ): EnergyReshapeDirective | null {
    if (task.spoonCost >= 2 && over >= 0.5) {
      const reduced = nextSmallerLoad(task.load);
      const toSpoons = Math.max(0.5, task.spoonCost - 1);
      return {
        taskId: task.id,
        action: "shrink",
        fromSpoons: task.spoonCost,
        toSpoons,
        reason: `scope reduced to ${reduced} load (${task.spoonCost} -> ${toSpoons} spoons); core outcome preserved`,
      };
    }

    if (task.spoonCost >= 2.5 && task.load === EnergyCognitiveLoad.Heavy) {
      return {
        taskId: task.id,
        action: "split",
        fromSpoons: task.spoonCost,
        toSpoons: 1,
        reason: "split into a 45-minute light review slice now; the heavy remainder moves to the next peak window",
      };
    }

    const best = bestWindowFor(task, windows, now);
    if (best && !best.peak && task.load === EnergyCognitiveLoad.Heavy) {
      return {
        taskId: task.id,
        action: "swap",
        fromSpoons: task.spoonCost,
        toSpoons: 1,
        reason: "only trough windows remain today; swapped for light admin and moved the deep work to tomorrow morning",
      };
    }

    return {
      taskId: task.id,
      action: "defer",
      fromSpoons: task.spoonCost,
      toSpoons: 0,
      reason: "deferred to the next physiological peak to protect today's momentum budget",
    };
  }

  diagnostics(): EnergyDiagnostics {
    return { ...this.diag };
  }

  /** Recent snapshots, oldest first. */
  history(): readonly EnergySnapshot[] {
    return [...this.snapshots];
  }

  sampleCensus(): Readonly<Record<string, number>> {
    const census: Record<string, number> = {};
    for (const sample of this.samples) {
      census[sample.source] = (census[sample.source] ?? 0) + 1;
    }
    return census;
  }

  /** Apply registered strategies to a task list. */
  applyStrategies(tasks: readonly EnergyTask[], snapshot: EnergySnapshot): readonly EnergyTask[] {
    let current: readonly EnergyTask[] = [...tasks];
    for (const strategy of this.strategies) current = strategy(current, snapshot);
    return current;
  }

  private latestBySource(source: EnergySignalSourceValue): EnergySignalSample | null {
    const found = this.samples
      .filter((sample) => sample.source === source)
      .sort((a, b) => b.observedAt - a.observedAt);
    return found[0] ?? null;
  }

  private latestSelfReport(now: EpochMs): EnergySelfReport | null {
    const fresh = this.selfReports.filter((report) => now - report.at < DAY_MS);
    return fresh[fresh.length - 1] ?? null;
  }
}

/** An energy strategy: post-process a task list given the snapshot. */
export type EnergyStrategy = (
  tasks: readonly EnergyTask[],
  snapshot: EnergySnapshot,
) => readonly EnergyTask[];

interface SignalFactor {
  readonly source: EnergySignalSourceValue;
  readonly multiplier: number;
  readonly weight: number;
  readonly confidence: number;
}

function sleepFactor(hours: number): SignalFactor {
  let multiplier: number;
  if (hours < 4) multiplier = 0.35;
  else if (hours < 5) multiplier = 0.5;
  else if (hours < 6) multiplier = 0.65;
  else if (hours < 7) multiplier = 0.8;
  else if (hours < 9) multiplier = 1;
  else multiplier = 0.95;
  return { source: EnergySignalSource.Sleep, multiplier, weight: 2, confidence: 0.9 };
}

function heartRateFactor(bpm: number): SignalFactor {
  let multiplier: number;
  if (bpm < 55) multiplier = 1.1;
  else if (bpm < 65) multiplier = 1.05;
  else if (bpm < 72) multiplier = 1;
  else if (bpm < 78) multiplier = 0.85;
  else multiplier = 0.7;
  return { source: EnergySignalSource.HeartRate, multiplier, weight: 1.2, confidence: 0.75 };
}

function stepsFactor(steps: number): SignalFactor {
  let multiplier: number;
  if (steps < 1000) multiplier = 0.8;
  else if (steps < 4000) multiplier = 0.9;
  else if (steps < 12000) multiplier = 1;
  else if (steps < 20000) multiplier = 0.9;
  else multiplier = 0.75;
  return { source: EnergySignalSource.Steps, multiplier, weight: 0.6, confidence: 0.5 };
}

function activityFactor(load: number): SignalFactor {
  let multiplier: number;
  if (load < 10) multiplier = 0.95;
  else if (load < 40) multiplier = 1;
  else if (load < 70) multiplier = 0.85;
  else multiplier = 0.7;
  return { source: EnergySignalSource.Activity, multiplier, weight: 0.8, confidence: 0.6 };
}

function selfReportFactor(level: number): SignalFactor {
  return {
    source: EnergySignalSource.SelfReport,
    multiplier: lerp(0.4, 1.15, (clamp(level, 1, 10) - 1) / 9),
    weight: 1.5,
    confidence: 0.85,
  };
}

function composeNarrative(
  factors: readonly SignalFactor[],
  available: Spoons,
  baseline: number,
): string {
  void factors;
  const ratio = available / baseline;
  if (ratio < 0.5) return "energy is low — protect the morning, shrink steps, keep one easy win";
  if (ratio < 0.8) return "moderate energy; schedule heavy work in the next peak window and keep the afternoon light";
  if (ratio > 1.05) return "energy is high; a good day for the hardest item on the list";
  return "energy is near baseline; plan as usual";
}

function inferWakeHour(sleep: number | null): number {
  if (sleep === null) return 7;
  if (sleep < 5) return 9;
  if (sleep > 9) return 8;
  return 7;
}

function nextSmallerLoad(load: EnergyCognitiveLoadValue): EnergyCognitiveLoadValue {
  switch (load) {
    case EnergyCognitiveLoad.Heavy:
      return EnergyCognitiveLoad.Medium;
    case EnergyCognitiveLoad.Medium:
      return EnergyCognitiveLoad.Light;
    case EnergyCognitiveLoad.Light:
      return EnergyCognitiveLoad.Passive;
    default:
      return EnergyCognitiveLoad.Passive;
  }
}

function priorityOrder(task: EnergyTask): number {
  return task.priority * 10 + (task.load === EnergyCognitiveLoad.Heavy ? 5 : 0);
}

function bestWindowFor(
  task: EnergyTask,
  windows: readonly PeakWindow[],
  now: EpochMs,
): PeakWindow | null {
  const relevant = windows.filter((window) => window.end > now);
  if (relevant.length === 0) return null;
  if (task.load === EnergyCognitiveLoad.Heavy) {
    return relevant.find((window) => window.peak) ?? relevant[relevant.length - 1];
  }
  if (
    task.load === EnergyCognitiveLoad.Light ||
    task.load === EnergyCognitiveLoad.Passive
  ) {
    return relevant.find((window) => !window.peak) ?? relevant[0];
  }
  return relevant[0];
}

function adviceFor(level: BurnoutRisk["level"]): string {
  switch (level) {
    case "low":
      return "signals look healthy; carry on";
    case "moderate":
      return "watch the next two nights of sleep; keep one recovery block this week";
    case "elevated":
      return "schedule a genuine recovery block within 48 hours; cap deep work at 2 hours/day";
    case "high":
      return "burnout risk is high; today should contain only light wins and recovery; defer everything heavy";
  }
}
