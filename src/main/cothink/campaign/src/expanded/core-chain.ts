/** One observed signal this module consumes. */
export interface CoreChainSignal {
  readonly id: string;
  readonly at: number;
  readonly source: string;
  readonly magnitude: number;
  readonly ok: boolean;
}

/** One module report for one signal. */
export interface CoreChainReport {
  readonly moduleId: string;
  readonly score: number;
  readonly fired: boolean;
  readonly note: string;
  readonly at: number;
}

/** Display name. */
export const coreChainName: string = "Core Chain";
/** What this module watches or shapes. */
export const coreChainPremise: string = "triages one stall class into pause, slow, restart, or retire with reasons";
/** Area this module belongs to. */
export const coreChainArea: string = 'campaign';

/** Tuning constants; deterministic per module id. */
export const coreChainConstants = {
  sensitivity: 0.56,
  threshold: 0.79,
  windowSize: 12,
  cooldownMs: 15000,
  confidence: 0.80,
} as const;

/** Stateful module with rolling window and counters. */
export class CoreChainModule {
  readonly id = 'core-chain';
  readonly name = "Core Chain";
  readonly premise = "triages one stall class into pause, slow, restart, or retire with reasons";

  private window: number[] = [];
  private evaluations = 0;
  private firings = 0;
  private lastFiredAt = 0;
  private notes: string[] = [];

  /** Evaluate one signal through this module. */
  evaluate(signal: CoreChainSignal, at: number): CoreChainReport {
    this.evaluations++;
    this.window.push(signal.magnitude);
    if (this.window.length > coreChainConstants.windowSize) this.window.shift();
    const mean = this.window.reduce((sum, value) => sum + value, 0) / Math.max(1, this.window.length);
    const spread = Math.sqrt(
      this.window.reduce((sum, value) => sum + (value - mean) * (value - mean), 0) / Math.max(1, this.window.length),
    );
    const deviation = spread === 0 ? 0 : Math.abs(signal.magnitude - mean) / spread;
    const score = Math.min(1, Math.round((deviation / 4) * coreChainConstants.sensitivity * 100) / 100);
    const cooled = at - this.lastFiredAt >= coreChainConstants.cooldownMs;
    const fires = score >= coreChainConstants.threshold && cooled;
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
    return at - this.lastFiredAt >= coreChainConstants.cooldownMs;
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

export function coreChainDiagnostics(): { module: string; area: string; threshold: number; windowSize: number; ready: boolean } {
  return {
    module: 'core-chain',
    area: 'campaign',
    threshold: coreChainConstants.threshold,
    windowSize: coreChainConstants.windowSize,
    ready: coreChainConstants.threshold > 0 && coreChainConstants.windowSize > 0,
  };
}
