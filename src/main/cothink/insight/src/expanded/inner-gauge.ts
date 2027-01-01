/** One observed signal this module consumes. */
export interface InnerGaugeSignal {
  readonly id: string;
  readonly at: number;
  readonly source: string;
  readonly magnitude: number;
  readonly ok: boolean;
}

/** One module report for one signal. */
export interface InnerGaugeReport {
  readonly moduleId: string;
  readonly score: number;
  readonly fired: boolean;
  readonly note: string;
  readonly at: number;
}

/** Display name. */
export const innerGaugeName: string = "Inner Gauge";
/** What this module watches or shapes. */
export const innerGaugePremise: string = "reads one trend channel and narrates its slope with the assumptions printed";
/** Area this module belongs to. */
export const innerGaugeArea: string = 'insight';

/** Tuning constants; deterministic per module id. */
export const innerGaugeConstants = {
  sensitivity: 0.89,
  threshold: 0.47,
  windowSize: 5,
  cooldownMs: 56000,
  confidence: 0.71,
} as const;

/** Stateful module with rolling window and counters. */
export class InnerGaugeModule {
  readonly id = 'inner-gauge';
  readonly name = "Inner Gauge";
  readonly premise = "reads one trend channel and narrates its slope with the assumptions printed";

  private window: number[] = [];
  private evaluations = 0;
  private firings = 0;
  private lastFiredAt = 0;
  private notes: string[] = [];

  /** Evaluate one signal through this module. */
  evaluate(signal: InnerGaugeSignal, at: number): InnerGaugeReport {
    this.evaluations++;
    this.window.push(signal.magnitude);
    if (this.window.length > innerGaugeConstants.windowSize) this.window.shift();
    const mean = this.window.reduce((sum, value) => sum + value, 0) / Math.max(1, this.window.length);
    const spread = Math.sqrt(
      this.window.reduce((sum, value) => sum + (value - mean) * (value - mean), 0) / Math.max(1, this.window.length),
    );
    const deviation = spread === 0 ? 0 : Math.abs(signal.magnitude - mean) / spread;
    const score = Math.min(1, Math.round((deviation / 4) * innerGaugeConstants.sensitivity * 100) / 100);
    const cooled = at - this.lastFiredAt >= innerGaugeConstants.cooldownMs;
    const fires = score >= innerGaugeConstants.threshold && cooled;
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
    return at - this.lastFiredAt >= innerGaugeConstants.cooldownMs;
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

export function innerGaugeDiagnostics(): { module: string; area: string; threshold: number; windowSize: number; ready: boolean } {
  return {
    module: 'inner-gauge',
    area: 'insight',
    threshold: innerGaugeConstants.threshold,
    windowSize: innerGaugeConstants.windowSize,
    ready: innerGaugeConstants.threshold > 0 && innerGaugeConstants.windowSize > 0,
  };
}
