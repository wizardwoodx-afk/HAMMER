/** One observed signal this module consumes. */
export interface LightPushSignal {
  readonly id: string;
  readonly at: number;
  readonly source: string;
  readonly magnitude: number;
  readonly ok: boolean;
}

/** One module report for one signal. */
export interface LightPushReport {
  readonly moduleId: string;
  readonly score: number;
  readonly fired: boolean;
  readonly note: string;
  readonly at: number;
}

/** Display name. */
export const lightPushName: string = "Light Push";
/** What this module watches or shapes. */
export const lightPushPremise: string = "closes one campaign season with receipts so lessons compound instead of evaporating";
/** Area this module belongs to. */
export const lightPushArea: string = 'campaign';

/** Tuning constants; deterministic per module id. */
export const lightPushConstants = {
  sensitivity: 0.27,
  threshold: 0.79,
  windowSize: 12,
  cooldownMs: 58000,
  confidence: 0.55,
} as const;

/** Stateful module with rolling window and counters. */
export class LightPushModule {
  readonly id = 'light-push';
  readonly name = "Light Push";
  readonly premise = "closes one campaign season with receipts so lessons compound instead of evaporating";

  private window: number[] = [];
  private evaluations = 0;
  private firings = 0;
  private lastFiredAt = 0;
  private notes: string[] = [];

  /** Evaluate one signal through this module. */
  evaluate(signal: LightPushSignal, at: number): LightPushReport {
    this.evaluations++;
    this.window.push(signal.magnitude);
    if (this.window.length > lightPushConstants.windowSize) this.window.shift();
    const mean = this.window.reduce((sum, value) => sum + value, 0) / Math.max(1, this.window.length);
    const spread = Math.sqrt(
      this.window.reduce((sum, value) => sum + (value - mean) * (value - mean), 0) / Math.max(1, this.window.length),
    );
    const deviation = spread === 0 ? 0 : Math.abs(signal.magnitude - mean) / spread;
    const score = Math.min(1, Math.round((deviation / 4) * lightPushConstants.sensitivity * 100) / 100);
    const cooled = at - this.lastFiredAt >= lightPushConstants.cooldownMs;
    const fires = score >= lightPushConstants.threshold && cooled;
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
    return at - this.lastFiredAt >= lightPushConstants.cooldownMs;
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

export function lightPushDiagnostics(): { module: string; area: string; threshold: number; windowSize: number; ready: boolean } {
  return {
    module: 'light-push',
    area: 'campaign',
    threshold: lightPushConstants.threshold,
    windowSize: lightPushConstants.windowSize,
    ready: lightPushConstants.threshold > 0 && lightPushConstants.windowSize > 0,
  };
}
