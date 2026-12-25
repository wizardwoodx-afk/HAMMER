/** One observed signal this module consumes. */
export interface QuickSweepSignal {
  readonly id: string;
  readonly at: number;
  readonly source: string;
  readonly magnitude: number;
  readonly ok: boolean;
}

/** One module report for one signal. */
export interface QuickSweepReport {
  readonly moduleId: string;
  readonly score: number;
  readonly fired: boolean;
  readonly note: string;
  readonly at: number;
}

/** Display name. */
export const quickSweepName: string = "Quick Sweep";
/** What this module watches or shapes. */
export const quickSweepPremise: string = "composes one brief section so every sentence either cites or confesses";
/** Area this module belongs to. */
export const quickSweepArea: string = 'scout';

/** Tuning constants; deterministic per module id. */
export const quickSweepConstants = {
  sensitivity: 0.33,
  threshold: 0.45,
  windowSize: 12,
  cooldownMs: 31000,
  confidence: 0.65,
} as const;

/** Stateful module with rolling window and counters. */
export class QuickSweepModule {
  readonly id = 'quick-sweep';
  readonly name = "Quick Sweep";
  readonly premise = "composes one brief section so every sentence either cites or confesses";

  private window: number[] = [];
  private evaluations = 0;
  private firings = 0;
  private lastFiredAt = 0;
  private notes: string[] = [];

  /** Evaluate one signal through this module. */
  evaluate(signal: QuickSweepSignal, at: number): QuickSweepReport {
    this.evaluations++;
    this.window.push(signal.magnitude);
    if (this.window.length > quickSweepConstants.windowSize) this.window.shift();
    const mean = this.window.reduce((sum, value) => sum + value, 0) / Math.max(1, this.window.length);
    const spread = Math.sqrt(
      this.window.reduce((sum, value) => sum + (value - mean) * (value - mean), 0) / Math.max(1, this.window.length),
    );
    const deviation = spread === 0 ? 0 : Math.abs(signal.magnitude - mean) / spread;
    const score = Math.min(1, Math.round((deviation / 4) * quickSweepConstants.sensitivity * 100) / 100);
    const cooled = at - this.lastFiredAt >= quickSweepConstants.cooldownMs;
    const fires = score >= quickSweepConstants.threshold && cooled;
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
    return at - this.lastFiredAt >= quickSweepConstants.cooldownMs;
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

export function quickSweepDiagnostics(): { module: string; area: string; threshold: number; windowSize: number; ready: boolean } {
  return {
    module: 'quick-sweep',
    area: 'scout',
    threshold: quickSweepConstants.threshold,
    windowSize: quickSweepConstants.windowSize,
    ready: quickSweepConstants.threshold > 0 && quickSweepConstants.windowSize > 0,
  };
}
