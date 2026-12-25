/** One observed signal this module consumes. */
export interface QuarterlyPulseSignal {
  readonly id: string;
  readonly at: number;
  readonly source: string;
  readonly magnitude: number;
  readonly ok: boolean;
}

/** One module report for one signal. */
export interface QuarterlyPulseReport {
  readonly moduleId: string;
  readonly score: number;
  readonly fired: boolean;
  readonly note: string;
  readonly at: number;
}

/** Display name. */
export const quarterlyPulseName: string = "Quarterly Pulse";
/** What this module watches or shapes. */
export const quarterlyPulsePremise: string = "maps one quarter’s shape so season planning starts from evidence";
/** Area this module belongs to. */
export const quarterlyPulseArea: string = 'insight';

/** Tuning constants; deterministic per module id. */
export const quarterlyPulseConstants = {
  sensitivity: 0.16,
  threshold: 0.35,
  windowSize: 12,
  cooldownMs: 49000,
  confidence: 0.87,
} as const;

/** Stateful module with rolling window and counters. */
export class QuarterlyPulseModule {
  readonly id = 'quarterly-pulse';
  readonly name = "Quarterly Pulse";
  readonly premise = "maps one quarter’s shape so season planning starts from evidence";

  private window: number[] = [];
  private evaluations = 0;
  private firings = 0;
  private lastFiredAt = 0;
  private notes: string[] = [];

  /** Evaluate one signal through this module. */
  evaluate(signal: QuarterlyPulseSignal, at: number): QuarterlyPulseReport {
    this.evaluations++;
    this.window.push(signal.magnitude);
    if (this.window.length > quarterlyPulseConstants.windowSize) this.window.shift();
    const mean = this.window.reduce((sum, value) => sum + value, 0) / Math.max(1, this.window.length);
    const spread = Math.sqrt(
      this.window.reduce((sum, value) => sum + (value - mean) * (value - mean), 0) / Math.max(1, this.window.length),
    );
    const deviation = spread === 0 ? 0 : Math.abs(signal.magnitude - mean) / spread;
    const score = Math.min(1, Math.round((deviation / 4) * quarterlyPulseConstants.sensitivity * 100) / 100);
    const cooled = at - this.lastFiredAt >= quarterlyPulseConstants.cooldownMs;
    const fires = score >= quarterlyPulseConstants.threshold && cooled;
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
    return at - this.lastFiredAt >= quarterlyPulseConstants.cooldownMs;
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

export function quarterlyPulseDiagnostics(): { module: string; area: string; threshold: number; windowSize: number; ready: boolean } {
  return {
    module: 'quarterly-pulse',
    area: 'insight',
    threshold: quarterlyPulseConstants.threshold,
    windowSize: quarterlyPulseConstants.windowSize,
    ready: quarterlyPulseConstants.threshold > 0 && quarterlyPulseConstants.windowSize > 0,
  };
}
