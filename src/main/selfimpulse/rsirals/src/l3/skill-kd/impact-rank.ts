// SKILL-KD impact ranking: rank skills by measured impact — evidence strength
// (cluster size, mean quality), contrastive margin over negatives, and usage
// lift recorded after deployment. Produces a keep/prune decision list.

import type { SkillCandidate } from '../types.js';
import type { LibrarySkill } from '../ports.js';

export interface ImpactScore {
  readonly skillId: string;
  readonly evidenceStrength: number; // 0..1 cluster size + quality
  readonly contrastiveMargin: number; // 0..1 from quality gap evidence
  readonly usageLift?: number; // optional post-deployment lift
  readonly impact: number; // weighted blend
}

export interface ImpactWeights {
  readonly evidence: number;
  readonly contrast: number;
  readonly usage: number;
}

export const DEFAULT_IMPACT_WEIGHTS: ImpactWeights = { evidence: 0.4, contrast: 0.4, usage: 0.2 };

/**
 * Rank skills by impact. `usageLift` comes from telemetry keyed by skill id
 * (deployed skills that improved win-rate); missing lift falls back to the
 * cohort mean so it never biases toward unobserved skills.
 */
export function rankSkillImpact(
  skills: readonly SkillCandidate[],
  usageLifts: Readonly<Record<string, number>> = {},
  weights: ImpactWeights = DEFAULT_IMPACT_WEIGHTS,
): readonly (ImpactScore & { readonly candidate: SkillCandidate })[] {
  const lifts = Object.values(usageLifts);
  const defaultLift = lifts.length > 0
    ? lifts.reduce((s, v) => s + v, 0) / lifts.length
    : 0;

  const scored = skills.map((skill) => {
    const evidenceStrength = Math.min(1, Math.log2(1 + skill.clusterSize) / 3);
    const contrastiveMargin = skill.evidence.negativeCounterExample
      ? Math.max(0, Math.min(1, skill.evidence.meanQuality))
      : skill.evidence.meanQuality * 0.6; // unverified skills discounted
    const usageLift = usageLifts[skill.id] ?? defaultLift;
    const impact =
      weights.evidence * evidenceStrength +
      weights.contrast * contrastiveMargin +
      weights.usage * Math.max(0, Math.min(1, usageLift));
    return {
      skillId: skill.id,
      evidenceStrength,
      contrastiveMargin,
      usageLift: usageLifts[skill.id],
      impact,
      candidate: skill,
    };
  });
  return scored.sort((a, b) => b.impact - a.impact || a.skillId.localeCompare(b.skillId));
}

export interface PruneDecision {
  readonly keep: readonly string[];
  readonly prune: readonly { skillId: string; reason: string }[];
}

/**
 * Prune policy: keep top-N by impact; additionally force-prune skills below
 * the impact floor unless they are the only skill in their domain.
 */
export function pruneSkills(
  ranked: readonly (ImpactScore & { readonly candidate: SkillCandidate })[],
  options: { maxKeep: number; minImpact: number },
): PruneDecision {
  const keep: string[] = [];
  const prune: Array<{ skillId: string; reason: string }> = [];
  const domainCounts = new Map<string, number>();
  for (const r of ranked) {
    const d = r.candidate.domain ?? 'general';
    domainCounts.set(d, (domainCounts.get(d) ?? 0) + 1);
  }
  const keptDomains = new Set<string>();

  for (const r of ranked) {
    const domain = r.candidate.domain ?? 'general';
    const soleInDomain = domainCounts.get(domain) === 1;
    if (keep.length < options.maxKeep && (r.impact >= options.minImpact || soleInDomain)) {
      keep.push(r.skillId);
      keptDomains.add(domain);
      continue;
    }
    const reason = r.impact < options.minImpact
      ? (soleInDomain ? 'kept-as-domain-sole' : 'below-impact-floor')
      : 'beyond-max-keep';
    if (reason === 'kept-as-domain-sole') {
      keep.push(r.skillId);
    } else {
      prune.push({ skillId: r.skillId, reason });
    }
  }
  return { keep, prune };
}

/** Map library skills to candidate evidence for reporting/upsert payloads. */
export function evidenceForLibrarySkill(candidate: SkillCandidate): LibrarySkill['evidence'] {
  return {
    source: 'skill-kd',
    clusterSize: candidate.clusterSize,
    trajectoryIds: candidate.evidence.trajectoryIds,
    contrastiveRationale: candidate.evidence.contrastiveRationale,
    meanQuality: candidate.evidence.meanQuality,
  };
}
