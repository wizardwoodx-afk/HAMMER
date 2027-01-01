/** One observed signal this module consumes. */
export interface CoreAtlasSignal {
  readonly id: string;
  readonly at: number;
  readonly source: string;
  readonly magnitude: number;
  readonly ok: boolean;
}

/** One module report for one signal. */
export interface CoreAtlasReport {
  readonly moduleId: string;
  readonly score: number;
  readonly fired: boolean;
  readonly note: string;
  readonly at: number;
}

/** Display name. */
export const coreAtlasName: string = "Core Atlas";
/** What this module watches or shapes. */
export const coreAtlasPremise: string = "maps one quarter’s shape so season planning starts from evidence";
/** Area this module belongs to. */
export const coreAtlasArea: string = 'insight';

/** Tuning constants; deterministic per module id. */
export const coreAtlasConstants = {
  sensitivity: 0.15,
  threshold: 0.75,
  windowSize: 12,
  cooldownMs: 33000,
  confidence: 0.70,
} as const;

/** Stateful module with rolling window and counters. */
export class CoreAtlasModule {
  readonly id = 'core-atlas';
  readonly name = "Core Atlas";
  readonly premise = "maps one quarter’s shape so season planning starts from evidence";

  private window: number[] = [];
  private evaluations = 0;
  private firings = 0;
  private lastFiredAt = 0;
  private notes: string[] = [];

  /** Evaluate one signal through this module. */
  evaluate(signal: CoreAtlasSignal, at: number): CoreAtlasReport {
    this.evaluations++;
    this.window.push(signal.magnitude);
    if (this.window.length > coreAtlasConstants.windowSize) this.window.shift();
    const mean = this.window.reduce((sum, value) => sum + value, 0) / Math.max(1, this.window.length);
    const spread = Math.sqrt(
      this.window.reduce((sum, value) => sum + (value - mean) * (value - mean), 0) / Math.max(1, this.window.length),
    );
    const deviation = spread === 0 ? 0 : Math.abs(signal.magnitude - mean) / spread;
    const score = Math.min(1, Math.round((deviation / 4) * coreAtlasConstants.sensitivity * 100) / 100);
    const cooled = at - this.lastFiredAt >= coreAtlasConstants.cooldownMs;
    const fires = score >= coreAtlasConstants.threshold && cooled;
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
    return at - this.lastFiredAt >= coreAtlasConstants.cooldownMs;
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

export function coreAtlasDiagnostics(): { module: string; area: string; threshold: number; windowSize: number; ready: boolean } {
  return {
    module: 'core-atlas',
    area: 'insight',
    threshold: coreAtlasConstants.threshold,
    windowSize: coreAtlasConstants.windowSize,
    ready: coreAtlasConstants.threshold > 0 && coreAtlasConstants.windowSize > 0,
  };
}
