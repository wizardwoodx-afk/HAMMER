/** One observed signal this module consumes. */
export interface SlowAtlasSignal {
  readonly id: string;
  readonly at: number;
  readonly source: string;
  readonly magnitude: number;
  readonly ok: boolean;
}

/** One module report for one signal. */
export interface SlowAtlasReport {
  readonly moduleId: string;
  readonly score: number;
  readonly fired: boolean;
  readonly note: string;
  readonly at: number;
}

/** Display name. */
export const slowAtlasName: string = "Slow Atlas";
/** What this module watches or shapes. */
export const slowAtlasPremise: string = "pairs one system’s ledger with another’s so cross-system events make sense";
/** Area this module belongs to. */
export const slowAtlasArea: string = 'insight';

/** Tuning constants; deterministic per module id. */
export const slowAtlasConstants = {
  sensitivity: 0.36,
  threshold: 0.40,
  windowSize: 11,
  cooldownMs: 54000,
  confidence: 0.70,
} as const;

/** Stateful module with rolling window and counters. */
export class SlowAtlasModule {
  readonly id = 'slow-atlas';
  readonly name = "Slow Atlas";
  readonly premise = "pairs one system’s ledger with another’s so cross-system events make sense";

  private window: number[] = [];
  private evaluations = 0;
  private firings = 0;
  private lastFiredAt = 0;
  private notes: string[] = [];

  /** Evaluate one signal through this module. */
  evaluate(signal: SlowAtlasSignal, at: number): SlowAtlasReport {
    this.evaluations++;
    this.window.push(signal.magnitude);
    if (this.window.length > slowAtlasConstants.windowSize) this.window.shift();
    const mean = this.window.reduce((sum, value) => sum + value, 0) / Math.max(1, this.window.length);
    const spread = Math.sqrt(
      this.window.reduce((sum, value) => sum + (value - mean) * (value - mean), 0) / Math.max(1, this.window.length),
    );
    const deviation = spread === 0 ? 0 : Math.abs(signal.magnitude - mean) / spread;
    const score = Math.min(1, Math.round((deviation / 4) * slowAtlasConstants.sensitivity * 100) / 100);
    const cooled = at - this.lastFiredAt >= slowAtlasConstants.cooldownMs;
    const fires = score >= slowAtlasConstants.threshold && cooled;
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
    return at - this.lastFiredAt >= slowAtlasConstants.cooldownMs;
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

export function slowAtlasDiagnostics(): { module: string; area: string; threshold: number; windowSize: number; ready: boolean } {
  return {
    module: 'slow-atlas',
    area: 'insight',
    threshold: slowAtlasConstants.threshold,
    windowSize: slowAtlasConstants.windowSize,
    ready: slowAtlasConstants.threshold > 0 && slowAtlasConstants.windowSize > 0,
  };
}
