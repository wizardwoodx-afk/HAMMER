/** One observed signal this module consumes. */
export interface RapidDossierSignal {
  readonly id: string;
  readonly at: number;
  readonly source: string;
  readonly magnitude: number;
  readonly ok: boolean;
}

/** One module report for one signal. */
export interface RapidDossierReport {
  readonly moduleId: string;
  readonly score: number;
  readonly fired: boolean;
  readonly note: string;
  readonly at: number;
}

/** Display name. */
export const rapidDossierName: string = "Rapid Dossier";
/** What this module watches or shapes. */
export const rapidDossierPremise: string = "refreshes one brief class inside its half-life so age never surprises";
/** Area this module belongs to. */
export const rapidDossierArea: string = 'scout';

/** Tuning constants; deterministic per module id. */
export const rapidDossierConstants = {
  sensitivity: 0.45,
  threshold: 0.73,
  windowSize: 10,
  cooldownMs: 59000,
  confidence: 0.92,
} as const;

/** Stateful module with rolling window and counters. */
export class RapidDossierModule {
  readonly id = 'rapid-dossier';
  readonly name = "Rapid Dossier";
  readonly premise = "refreshes one brief class inside its half-life so age never surprises";

  private window: number[] = [];
  private evaluations = 0;
  private firings = 0;
  private lastFiredAt = 0;
  private notes: string[] = [];

  /** Evaluate one signal through this module. */
  evaluate(signal: RapidDossierSignal, at: number): RapidDossierReport {
    this.evaluations++;
    this.window.push(signal.magnitude);
    if (this.window.length > rapidDossierConstants.windowSize) this.window.shift();
    const mean = this.window.reduce((sum, value) => sum + value, 0) / Math.max(1, this.window.length);
    const spread = Math.sqrt(
      this.window.reduce((sum, value) => sum + (value - mean) * (value - mean), 0) / Math.max(1, this.window.length),
    );
    const deviation = spread === 0 ? 0 : Math.abs(signal.magnitude - mean) / spread;
    const score = Math.min(1, Math.round((deviation / 4) * rapidDossierConstants.sensitivity * 100) / 100);
    const cooled = at - this.lastFiredAt >= rapidDossierConstants.cooldownMs;
    const fires = score >= rapidDossierConstants.threshold && cooled;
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
    return at - this.lastFiredAt >= rapidDossierConstants.cooldownMs;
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

export function rapidDossierDiagnostics(): { module: string; area: string; threshold: number; windowSize: number; ready: boolean } {
  return {
    module: 'rapid-dossier',
    area: 'scout',
    threshold: rapidDossierConstants.threshold,
    windowSize: rapidDossierConstants.windowSize,
    ready: rapidDossierConstants.threshold > 0 && rapidDossierConstants.windowSize > 0,
  };
}
