// Efficiency-band tracker (MASS 1.2–1.6x framing): monitors where the search
// population sits relative to the baseline efficiency ratio, detects plateau
// and band saturation, and drives early stopping decisions.

export interface EfficiencyBandConfig {
  readonly baselineEfficiency: number;
  readonly band: readonly [number, number]; // e.g. [1.2, 1.6]
  readonly plateauGenerations: number; // stop after N generations without improvement
  readonly plateauEpsilon: number;
}

export interface BandObservation {
  readonly generation: number;
  readonly ratio: number; // best scorePerKiloToken / baselineEfficiency
  readonly inBand: boolean;
  readonly aboveBand: boolean;
  readonly improved: boolean;
}

export interface PlateauDecision {
  readonly shouldStop: boolean;
  readonly reason?: 'plateau' | 'band-saturated';
  readonly generationsInBand: number;
}

export class EfficiencyBandTracker {
  private readonly config: EfficiencyBandConfig;
  private observations: BandObservation[] = [];
  private bestRatio = 0;
  private lastImprovementGeneration = 0;
  private consecutiveInBand = 0;

  constructor(config: EfficiencyBandConfig) {
    if (config.baselineEfficiency <= 0) {
      throw new Error('baselineEfficiency must be positive');
    }
    this.config = config;
  }

  /** Record the generation's best efficiency; returns the observation. */
  observe(generation: number, scorePerKiloToken: number): BandObservation {
    const ratio = scorePerKiloToken / this.config.baselineEfficiency;
    const improved = ratio > this.bestRatio + this.config.plateauEpsilon;
    if (improved) {
      this.bestRatio = ratio;
      this.lastImprovementGeneration = generation;
    }
    const obs: BandObservation = {
      generation,
      ratio,
      inBand: ratio >= this.config.band[0] && ratio <= this.config.band[1],
      aboveBand: ratio > this.config.band[1],
      improved,
    };
    this.observations.push(obs);
    this.consecutiveInBand = obs.inBand || obs.aboveBand ? this.consecutiveInBand + 1 : 0;
    return obs;
  }

  best(): BandObservation | undefined {
    return this.observations.reduce<BandObservation | undefined>(
      (best, o) => (!best || o.ratio > best.ratio ? o : best),
      undefined,
    );
  }

  history(): readonly BandObservation[] {
    return [...this.observations];
  }

  /** Current ratio of best observation vs baseline. */
  currentRatio(): number {
    return this.bestRatio;
  }

  /** Early-stop decision: plateau or sustained band saturation. */
  decideStop(generation: number): PlateauDecision {
    const plateau = generation - this.lastImprovementGeneration >= this.config.plateauGenerations;
    if (plateau && this.bestRatio > 0) {
      return { shouldStop: true, reason: 'plateau', generationsInBand: this.consecutiveInBand };
    }
    // band-saturated: above the target band for many generations — diminishing returns
    const aboveRun = this.observations.slice(-this.config.plateauGenerations);
    if (
      aboveRun.length === this.config.plateauGenerations &&
      aboveRun.every((o) => o.aboveBand)
    ) {
      return { shouldStop: true, reason: 'band-saturated', generationsInBand: this.consecutiveInBand };
    }
    return { shouldStop: false, generationsInBand: this.consecutiveInBand };
  }

  /** Ratio position summary for reports. */
  summarize(): { best: number; target: number; reached: boolean; observations: number } {
    return {
      best: this.bestRatio,
      target: this.config.band[0],
      reached: this.bestRatio >= this.config.band[0],
      observations: this.observations.length,
    };
  }
}
