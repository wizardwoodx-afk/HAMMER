// Genome rating model: Elo-style online ratings over workflow genomes from
// pairwise task results — a cheaper signal than full-batch re-evaluation.

import type { WorkflowEvaluation } from '../types.js';

export interface EloEntry {
  readonly genomeId: string;
  rating: number;
  wins: number;
  losses: number;
  draws: number;
}

export interface EloConfig {
  readonly k: number; // K-factor, default 24
  readonly initialRating: number; // default 1000
}

const DEFAULT_ELO: Readonly<EloConfig> = { k: 24, initialRating: 1000 };

export class GenomeElo {
  private readonly entries = new Map<string, EloEntry>();
  private readonly config: EloConfig;

  constructor(config: Partial<EloConfig> = {}) {
    this.config = { ...DEFAULT_ELO, ...config };
  }

  private entry(genomeId: string): EloEntry {
    let e = this.entries.get(genomeId);
    if (!e) {
      e = { genomeId, rating: this.config.initialRating, wins: 0, losses: 0, draws: 0 };
      this.entries.set(genomeId, e);
    }
    return e;
  }

  /** Record a match. Score in [0,1]: 1 = a wins, 0 = b wins, 0.5 = draw. */
  recordMatch(genomeA: string, genomeB: string, score: number): { a: EloEntry; b: EloEntry } {
    const a = this.entry(genomeA);
    const b = this.entry(genomeB);
    const expected = 1 / (1 + 10 ** ((b.rating - a.rating) / 400));
    const clamped = Math.min(1, Math.max(0, score));
    const delta = this.config.k * (clamped - expected);
    a.rating += delta;
    b.rating -= delta;
    if (clamped > 0.6) {
      a.wins++;
      b.losses++;
    } else if (clamped < 0.4) {
      a.losses++;
      b.wins++;
    } else {
      a.draws++;
      b.draws++;
    }
    return { a, b };
  }

  /** Record a genome vs a fixed baseline rating. */
  recordVsBaseline(genomeId: string, baselineRating: number, score: number): EloEntry {
    const baselineId = `__baseline_${baselineRating}`;
    return this.recordMatch(genomeId, baselineId, score).a;
  }

  rating(genomeId: string): number {
    return this.entry(genomeId).rating;
  }

  leaderboard(): readonly EloEntry[] {
    return [...this.entries.values()]
      .filter((e) => !e.genomeId.startsWith('__baseline'))
      .sort((a, b) => b.rating - a.rating);
  }

  /** Seed ratings from full-batch evaluations (efficiency-weighted). */
  seedFromEvaluation(evaluation: WorkflowEvaluation, weight = 1): EloEntry {
    const e = this.entry(evaluation.genomeId);
    // Map score 0..1 to ±200 rating points.
    e.rating += Math.round((evaluation.score - 0.5) * 400 * weight);
    return e;
  }

  /** Win probability of a over b under current ratings. */
  expectedScore(genomeA: string, genomeB: string): number {
    const a = this.entry(genomeA);
    const b = this.entry(genomeB);
    return 1 / (1 + 10 ** ((b.rating - a.rating) / 400));
  }

  size(): number {
    return this.entries.size;
  }
}

/** Head-to-head evaluation summary over paired task scores. */
export interface HeadToHeadSummary {
  readonly aWins: number;
  readonly bWins: number;
  readonly ties: number;
  readonly meanDelta: number;
  readonly significantAt: number; // one-sided paired sign-test p-approx
}

export function headToHead(scoresA: readonly number[], scoresB: readonly number[]): HeadToHeadSummary {
  const n = Math.min(scoresA.length, scoresB.length);
  let aWins = 0;
  let bWins = 0;
  let ties = 0;
  let deltaSum = 0;
  for (let i = 0; i < n; i++) {
    const d = scoresA[i] - scoresB[i];
    deltaSum += d;
    if (d > 1e-9) aWins++;
    else if (d < -1e-9) bWins++;
    else ties++;
  }
  // Normal-approximation sign test on non-tied pairs.
  const nonTies = aWins + bWins;
  const p = nonTies > 0 ? oneSidedSignTest(aWins, nonTies) : 1;
  return {
    aWins,
    bWins,
    ties,
    meanDelta: n > 0 ? deltaSum / n : 0,
    significantAt: p,
  };
}

function oneSidedSignTest(wins: number, nonTies: number): number {
  // p ≈ P(X >= wins) with X ~ Binomial(nonTies, 0.5), normal approx.
  const mean = nonTies / 2;
  const sd = Math.sqrt(nonTies) / 2;
  if (sd === 0) return wins >= nonTies ? 0.5 : 1;
  const z = (wins - mean) / sd;
  return 0.5 * erfc(z / Math.SQRT2);
}

function erfc(x: number): number {
  // Abramowitz-Stegun 7.1.26 approximation.
  const t = 1 / (1 + 0.3275911 * Math.abs(x));
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592)
    * t * Math.exp(-x * x);
  return x >= 0 ? y : 2 - y;
}
