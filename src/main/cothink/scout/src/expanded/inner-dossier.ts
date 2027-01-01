/** One observed signal this module consumes. */
export interface InnerDossierSignal {
  readonly id: string;
  readonly at: number;
  readonly source: string;
  readonly magnitude: number;
  readonly ok: boolean;
}

/** One module report for one signal. */
export interface InnerDossierReport {
  readonly moduleId: string;
  readonly score: number;
  readonly fired: boolean;
  readonly note: string;
  readonly at: number;
}

/** Display name. */
export const innerDossierName: string = "Inner Dossier";
/** What this module watches or shapes. */
export const innerDossierPremise: string = "packages one research artifact for the portability runtime with consent intact";
/** Area this module belongs to. */
export const innerDossierArea: string = 'scout';

/** Tuning constants; deterministic per module id. */
export const innerDossierConstants = {
  sensitivity: 0.46,
  threshold: 0.47,
  windowSize: 12,
  cooldownMs: 61000,
  confidence: 0.70,
} as const;

/** Stateful module with rolling window and counters. */
export class InnerDossierModule {
  readonly id = 'inner-dossier';
  readonly name = "Inner Dossier";
  readonly premise = "packages one research artifact for the portability runtime with consent intact";

  private window: number[] = [];
  private evaluations = 0;
  private firings = 0;
  private lastFiredAt = 0;
  private notes: string[] = [];

  /** Evaluate one signal through this module. */
  evaluate(signal: InnerDossierSignal, at: number): InnerDossierReport {
    this.evaluations++;
    this.window.push(signal.magnitude);
    if (this.window.length > innerDossierConstants.windowSize) this.window.shift();
    const mean = this.window.reduce((sum, value) => sum + value, 0) / Math.max(1, this.window.length);
    const spread = Math.sqrt(
      this.window.reduce((sum, value) => sum + (value - mean) * (value - mean), 0) / Math.max(1, this.window.length),
    );
    const deviation = spread === 0 ? 0 : Math.abs(signal.magnitude - mean) / spread;
    const score = Math.min(1, Math.round((deviation / 4) * innerDossierConstants.sensitivity * 100) / 100);
    const cooled = at - this.lastFiredAt >= innerDossierConstants.cooldownMs;
    const fires = score >= innerDossierConstants.threshold && cooled;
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
    return at - this.lastFiredAt >= innerDossierConstants.cooldownMs;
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

export function innerDossierDiagnostics(): { module: string; area: string; threshold: number; windowSize: number; ready: boolean } {
  return {
    module: 'inner-dossier',
    area: 'scout',
    threshold: innerDossierConstants.threshold,
    windowSize: innerDossierConstants.windowSize,
    ready: innerDossierConstants.threshold > 0 && innerDossierConstants.windowSize > 0,
  };
}
