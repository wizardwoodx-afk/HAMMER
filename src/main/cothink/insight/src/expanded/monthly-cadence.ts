/** One observed signal this module consumes. */
export interface MonthlyCadenceSignal {
  readonly id: string;
  readonly at: number;
  readonly source: string;
  readonly magnitude: number;
  readonly ok: boolean;
}

/** One module report for one signal. */
export interface MonthlyCadenceReport {
  readonly moduleId: string;
  readonly score: number;
  readonly fired: boolean;
  readonly note: string;
  readonly at: number;
}

/** Display name. */
export const monthlyCadenceName: string = "Monthly Cadence";
/** What this module watches or shapes. */
export const monthlyCadencePremise: string = "maps one quarter’s shape so season planning starts from evidence";
/** Area this module belongs to. */
export const monthlyCadenceArea: string = 'insight';

/** Tuning constants; deterministic per module id. */
export const monthlyCadenceConstants = {
  sensitivity: 0.21,
  threshold: 0.77,
  windowSize: 9,
  cooldownMs: 57000,
  confidence: 0.77,
} as const;

/** Stateful module with rolling window and counters. */
export class MonthlyCadenceModule {
  readonly id = 'monthly-cadence';
  readonly name = "Monthly Cadence";
  readonly premise = "maps one quarter’s shape so season planning starts from evidence";

  private window: number[] = [];
  private evaluations = 0;
  private firings = 0;
  private lastFiredAt = 0;
  private notes: string[] = [];

  /** Evaluate one signal through this module. */
  evaluate(signal: MonthlyCadenceSignal, at: number): MonthlyCadenceReport {
    this.evaluations++;
    this.window.push(signal.magnitude);
    if (this.window.length > monthlyCadenceConstants.windowSize) this.window.shift();
    const mean = this.window.reduce((sum, value) => sum + value, 0) / Math.max(1, this.window.length);
    const spread = Math.sqrt(
      this.window.reduce((sum, value) => sum + (value - mean) * (value - mean), 0) / Math.max(1, this.window.length),
    );
    const deviation = spread === 0 ? 0 : Math.abs(signal.magnitude - mean) / spread;
    const score = Math.min(1, Math.round((deviation / 4) * monthlyCadenceConstants.sensitivity * 100) / 100);
    const cooled = at - this.lastFiredAt >= monthlyCadenceConstants.cooldownMs;
    const fires = score >= monthlyCadenceConstants.threshold && cooled;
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
    return at - this.lastFiredAt >= monthlyCadenceConstants.cooldownMs;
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

export function monthlyCadenceDiagnostics(): { module: string; area: string; threshold: number; windowSize: number; ready: boolean } {
  return {
    module: 'monthly-cadence',
    area: 'insight',
    threshold: monthlyCadenceConstants.threshold,
    windowSize: monthlyCadenceConstants.windowSize,
    ready: monthlyCadenceConstants.threshold > 0 && monthlyCadenceConstants.windowSize > 0,
  };
}
