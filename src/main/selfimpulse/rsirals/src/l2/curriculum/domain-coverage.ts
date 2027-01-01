/**
 * Domain coverage tracker for the curriculum: monitors how sampling effort is
 * distributed across task domains versus a target distribution, flags
 * under-covered domains, and proposes per-domain weight corrections for the
 * next scheduler round. Complements band sampling (which balances by success
 * rate) by balancing effort by domain — together they prevent two orthogonal
 * skews (too-easy tasks, too-narrow domains).
 */
import { CurriculumError } from '../errors.js';

export interface DomainCoverageConfig {
  /** Target share per domain (missing domains get the uniform residual). */
  readonly targetShares: Readonly<Record<string, number>>;
  /** Coverage deviation above which a domain is flagged under-covered. */
  readonly underCoveredTolerance: number;
  /** Weight correction gain (how aggressively to rebalance). */
  readonly correctionGain: number;
  /** Clamp for corrected weights (safety against runaway rebalancing). */
  readonly maxWeight: number;
}

export const DEFAULT_DOMAIN_COVERAGE_CONFIG: DomainCoverageConfig = {
  targetShares: {},
  underCoveredTolerance: 0.05,
  correctionGain: 0.5,
  maxWeight: 4,
};

export interface DomainUsage {
  readonly domain: string;
  /** Number of tasks sampled from this domain in the window. */
  readonly sampled: number;
}

export interface DomainCoverageRow {
  readonly domain: string;
  readonly observedShare: number;
  readonly targetShare: number;
  readonly deviation: number;
  readonly underCovered: boolean;
  /** Proposed multiplicative correction to the domain's sampling weight. */
  readonly weightCorrection: number;
}

export interface DomainCoverageReport {
  readonly rows: readonly DomainCoverageRow[];
  /** Total-variation distance between observed and target distributions. */
  readonly tvDistance: number;
  readonly underCoveredDomains: readonly string[];
}

/** Validating config: target shares must lie in [0,1] and sum ≤ 1. */
export function validateCoverageConfig(config: DomainCoverageConfig): void {
  const values = Object.values(config.targetShares);
  const sum = values.reduce((a, b) => a + b, 0);
  if (values.some((v) => v < 0 || v > 1) || sum > 1 + 1e-9) {
    throw new CurriculumError('targetShares must lie in [0,1] and sum to ≤ 1');
  }
}

/**
 * Builds the coverage report over a sampling window. Domains appearing in the
 * window but absent from the targets get a uniform slice of the residual
 * target mass; target-only domains appear with observed share 0.
 */
export function coverageReport(usage: readonly DomainUsage[], config: Partial<DomainCoverageConfig> = {}): DomainCoverageReport {
  const cfg = { ...DEFAULT_DOMAIN_COVERAGE_CONFIG, ...config };
  validateCoverageConfig(cfg);
  const totalSampled = usage.reduce((a, u) => a + u.sampled, 0);
  const domains = new Set<string>([...Object.keys(cfg.targetShares), ...usage.map((u) => u.domain)]);
  // Residual target mass for domains not explicitly targeted.
  const targetedSum = Object.values(cfg.targetShares).reduce((a, b) => a + b, 0);
  const untargeted = [...domains].filter((d) => cfg.targetShares[d] === undefined);
  const residualShare = untargeted.length > 0 ? (1 - targetedSum) / untargeted.length : 0;

  const rows: DomainCoverageRow[] = [...domains].sort().map((domain) => {
    const sampled = usage.find((u) => u.domain === domain)?.sampled ?? 0;
    const observedShare = totalSampled === 0 ? 0 : sampled / totalSampled;
    const targetShare = cfg.targetShares[domain] ?? residualShare;
    const deviation = targetShare - observedShare; // positive = under-covered
    const underCovered = deviation > cfg.underCoveredTolerance;
    const weightCorrection = underCovered
      ? Math.min(cfg.maxWeight, 1 + cfg.correctionGain * (deviation / Math.max(targetShare, 1e-9)))
      : 1;
    return { domain, observedShare, targetShare, deviation, underCovered, weightCorrection };
  });

  const tvDistance = rows.reduce((a, r) => a + Math.abs(r.observedShare - r.targetShare), 0) / 2;
  return {
    rows,
    tvDistance,
    underCoveredDomains: rows.filter((r) => r.underCovered).map((r) => r.domain),
  };
}

/**
 * Applies the coverage corrections onto a base weight map (e.g. the scheduler's
 * current per-domain weights) and renormalizes to sum 1.
 */
export function applyCoverageCorrections(
  baseWeights: Readonly<Record<string, number>>,
  report: DomainCoverageReport,
): Record<string, number> {
  const corrected: Record<string, number> = {};
  for (const [domain, weight] of Object.entries(baseWeights)) {
    const row = report.rows.find((r) => r.domain === domain);
    corrected[domain] = weight * (row?.weightCorrection ?? 1);
  }
  const sum = Object.values(corrected).reduce((a, b) => a + b, 0);
  if (sum <= 0) throw new CurriculumError('corrected weights sum to zero');
  for (const domain of Object.keys(corrected)) corrected[domain] /= sum;
  return corrected;
}
