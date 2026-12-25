/** One observed signal this module consumes. */
export interface OuterPlateauSignal {
  readonly id: string;
  readonly at: number;
  readonly source: string;
  readonly magnitude: number;
  readonly ok: boolean;
}

/** One module report for one signal. */
export interface OuterPlateauReport {
  readonly moduleId: string;
  readonly score: number;
  readonly fired: boolean;
  readonly note: string;
  readonly at: number;
}

/** Display name. */
export const outerPlateauName: string = "Outer Plateau";
/** What this module watches or shapes. */
export const outerPlateauPremise: string = "rebuilds momentum after one disruption shape with one guaranteed win";
/** Area this module belongs to. */
export const outerPlateauArea: string = 'campaign';

/** Tuning constants; deterministic per module id. */
export const outerPlateauConstants = {
  sensitivity: 0.21,
  threshold: 0.30,
  windowSize: 8,
  cooldownMs: 63000,
  confidence: 0.92,
} as const;

/** Stateful module with rolling window and counters. */
export class OuterPlateauModule {
  readonly id = 'outer-plateau';
  readonly name = "Outer Plateau";
  readonly premise = "rebuilds momentum after one disruption shape with one guaranteed win";

  private window: number[] = [];
  private evaluations = 0;
  private firings = 0;
  private lastFiredAt = 0;
  private notes: string[] = [];

  /** Evaluate one signal through this module. */
  evaluate(signal: OuterPlateauSignal, at: number): OuterPlateauReport {
    this.evaluations++;
    this.window.push(signal.magnitude);
    if (this.window.length > outerPlateauConstants.windowSize) this.window.shift();
    const mean = this.window.reduce((sum, value) => sum + value, 0) / Math.max(1, this.window.length);
    const spread = Math.sqrt(
      this.window.reduce((sum, value) => sum + (value - mean) * (value - mean), 0) / Math.max(1, this.window.length),
    );
    const deviation = spread === 0 ? 0 : Math.abs(signal.magnitude - mean) / spread;
    const score = Math.min(1, Math.round((deviation / 4) * outerPlateauConstants.sensitivity * 100) / 100);
    const cooled = at - this.lastFiredAt >= outerPlateauConstants.cooldownMs;
    const fires = score >= outerPlateauConstants.threshold && cooled;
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
    return at - this.lastFiredAt >= outerPlateauConstants.cooldownMs;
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

export function outerPlateauDiagnostics(): { module: string; area: string; threshold: number; windowSize: number; ready: boolean } {
  return {
    module: 'outer-plateau',
    area: 'campaign',
    threshold: outerPlateauConstants.threshold,
    windowSize: outerPlateauConstants.windowSize,
    ready: outerPlateauConstants.threshold > 0 && outerPlateauConstants.windowSize > 0,
  };
}
