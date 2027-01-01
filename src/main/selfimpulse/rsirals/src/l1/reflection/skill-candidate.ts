/**
 * SkillCandidateExtractor — converts SkillCandidateBatches into deduplicated,
 * validated skill proposals ready for the SAGE Save policy. Dedupes against
 * existing skills by (a) exact name, (b) content digest, (c) embedding cosine
 * similarity when an EmbeddingProvider port is available.
 */
import type { EmbeddingProvider } from '../ports.js';
import { SkillCandidateInvalidError } from '../errors.js';
import { cosine, contentDigest, tokenize, jaccard, nowIso } from '../utils.js';
import type { EpisodeRecord } from '../schemas/episode.js';
import {
  SkillCandidateSchema,
  type SkillCandidate,
} from '../schemas/reflection.js';
import type { SkillEntry } from '../schemas/skill.js';

export interface DedupeOptions {
  /** Embedding similarity above which a candidate is considered duplicate. */
  embeddingThreshold?: number;
  /** Jaccard similarity (trigger+procedure) above which candidate is duplicate. */
  lexicalThreshold?: number;
  /** When a near-duplicate of an existing skill arrives, optionally bump evidence. */
  onDuplicate?: 'drop' | 'mergeEvidence';
}

const DEFAULT_DEDUPE: Required<DedupeOptions> = {
  embeddingThreshold: 0.92,
  lexicalThreshold: 0.75,
  onDuplicate: 'drop',
};

/** A validated, deduplicated proposal. */
export interface SkillProposal {
  candidate: SkillCandidate;
  /** Digest of trigger+procedure for fast dedupe. */
  digest: string;
  /** Supporting episode ids (source episodes). */
  sourceEpisodes: string[];
  /** How dedupe classified this proposal. */
  dedupe: 'new' | 'duplicate_dropped' | 'evidence_merged';
  /** Existing skill matched as duplicate (when applicable). */
  matchedSkillId?: string;
}

export class SkillCandidateExtractor {
  private readonly opts: Required<DedupeOptions>;
  /** Digests of candidates already proposed this session. */
  private seenDigests = new Map<string, string>();

  constructor(
    private readonly embeddings?: EmbeddingProvider,
    options: DedupeOptions = {},
  ) {
    this.opts = { ...DEFAULT_DEDUPE, ...options };
  }

  /**
   * Validate + dedupe a raw candidate batch against existing library entries
   * and previously proposed candidates in this session.
   */
  async extract(
    batch: SkillCandidate[],
    episode: EpisodeRecord,
    existingSkills: SkillEntry[],
    signal?: AbortSignal,
  ): Promise<SkillProposal[]> {
    const proposals: SkillProposal[] = [];
    for (const raw of batch) {
      signal?.throwIfAborted();
      const validated = SkillCandidateSchema.safeParse({
        ...raw,
        taskType: raw.taskType ?? episode.taskType,
      });
      if (!validated.success) {
        throw new SkillCandidateInvalidError(
          `candidate '${String(raw.name)}' invalid: ${validated.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`,
        );
      }
      const candidate = validated.data;
      const digest = contentDigest(`${candidate.trigger}\n${candidate.procedure}`);
      const match = await this.findDuplicate(candidate, digest, existingSkills, signal);

      if (match) {
        if (this.opts.onDuplicate === 'drop') {
          proposals.push({
            candidate,
            digest,
            sourceEpisodes: [episode.id],
            dedupe: 'duplicate_dropped',
            matchedSkillId: match.id,
          });
        } else {
          proposals.push({
            candidate,
            digest,
            sourceEpisodes: [episode.id],
            dedupe: 'evidence_merged',
            matchedSkillId: match.id,
          });
        }
        continue;
      }
      proposals.push({
        candidate,
        digest,
        sourceEpisodes: [episode.id],
        dedupe: this.seenDigests.has(digest) ? 'duplicate_dropped' : 'new',
      });
      this.seenDigests.set(digest, candidate.name);
    }
    return proposals;
  }

  /**
   * Duplicate detection cascade:
   * 1. exact name match against library,
   * 2. exact digest match,
   * 3. embedding cosine >= threshold (when provider wired),
   * 4. Jaccard lexical similarity >= threshold.
   */
  private async findDuplicate(
    candidate: SkillCandidate,
    digest: string,
    existing: SkillEntry[],
    signal?: AbortSignal,
  ): Promise<SkillEntry | null> {
    for (const skill of existing) {
      if (skill.metadata.name === candidate.name) return skill;
    }
    // 2. digest
    for (const skill of existing) {
      const skillDigest = contentDigest(`${skill.metadata.trigger}\n${skill.versions[skill.versions.length - 1]?.body ?? ''}`);
      if (skillDigest === digest) return skill;
    }
    // 3. embedding — compare the candidate's trigger+procedure text against a
    // matching representation of each skill (trigger + extracted procedure),
    // so identical procedures match regardless of markdown boilerplate.
    if (this.embeddings && existing.length > 0) {
      const text = `${candidate.trigger}\n${candidate.procedure}`;
      const skillTexts = existing.map((s) => `${s.metadata.trigger}\n${extractProcedure(s)}`);
      const res = await this.embeddings.embed([text, ...skillTexts], signal);
      if (res.ok && res.value.length === existing.length + 1) {
        const cvec = res.value[0];
        for (let i = 0; i < existing.length; i++) {
          if (cosine(cvec, res.value[i + 1]) >= this.opts.embeddingThreshold) return existing[i];
        }
      }
    }
    // 4. lexical
    const candTokens = new Set(tokenize(`${candidate.trigger} ${candidate.procedure}`));
    for (const skill of existing) {
      const procedure = extractProcedure(skill);
      if (jaccard(`${candidate.trigger} ${candidate.procedure}`, `${skill.metadata.trigger} ${procedure}`) >= this.opts.lexicalThreshold) {
        return skill;
      }
      // token containment shortcut for very short procedures
      const skillTokens = new Set(tokenize(`${skill.metadata.trigger} ${procedure}`));
      if (skillTokens.size > 0 && candTokens.size > 0) {
        let hits = 0;
        for (const t of candTokens) if (skillTokens.has(t)) hits++;
        if (hits / candTokens.size >= 0.95 && candTokens.size <= 8) return skill;
      }
    }
    return null;
  }

  /** Session-scoped reset (used between long-running epochs). */
  resetSession(): void {
    this.seenDigests.clear();
  }

  /** Timestamped proposal envelope for persistence/debugging. */
  envelope(proposals: SkillProposal[]): { createdAt: string; proposals: SkillProposal[] } {
    return { createdAt: nowIso(), proposals };
  }
}

/**
 * Extract the procedure text from a skill's markdown body ('## Procedure'
 * section, stopping at the next section). Falls back to the raw body.
 */
function extractProcedure(skill: SkillEntry): string {
  const body = skill.versions[skill.versions.length - 1]?.body ?? '';
  const start = body.indexOf('## Procedure');
  if (start === -1) return body;
  const rest = body.slice(start + '## Procedure'.length);
  const next = rest.indexOf('\n## ');
  return (next === -1 ? rest : rest.slice(0, next)).trim();
}

/** Group proposals by task type for batched generation (SAGE Generation op input). */
export function groupByTaskType(
  proposals: Array<{ candidate: SkillCandidate; sourceEpisodes: string[] }>,
): Map<string, Array<{ candidate: SkillCandidate; sourceEpisodes: string[] }>> {
  const map = new Map<string, Array<{ candidate: SkillCandidate; sourceEpisodes: string[] }>>();
  for (const p of proposals) {
    const key = p.candidate.taskType ?? 'generic';
    const arr = map.get(key) ?? [];
    arr.push(p);
    map.set(key, arr);
  }
  return map;
}
