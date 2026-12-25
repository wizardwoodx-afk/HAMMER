/** One observed signal this module consumes. */
export interface EveningLensSignal {
  readonly id: string;
  readonly at: number;
  readonly source: string;
  readonly magnitude: number;
  readonly ok: boolean;
}

/** One module report for one signal. */
export interface EveningLensReport {
  readonly moduleId: string;
  readonly score: number;
  readonly fired: boolean;
  readonly note: string;
  readonly at: number;
}

/** Display name. */
export const eveningLensName: string = "Evening Lens";
/** What this module watches or shapes. */
export const eveningLensPremise: string = "verifies one claim class with the corroboration its risk deserves";
/** Area this module belongs to. */
export const eveningLensArea: string = 'scout';

/** Tuning constants; deterministic per module id. */
export const eveningLensConstants = {
  sensitivity: 0.31,
  threshold: 0.43,
  windowSize: 6,
  cooldownMs: 77000,
  confidence: 0.94,
} as const;

/** Stateful module with rolling window and counters. */
export class EveningLensModule {
  readonly id = 'evening-lens';
  readonly name = "Evening Lens";
  readonly premise = "verifies one claim class with the corroboration its risk deserves";

  private window: number[] = [];
  private evaluations = 0;
  private firings = 0;
  private lastFiredAt = 0;
  private notes: string[] = [];

  /** Evaluate one signal through this module. */
  evaluate(signal: EveningLensSignal, at: number): EveningLensReport {
    this.evaluations++;
    this.window.push(signal.magnitude);
    if (this.window.length > eveningLensConstants.windowSize) this.window.shift();
    const mean = this.window.reduce((sum, value) => sum + value, 0) / Math.max(1, this.window.length);
    const spread = Math.sqrt(
      this.window.reduce((sum, value) => sum + (value - mean) * (value - mean), 0) / Math.max(1, this.window.length),
    );
    const deviation = spread === 0 ? 0 : Math.abs(signal.magnitude - mean) / spread;
    const score = Math.min(1, Math.round((deviation / 4) * eveningLensConstants.sensitivity * 100) / 100);
    const cooled = at - this.lastFiredAt >= eveningLensConstants.cooldownMs;
    const fires = score >= eveningLensConstants.threshold && cooled;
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
    return at - this.lastFiredAt >= eveningLensConstants.cooldownMs;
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

export function eveningLensDiagnostics(): { module: string; area: string; threshold: number; windowSize: number; ready: boolean } {
  return {
    module: 'evening-lens',
    area: 'scout',
    threshold: eveningLensConstants.threshold,
    windowSize: eveningLensConstants.windowSize,
    ready: eveningLensConstants.threshold > 0 && eveningLensConstants.windowSize > 0,
  };
}
