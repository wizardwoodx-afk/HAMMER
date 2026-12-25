/** One observed signal this module consumes. */
export interface EveningMapSignal {
  readonly id: string;
  readonly at: number;
  readonly source: string;
  readonly magnitude: number;
  readonly ok: boolean;
}

/** One module report for one signal. */
export interface EveningMapReport {
  readonly moduleId: string;
  readonly score: number;
  readonly fired: boolean;
  readonly note: string;
  readonly at: number;
}

/** Display name. */
export const eveningMapName: string = "Evening Map";
/** What this module watches or shapes. */
export const eveningMapPremise: string = "maps one topic’s source landscape so future briefs start ahead";
/** Area this module belongs to. */
export const eveningMapArea: string = 'scout';

/** Tuning constants; deterministic per module id. */
export const eveningMapConstants = {
  sensitivity: 0.23,
  threshold: 0.59,
  windowSize: 12,
  cooldownMs: 18000,
  confidence: 0.61,
} as const;

/** Stateful module with rolling window and counters. */
export class EveningMapModule {
  readonly id = 'evening-map';
  readonly name = "Evening Map";
  readonly premise = "maps one topic’s source landscape so future briefs start ahead";

  private window: number[] = [];
  private evaluations = 0;
  private firings = 0;
  private lastFiredAt = 0;
  private notes: string[] = [];

  /** Evaluate one signal through this module. */
  evaluate(signal: EveningMapSignal, at: number): EveningMapReport {
    this.evaluations++;
    this.window.push(signal.magnitude);
    if (this.window.length > eveningMapConstants.windowSize) this.window.shift();
    const mean = this.window.reduce((sum, value) => sum + value, 0) / Math.max(1, this.window.length);
    const spread = Math.sqrt(
      this.window.reduce((sum, value) => sum + (value - mean) * (value - mean), 0) / Math.max(1, this.window.length),
    );
    const deviation = spread === 0 ? 0 : Math.abs(signal.magnitude - mean) / spread;
    const score = Math.min(1, Math.round((deviation / 4) * eveningMapConstants.sensitivity * 100) / 100);
    const cooled = at - this.lastFiredAt >= eveningMapConstants.cooldownMs;
    const fires = score >= eveningMapConstants.threshold && cooled;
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
    return at - this.lastFiredAt >= eveningMapConstants.cooldownMs;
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

export function eveningMapDiagnostics(): { module: string; area: string; threshold: number; windowSize: number; ready: boolean } {
  return {
    module: 'evening-map',
    area: 'scout',
    threshold: eveningMapConstants.threshold,
    windowSize: eveningMapConstants.windowSize,
    ready: eveningMapConstants.threshold > 0 && eveningMapConstants.windowSize > 0,
  };
}
