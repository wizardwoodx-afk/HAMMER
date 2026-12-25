/** One observed signal this module consumes. */
export interface StrictSalvageSignal {
  readonly id: string;
  readonly at: number;
  readonly source: string;
  readonly magnitude: number;
  readonly ok: boolean;
}

/** One module report for one signal. */
export interface StrictSalvageReport {
  readonly moduleId: string;
  readonly score: number;
  readonly fired: boolean;
  readonly note: string;
  readonly at: number;
}

/** Display name. */
export const strictSalvageName: string = "Strict Salvage";
/** What this module watches or shapes. */
export const strictSalvagePremise: string = "triages one stall class into pause, slow, restart, or retire with reasons";
/** Area this module belongs to. */
export const strictSalvageArea: string = 'campaign';

/** Tuning constants; deterministic per module id. */
export const strictSalvageConstants = {
  sensitivity: 0.31,
  threshold: 0.51,
  windowSize: 12,
  cooldownMs: 53000,
  confidence: 0.56,
} as const;

/** Stateful module with rolling window and counters. */
export class StrictSalvageModule {
  readonly id = 'strict-salvage';
  readonly name = "Strict Salvage";
  readonly premise = "triages one stall class into pause, slow, restart, or retire with reasons";

  private window: number[] = [];
  private evaluations = 0;
  private firings = 0;
  private lastFiredAt = 0;
  private notes: string[] = [];

  /** Evaluate one signal through this module. */
  evaluate(signal: StrictSalvageSignal, at: number): StrictSalvageReport {
    this.evaluations++;
    this.window.push(signal.magnitude);
    if (this.window.length > strictSalvageConstants.windowSize) this.window.shift();
    const mean = this.window.reduce((sum, value) => sum + value, 0) / Math.max(1, this.window.length);
    const spread = Math.sqrt(
      this.window.reduce((sum, value) => sum + (value - mean) * (value - mean), 0) / Math.max(1, this.window.length),
    );
    const deviation = spread === 0 ? 0 : Math.abs(signal.magnitude - mean) / spread;
    const score = Math.min(1, Math.round((deviation / 4) * strictSalvageConstants.sensitivity * 100) / 100);
    const cooled = at - this.lastFiredAt >= strictSalvageConstants.cooldownMs;
    const fires = score >= strictSalvageConstants.threshold && cooled;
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
    return at - this.lastFiredAt >= strictSalvageConstants.cooldownMs;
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

export function strictSalvageDiagnostics(): { module: string; area: string; threshold: number; windowSize: number; ready: boolean } {
  return {
    module: 'strict-salvage',
    area: 'campaign',
    threshold: strictSalvageConstants.threshold,
    windowSize: strictSalvageConstants.windowSize,
    ready: strictSalvageConstants.threshold > 0 && strictSalvageConstants.windowSize > 0,
  };
}
