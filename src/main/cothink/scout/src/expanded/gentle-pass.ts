/** One observed signal this module consumes. */
export interface GentlePassSignal {
  readonly id: string;
  readonly at: number;
  readonly source: string;
  readonly magnitude: number;
  readonly ok: boolean;
}

/** One module report for one signal. */
export interface GentlePassReport {
  readonly moduleId: string;
  readonly score: number;
  readonly fired: boolean;
  readonly note: string;
  readonly at: number;
}

/** Display name. */
export const gentlePassName: string = "Gentle Pass";
/** What this module watches or shapes. */
export const gentlePassPremise: string = "gathers one source class with the pacing that keeps the engine a polite guest";
/** Area this module belongs to. */
export const gentlePassArea: string = 'scout';

/** Tuning constants; deterministic per module id. */
export const gentlePassConstants = {
  sensitivity: 0.86,
  threshold: 0.71,
  windowSize: 7,
  cooldownMs: 20000,
  confidence: 0.79,
} as const;

/** Stateful module with rolling window and counters. */
export class GentlePassModule {
  readonly id = 'gentle-pass';
  readonly name = "Gentle Pass";
  readonly premise = "gathers one source class with the pacing that keeps the engine a polite guest";

  private window: number[] = [];
  private evaluations = 0;
  private firings = 0;
  private lastFiredAt = 0;
  private notes: string[] = [];

  /** Evaluate one signal through this module. */
  evaluate(signal: GentlePassSignal, at: number): GentlePassReport {
    this.evaluations++;
    this.window.push(signal.magnitude);
    if (this.window.length > gentlePassConstants.windowSize) this.window.shift();
    const mean = this.window.reduce((sum, value) => sum + value, 0) / Math.max(1, this.window.length);
    const spread = Math.sqrt(
      this.window.reduce((sum, value) => sum + (value - mean) * (value - mean), 0) / Math.max(1, this.window.length),
    );
    const deviation = spread === 0 ? 0 : Math.abs(signal.magnitude - mean) / spread;
    const score = Math.min(1, Math.round((deviation / 4) * gentlePassConstants.sensitivity * 100) / 100);
    const cooled = at - this.lastFiredAt >= gentlePassConstants.cooldownMs;
    const fires = score >= gentlePassConstants.threshold && cooled;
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
    return at - this.lastFiredAt >= gentlePassConstants.cooldownMs;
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

export function gentlePassDiagnostics(): { module: string; area: string; threshold: number; windowSize: number; ready: boolean } {
  return {
    module: 'gentle-pass',
    area: 'scout',
    threshold: gentlePassConstants.threshold,
    windowSize: gentlePassConstants.windowSize,
    ready: gentlePassConstants.threshold > 0 && gentlePassConstants.windowSize > 0,
  };
}
