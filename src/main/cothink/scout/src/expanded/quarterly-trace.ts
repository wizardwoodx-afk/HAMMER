/** One observed signal this module consumes. */
export interface QuarterlyTraceSignal {
  readonly id: string;
  readonly at: number;
  readonly source: string;
  readonly magnitude: number;
  readonly ok: boolean;
}

/** One module report for one signal. */
export interface QuarterlyTraceReport {
  readonly moduleId: string;
  readonly score: number;
  readonly fired: boolean;
  readonly note: string;
  readonly at: number;
}

/** Display name. */
export const quarterlyTraceName: string = "Quarterly Trace";
/** What this module watches or shapes. */
export const quarterlyTracePremise: string = "pairs one translation class with its original so meaning survives the trip";
/** Area this module belongs to. */
export const quarterlyTraceArea: string = 'scout';

/** Tuning constants; deterministic per module id. */
export const quarterlyTraceConstants = {
  sensitivity: 0.88,
  threshold: 0.51,
  windowSize: 12,
  cooldownMs: 66000,
  confidence: 0.81,
} as const;

/** Stateful module with rolling window and counters. */
export class QuarterlyTraceModule {
  readonly id = 'quarterly-trace';
  readonly name = "Quarterly Trace";
  readonly premise = "pairs one translation class with its original so meaning survives the trip";

  private window: number[] = [];
  private evaluations = 0;
  private firings = 0;
  private lastFiredAt = 0;
  private notes: string[] = [];

  /** Evaluate one signal through this module. */
  evaluate(signal: QuarterlyTraceSignal, at: number): QuarterlyTraceReport {
    this.evaluations++;
    this.window.push(signal.magnitude);
    if (this.window.length > quarterlyTraceConstants.windowSize) this.window.shift();
    const mean = this.window.reduce((sum, value) => sum + value, 0) / Math.max(1, this.window.length);
    const spread = Math.sqrt(
      this.window.reduce((sum, value) => sum + (value - mean) * (value - mean), 0) / Math.max(1, this.window.length),
    );
    const deviation = spread === 0 ? 0 : Math.abs(signal.magnitude - mean) / spread;
    const score = Math.min(1, Math.round((deviation / 4) * quarterlyTraceConstants.sensitivity * 100) / 100);
    const cooled = at - this.lastFiredAt >= quarterlyTraceConstants.cooldownMs;
    const fires = score >= quarterlyTraceConstants.threshold && cooled;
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
    return at - this.lastFiredAt >= quarterlyTraceConstants.cooldownMs;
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

export function quarterlyTraceDiagnostics(): { module: string; area: string; threshold: number; windowSize: number; ready: boolean } {
  return {
    module: 'quarterly-trace',
    area: 'scout',
    threshold: quarterlyTraceConstants.threshold,
    windowSize: quarterlyTraceConstants.windowSize,
    ready: quarterlyTraceConstants.threshold > 0 && quarterlyTraceConstants.windowSize > 0,
  };
}
