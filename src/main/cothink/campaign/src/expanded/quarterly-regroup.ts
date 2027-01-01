/** One observed signal this module consumes. */
export interface QuarterlyRegroupSignal {
  readonly id: string;
  readonly at: number;
  readonly source: string;
  readonly magnitude: number;
  readonly ok: boolean;
}

/** One module report for one signal. */
export interface QuarterlyRegroupReport {
  readonly moduleId: string;
  readonly score: number;
  readonly fired: boolean;
  readonly note: string;
  readonly at: number;
}

/** Display name. */
export const quarterlyRegroupName: string = "Quarterly Regroup";
/** What this module watches or shapes. */
export const quarterlyRegroupPremise: string = "keeps one dependency lane honest so waits become visible costs";
/** Area this module belongs to. */
export const quarterlyRegroupArea: string = 'campaign';

/** Tuning constants; deterministic per module id. */
export const quarterlyRegroupConstants = {
  sensitivity: 0.83,
  threshold: 0.63,
  windowSize: 10,
  cooldownMs: 59000,
  confidence: 0.67,
} as const;

/** Stateful module with rolling window and counters. */
export class QuarterlyRegroupModule {
  readonly id = 'quarterly-regroup';
  readonly name = "Quarterly Regroup";
  readonly premise = "keeps one dependency lane honest so waits become visible costs";

  private window: number[] = [];
  private evaluations = 0;
  private firings = 0;
  private lastFiredAt = 0;
  private notes: string[] = [];

  /** Evaluate one signal through this module. */
  evaluate(signal: QuarterlyRegroupSignal, at: number): QuarterlyRegroupReport {
    this.evaluations++;
    this.window.push(signal.magnitude);
    if (this.window.length > quarterlyRegroupConstants.windowSize) this.window.shift();
    const mean = this.window.reduce((sum, value) => sum + value, 0) / Math.max(1, this.window.length);
    const spread = Math.sqrt(
      this.window.reduce((sum, value) => sum + (value - mean) * (value - mean), 0) / Math.max(1, this.window.length),
    );
    const deviation = spread === 0 ? 0 : Math.abs(signal.magnitude - mean) / spread;
    const score = Math.min(1, Math.round((deviation / 4) * quarterlyRegroupConstants.sensitivity * 100) / 100);
    const cooled = at - this.lastFiredAt >= quarterlyRegroupConstants.cooldownMs;
    const fires = score >= quarterlyRegroupConstants.threshold && cooled;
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
    return at - this.lastFiredAt >= quarterlyRegroupConstants.cooldownMs;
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

export function quarterlyRegroupDiagnostics(): { module: string; area: string; threshold: number; windowSize: number; ready: boolean } {
  return {
    module: 'quarterly-regroup',
    area: 'campaign',
    threshold: quarterlyRegroupConstants.threshold,
    windowSize: quarterlyRegroupConstants.windowSize,
    ready: quarterlyRegroupConstants.threshold > 0 && quarterlyRegroupConstants.windowSize > 0,
  };
}
