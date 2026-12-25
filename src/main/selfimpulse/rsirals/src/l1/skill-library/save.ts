/**
 * SAGE Save operation (arXiv:2512.17102) — the promotion policy: a skill only
 * becomes `active` (saved into the durable library) when it passes structural
 * validation AND has supporting evidence episodes. Includes evidence
 * bookkeeping (EvidenceLedger) so promotion decisions are auditable.
 */
import { SkillSaveRejectedError, SkillValidationFailedError } from '../errors.js';
import { clamp, nowIso, contentDigest } from '../utils.js';
import type { EpisodeRecord } from '../schemas/episode.js';
import type { SkillEntry, SkillStatus } from '../schemas/skill.js';
import type { SkillProposal } from '../reflection/skill-candidate.js';
import type { SkillRegistry } from './registry.js';

export interface SavePolicy {
  /** Minimum distinct evidence episodes required. */
  minEvidenceEpisodes?: number;
  /** Minimum success rate among evidence episodes (when outcomes known). */
  minEvidenceSuccessRate?: number;
  /** Minimum model/extractor confidence. */
  minConfidence?: number;
  /** Require at least one success episode in the evidence set. */
  requireSuccessEvidence?: boolean;
  /** Reject procedures that look episode-specific (contain ids/paths/urls). */
  rejectEpisodeSpecific?: boolean;
  /** Max body length in chars. */
  maxBodyChars?: number;
}

export const DEFAULT_SAVE_POLICY: Required<SavePolicy> = {
  minEvidenceEpisodes: 1,
  minEvidenceSuccessRate: 0,
  minConfidence: 0.25,
  // Default off: failure-origin skills legitimately save with failure-only
  // evidence (the lesson is the artifact). Strict deployments turn this on.
  requireSuccessEvidence: false,
  rejectEpisodeSpecific: true,
  maxBodyChars: 60_000,
};

/** Evidence ledger entry: which episodes support which skill version. */
export interface EvidenceRecord {
  skillId: string;
  version: number;
  episodeId: string;
  outcome: 'success' | 'failure' | 'partial';
  reward?: number;
  recordedAt: string;
}

export interface SaveDecision {
  skillId: string;
  name: string;
  accepted: boolean;
  status: SkillStatus | null;
  reasons: string[];
  checkedAt: string;
}

/**
 * EvidenceLedger — append-only log of (skill, version, episode) support,
 * persisted inside the skill entry's version records and mirrored here for
 * queries during promotion decisions.
 */
export class EvidenceLedger {
  private readonly records: EvidenceRecord[] = [];

  add(record: EvidenceRecord): void {
    this.records.push(record);
  }

  addFromEpisodes(skillId: string, version: number, episodes: EpisodeRecord[]): void {
    for (const e of episodes) {
      this.records.push({
        skillId,
        version,
        episodeId: e.id,
        outcome: e.outcome,
        reward: e.reward,
        recordedAt: nowIso(),
      });
    }
  }

  forSkill(skillId: string): EvidenceRecord[] {
    return this.records.filter((r) => r.skillId === skillId);
  }

  /** Evidence success rate for a skill (0 when no evidence). */
  successRate(skillId: string): number {
    const recs = this.forSkill(skillId);
    if (recs.length === 0) return 0;
    return recs.filter((r) => r.outcome === 'success').length / recs.length;
  }

  all(): EvidenceRecord[] {
    return [...this.records];
  }
}

/** SAGE Save op: validates + promotes skills per the policy. */
export class SkillSaver {
  private readonly policy: Required<SavePolicy>;
  readonly ledger = new EvidenceLedger();

  constructor(private readonly registry: SkillRegistry, policy: SavePolicy = {}) {
    this.policy = { ...DEFAULT_SAVE_POLICY, ...policy };
  }

  /**
   * Run the Save policy over a proposal and, when accepted, create the skill
   * as `draft` and promote to `active`. Returns the full decision record.
   */
  async save(
    proposal: SkillProposal,
    evidenceEpisodes: EpisodeRecord[],
    signal?: AbortSignal,
  ): Promise<{ entry: SkillEntry | null; decision: SaveDecision }> {
    const reasons: string[] = [];
    const c = proposal.candidate;

    // Structural validation.
    if (c.procedure.length < 20) reasons.push('procedure too short');
    if (c.trigger.length < 5) reasons.push('trigger too short');
    if (c.confidence < this.policy.minConfidence) {
      reasons.push(`confidence ${c.confidence} < ${this.policy.minConfidence}`);
    }
    if (c.procedure.length > this.policy.maxBodyChars) reasons.push('body exceeds max chars');
    if (this.policy.rejectEpisodeSpecific && looksEpisodeSpecific(c.procedure)) {
      reasons.push('procedure appears episode-specific (contains ids/paths/urls)');
    }

    // Evidence checks.
    const evidence = evidenceEpisodes.filter((e) => proposal.sourceEpisodes.includes(e.id));
    const effectiveEvidence = evidence.length > 0 ? evidence : evidenceEpisodes;
    if (effectiveEvidence.length < this.policy.minEvidenceEpisodes) {
      reasons.push(`insufficient evidence episodes (${effectiveEvidence.length} < ${this.policy.minEvidenceEpisodes})`);
    }
    if (this.policy.requireSuccessEvidence && !effectiveEvidence.some((e) => e.outcome === 'success')) {
      reasons.push('no success episode in evidence set');
    }
    if (effectiveEvidence.length > 0) {
      const rate = effectiveEvidence.filter((e) => e.outcome === 'success').length / effectiveEvidence.length;
      if (rate < this.policy.minEvidenceSuccessRate) {
        reasons.push(`evidence success rate ${rate} < ${this.policy.minEvidenceSuccessRate}`);
      }
    }

    const checkedAt = nowIso();
    if (reasons.length > 0) {
      return {
        entry: null,
        decision: {
          skillId: proposal.matchedSkillId ?? '(unsaved)',
          name: c.name,
          accepted: false,
          status: null,
          reasons,
          checkedAt,
        },
      };
    }

    // Create + promote.
    let entry: SkillEntry;
    try {
      entry = await this.registry.createFromCandidate(
        c,
        effectiveEvidence.map((e) => e.id),
        signal,
      );
    } catch (err) {
      if (signal?.aborted) throw err;
      return {
        entry: null,
        decision: {
          skillId: proposal.matchedSkillId ?? '(unsaved)',
          name: c.name,
          accepted: false,
          status: null,
          reasons: [`registry rejected: ${err instanceof Error ? err.message : String(err)}`],
          checkedAt,
        },
      };
    }
    this.ledger.addFromEpisodes(entry.id, 1, effectiveEvidence);
    const promoted = await this.registry.setStatus(entry.id, 'active', undefined, signal);
    return {
      entry: promoted,
      decision: {
        skillId: entry.id,
        name: c.name,
        accepted: true,
        status: promoted.status,
        reasons: ['passed validation', `evidence: ${effectiveEvidence.map((e) => e.id).join(',')}`],
        checkedAt,
      },
    };
  }

  /**
   * Quarantine an active skill whose reuse success has collapsed (safety
   * valve between the Usage op and the EDGE downweighting pass).
   */
  async quarantine(skillId: string, reason: string, signal?: AbortSignal): Promise<SaveDecision> {
    const entry = await this.registry.find(skillId, signal);
    if (!entry) throw new SkillSaveRejectedError(`cannot quarantine unknown skill '${skillId}'`);
    if (entry.status !== 'active' && entry.status !== 'draft') {
      return {
        skillId,
        name: entry.metadata.name,
        accepted: false,
        status: entry.status,
        reasons: [`already ${entry.status}`],
        checkedAt: nowIso(),
      };
    }
    await this.registry.setStatus(skillId, 'quarantined', undefined, signal);
    return {
      skillId,
      name: entry.metadata.name,
      accepted: true,
      status: 'quarantined',
      reasons: [reason],
      checkedAt: nowIso(),
    };
  }

  /**
   * Promotion check for existing draft skills that accumulated evidence —
   * used by the periodic scheduler to promote skills late-evidenced by reuse.
   */
  async promoteWithEvidence(
    skillId: string,
    episodes: EpisodeRecord[],
    signal?: AbortSignal,
  ): Promise<SaveDecision> {
    const entry = await this.registry.find(skillId, signal);
    if (!entry) throw new SkillValidationFailedError(`unknown skill '${skillId}'`);
    if (entry.status !== 'draft') {
      return {
        skillId,
        name: entry.metadata.name,
        accepted: false,
        status: entry.status,
        reasons: [`status is ${entry.status}, expected draft`],
        checkedAt: nowIso(),
      };
    }
    if (episodes.length < this.policy.minEvidenceEpisodes) {
      return {
        skillId,
        name: entry.metadata.name,
        accepted: false,
        status: 'draft',
        reasons: ['insufficient accumulated evidence'],
        checkedAt: nowIso(),
      };
    }
    this.ledger.addFromEpisodes(skillId, entry.version, episodes);
    await this.registry.setStatus(skillId, 'active', undefined, signal);
    return {
      skillId,
      name: entry.metadata.name,
      accepted: true,
      status: 'active',
      reasons: [`promoted with ${episodes.length} evidence episodes`],
      checkedAt: nowIso(),
    };
  }

  /** Policy report for dashboards. */
  describePolicy(): string {
    return JSON.stringify(this.policy);
  }
}

/**
 * Heuristic episode-specificity detector: rejects procedures containing
 * long ids, file paths, URLs or timestamps (signals of overfitting to one run).
 */
export function looksEpisodeSpecific(procedure: string): boolean {
  const patterns: RegExp[] = [
    /\b[0-9a-f]{16,}\b/i,          // long hex ids
    /\/(home|Users|var|tmp|etc)\//, // absolute paths
    /https?:\/\/\S+/i,             // URLs
    /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/, // ISO timestamps
    /\bep_[0-9a-f]{8,}\b/i,        // episode ids
    /\brun_[0-9a-f]{8,}\b/i,       // run ids
  ];
  return patterns.some((p) => p.test(procedure));
}

/** Clamp helper re-export for pack builders (evidence weighting). */
export const clampEvidenceWeight = (v: number): number => clamp(v, 0, 1);

/** Digest helper for save decisions audit trail. */
export function decisionDigest(decision: SaveDecision): string {
  return contentDigest(JSON.stringify(decision));
}
