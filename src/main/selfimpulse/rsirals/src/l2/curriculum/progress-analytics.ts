/**
 * Curriculum progress analytics: time-series statistics over per-task success
 * histories — band migration (which success-rate band each task occupies over
 * time), frontier movement (mean |success − target|), plateau detection (a
 * domain stuck below target for N epochs), and improvement ranking. Consumed
 * by the scheduler to rebalance weights and by per-epoch metrics.
 */
import { CurriculumError } from '../errors.js';

export interface ProgressPoint {
  readonly epoch: number;
  readonly taskId: string;
  readonly domain: string;
  readonly successRate: number;
}

export interface TaskTrajectory {
  readonly taskId: string;
  readonly domain: string;
  /** Chronological success-rate observations. */
  readonly rates: readonly { epoch: number; rate: number }[];
}

export interface FrontierSnapshot {
  readonly epoch: number;
  /** Mean |successRate − frontierTarget| over active tasks (0 = perfect). */
  readonly frontierDistance: number;
  /** Fraction of tasks within `tolerance` of the target band. */
  readonly inBandFraction: number;
  /** Active-task count. */
  readonly tasks: number;
}

export interface PlateauRecord {
  readonly domain: string;
  readonly sinceEpoch: number;
  readonly epochsStuck: number;
  readonly meanRate: number;
}

export interface ProgressAnalyticsConfig {
  readonly frontierTarget: number;
  /** |rate − target| within which a task counts as "in band". */
  readonly bandTolerance: number;
  /** A domain plateaus when its mean rate changes < this over `plateauWindow` epochs. */
  readonly plateauEpsilon: number;
  readonly plateauWindow: number;
}

export const DEFAULT_PROGRESS_CONFIG: ProgressAnalyticsConfig = {
  frontierTarget: 0.5,
  bandTolerance: 0.15,
  plateauEpsilon: 0.02,
  plateauWindow: 5,
};

/** Groups a flat stream of progress points into per-task trajectories. */
export function buildTrajectories(points: readonly ProgressPoint[]): TaskTrajectory[] {
  const byTask = new Map<string, { domain: string; rates: { epoch: number; rate: number }[] }>();
  for (const p of points) {
    const entry = byTask.get(p.taskId);
    if (entry === undefined) byTask.set(p.taskId, { domain: p.domain, rates: [{ epoch: p.epoch, rate: p.successRate }] });
    else {
      entry.rates.push({ epoch: p.epoch, rate: p.successRate });
      entry.rates.sort((a, b) => a.epoch - b.epoch);
    }
  }
  return [...byTask.entries()].map(([taskId, { domain, rates }]) => ({ taskId, domain, rates }));
}

/** Frontier snapshot for one epoch's points. */
export function frontierSnapshot(points: readonly ProgressPoint[], config: Partial<ProgressAnalyticsConfig> = {}): FrontierSnapshot {
  const cfg = { ...DEFAULT_PROGRESS_CONFIG, ...config };
  if (points.length === 0) {
    return { epoch: points[0]?.epoch ?? 0, frontierDistance: 0, inBandFraction: 0, tasks: 0 };
  }
  const epoch = points[0].epoch;
  const distance = points.reduce((a, p) => a + Math.abs(p.successRate - cfg.frontierTarget), 0) / points.length;
  const inBand = points.filter((p) => Math.abs(p.successRate - cfg.frontierTarget) <= cfg.bandTolerance).length;
  return { epoch, frontierDistance: distance, inBandFraction: inBand / points.length, tasks: points.length };
}

/**
 * Plateau detection per domain: a domain is stuck when its mean rate moved
 * less than plateauEpsilon across the last plateauWindow epochs of data AND
 * remains below the frontier target (stuck-good is not a problem).
 */
export function detectPlateaus(trajs: readonly TaskTrajectory[], config: Partial<ProgressAnalyticsConfig> = {}): readonly PlateauRecord[] {
  const cfg = { ...DEFAULT_PROGRESS_CONFIG, ...config };
  const byDomain = new Map<string, TaskTrajectory[]>();
  for (const t of trajs) {
    const bucket = byDomain.get(t.domain);
    if (bucket === undefined) byDomain.set(t.domain, [t]);
    else bucket.push(t);
  }
  const plateaus: PlateauRecord[] = [];
  for (const [domain, tasks] of byDomain) {
    const epochs = [...new Set(tasks.flatMap((t) => t.rates.map((r) => r.epoch)))].sort((a, b) => a - b);
    if (epochs.length < cfg.plateauWindow) continue;
    const window = epochs.slice(-cfg.plateauWindow);
    const meanAt = (epoch: number): number => {
      const rates = tasks.flatMap((t) => t.rates.filter((r) => r.epoch === epoch).map((r) => r.rate));
      return rates.length === 0 ? 0 : rates.reduce((a, b) => a + b, 0) / rates.length;
    };
    const firstMean = meanAt(window[0]);
    const lastMean = meanAt(window[window.length - 1]);
    if (Math.abs(lastMean - firstMean) < cfg.plateauEpsilon && lastMean < cfg.frontierTarget) {
      plateaus.push({ domain, sinceEpoch: window[0], epochsStuck: window.length, meanRate: lastMean });
    }
  }
  return plateaus;
}

export interface ImprovementRow {
  readonly taskId: string;
  readonly domain: string;
  /** Latest rate − first rate over the window (can be negative). */
  readonly improvement: number;
  readonly latestRate: number;
}

/** Ranks tasks by improvement over the last `window` observations. */
export function improvementRanking(trajs: readonly TaskTrajectory[], window = 5): readonly ImprovementRow[] {
  return trajs.map((t) => {
    const recent = t.rates.slice(-window);
    if (recent.length === 0) return { taskId: t.taskId, domain: t.domain, improvement: 0, latestRate: 0 };
    const latestRate = recent[recent.length - 1].rate;
    return { taskId: t.taskId, domain: t.domain, improvement: latestRate - recent[0].rate, latestRate };
  }).sort((a, b) => b.improvement - a.improvement);
}

/**
 * Band-migration matrix: counts of tasks per band at window start vs end.
 * Bands are [lower, upper) intervals over success rate; migration toward the
 * frontier band is the headline curriculum KPI.
 */
export function bandMigration(
  trajs: readonly TaskTrajectory[],
  bands: readonly { lower: number; upper: number }[],
): { from: number; to: number; count: number }[] {
  if (bands.length === 0) throw new CurriculumError('bandMigration requires ≥ 1 band');
  const bandOf = (rate: number): number => {
    const idx = bands.findIndex((b) => rate >= b.lower && rate < b.upper);
    return idx === -1 ? bands.length - 1 : idx;
  };
  const matrix = new Map<string, number>();
  for (const t of trajs) {
    if (t.rates.length < 2) continue;
    const from = bandOf(t.rates[0].rate);
    const to = bandOf(t.rates[t.rates.length - 1].rate);
    const key = `${from}>${to}`;
    matrix.set(key, (matrix.get(key) ?? 0) + 1);
  }
  return [...matrix.entries()].map(([key, count]) => {
    const [from, to] = key.split('>').map(Number);
    return { from, to, count };
  }).sort((a, b) => a.from - b.from || a.to - b.to);
}
