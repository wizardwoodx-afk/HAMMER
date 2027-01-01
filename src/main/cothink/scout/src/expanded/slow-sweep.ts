/** One observed signal this module consumes. */
export interface SlowSweepSignal {
  readonly id: string;
  readonly at: number;
  readonly source: string;
  readonly magnitude: number;
  readonly ok: boolean;
}

/** One module report for one signal. */
export interface SlowSweepReport {
  readonly moduleId: string;
  readonly score: number;
  readonly fired: boolean;
  readonly note: string;
  readonly at: number;
}

/** Display name. */
export const slowSweepName: string = "Slow Sweep";
/** What this module watches or shapes. */
export const slowSweepPremise: string = "plans one query shape so the first round of research lands near the answer";
/** Area this module belongs to. */
export const slowSweepArea: string = 'scout';

/** Tuning constants; deterministic per module id. */
export const slowSweepConstants = {
  sensitivity: 0.64,
  threshold: 0.52,
  windowSize: 11,
  cooldownMs: 81000,
  confidence: 0.87,
} as const;

/** Stateful module with rolling window and counters. */
export class SlowSweepModule {
  readonly id = 'slow-sweep';
  readonly name = "Slow Sweep";
  readonly premise = "plans one query shape so the first round of research lands near the answer";

  private window: number[] = [];
  private evaluations = 0;
  private firings = 0;
  private lastFiredAt = 0;
  private notes: string[] = [];

  /** Evaluate one signal through this module. */
  evaluate(signal: SlowSweepSignal, at: number): SlowSweepReport {
    this.evaluations++;
    this.window.push(signal.magnitude);
    if (this.window.length > slowSweepConstants.windowSize) this.window.shift();
    const mean = this.window.reduce((sum, value) => sum + value, 0) / Math.max(1, this.window.length);
    const spread = Math.sqrt(
      this.window.reduce((sum, value) => sum + (value - mean) * (value - mean), 0) / Math.max(1, this.window.length),
    );
    const deviation = spread === 0 ? 0 : Math.abs(signal.magnitude - mean) / spread;
    const score = Math.min(1, Math.round((deviation / 4) * slowSweepConstants.sensitivity * 100) / 100);
    const cooled = at - this.lastFiredAt >= slowSweepConstants.cooldownMs;
    const fires = score >= slowSweepConstants.threshold && cooled;
    if (fires) {
      this.firings++;
      this.lastFiredAt = at;
      this.notes.push(signal.id);
      if (this.notes.length > 20) this.notes.shift();
    }
    return {
      moduleId: this.id,
      score,
      fired: fires,
      note: fires
        ? this.name + ' fired at score ' + score.toFixed(2) + '; ' + this.premise
        : this.name + ' observed score ' + score.toFixed(2) + '; no action.',
      at,
    };
  }

  /** Whether the module is in a quiet state (no recent firing). */
  quiet(at: number): boolean {
    return at - this.lastFiredAt >= slowSweepConstants.cooldownMs;
  }

  /** Lifetime counters. */
  stats(): { evaluations: number; firings: number; fireRate: number; windowMean: number } {
    const mean = this.window.reduce((sum, value) => sum + value, 0) / Math.max(1, this.window.length);
    return {
      evaluations: this.evaluations,
      firings: this.firings,
      fireRate: this.evaluations === 0 ? 0 : Math.round((this.firings / this.evaluations) * 1000) / 1000,
      windowMean: Math.round(mean * 1000) / 1000,
    };
  }

  /** Recent signal ids that fired (bounded). */
  recent(): readonly string[] {
    return [...this.notes];
  }

  /** Reset for drills; production paths never call this. */
  reset(): void {
    this.window = [];
    this.evaluations = 0;
    this.firings = 0;
    this.lastFiredAt = 0;
    this.notes = [];
  }

  describe(): string {
    return this.name + ': ' + this.premise;
  }
}

export function slowSweepDiagnostics(): { module: string; area: string; threshold: number; windowSize: number; ready: boolean } {
  return {
    module: 'slow-sweep',
    area: 'scout',
    threshold: slowSweepConstants.threshold,
    windowSize: slowSweepConstants.windowSize,
    ready: slowSweepConstants.threshold > 0 && slowSweepConstants.windowSize > 0,
  };
}
