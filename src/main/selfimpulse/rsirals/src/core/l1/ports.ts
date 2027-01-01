/**
 * L1 ports: skill library, reflection and memory contracts.
 * src/l1 implements these; l2/l3/agent consume them via dependency injection.
 */
import type { Skill, SkillLibraryEntry } from '../types/skill.js';
import type { SkillQuery, SkillMatch } from '../types/skillmatch.js';
import type { ReflectionRecord, ExperienceRecord } from '../types/experience.js';
import type { Episode } from '../types/episode.js';
import type { Store } from '../store/port.js';

/** Skill library port (L1). */
export interface SkillLibrary {
  /** Store backing the library (exposed for persistence wiring). */
  readonly store: Store<SkillLibraryEntry>;
  /** Retrieve skills relevant to a query; increments retrieval counters. */
  retrieve(query: SkillQuery): Promise<SkillMatch[]>;
  /** Insert a candidate skill (dedup by contentHash). */
  propose(skill: Skill, evidenceEpisodeIds?: string[]): Promise<{ accepted: boolean; reason?: string }>;
  /** Promote a candidate to active (or bump version of an active skill). */
  promote(skillId: string, now: number): Promise<Skill | null>;
  /** Mark a skill retired. */
  retire(skillId: string, now: number): Promise<void>;
  /** Apply utility updates after episodes complete. */
  applyUtilityUpdates(updates: Array<{ skillId: string; score: number }>): Promise<void>;
  /** Evict skills below the utility floor; returns evicted ids. */
  evictBelowFloor(now: number): Promise<string[]>;
  /** All active skills. */
  listActive(): Promise<Skill[]>;
}

/** Reflection port (L1): produce structured post-mortems from episodes. */
export interface Reflector {
  /** Reflect on one finalized episode; null when skipped (e.g. return already good). */
  reflect(episode: Episode, context?: { skillsUsed?: string[] }): Promise<ReflectionRecord | null>;
}

/** Experience memory port (L1): the agent's stream of salient records. */
export interface ExperienceMemory {
  /** Append a record with computed salience. */
  append(record: ExperienceRecord): Promise<void>;
  /** Retrieve top-k records by salience×relevance. */
  recall(query: { text: string; topK: number; now: number }): Promise<ExperienceRecord[]>;
  /** Archive records below the retention floor (compaction); returns archived count. */
  compact(now: number): Promise<number>;
}

/** True when two skills are content-duplicates (same hash). */
export function isDuplicateSkill(a: Skill, b: Skill): boolean {
  return a.contentHash === b.contentHash;
}

/** Next version for an edited skill (monotonic bump). */
export function bumpVersion(
  skill: Skill,
  patch: Partial<Pick<Skill, 'body' | 'description' | 'triggers' | 'tags'>>,
  newContentHash: string,
  nowUlid: string,
): Skill {
  return {
    ...skill,
    ...patch,
    version: skill.version + 1,
    updatedAt: nowUlid,
    contentHash: newContentHash,
  };
}

/** Usage-weighted score blending utility and observed success rate. */
export function usageScore(entry: SkillLibraryEntry): number {
  const skill = entry.skill;
  const usage = skill.retrievalCount === 0 ? 0 : skill.successCount / skill.retrievalCount;
  return skill.utility * 0.7 + usage * 0.3;
}

/** Promotion gate: min observations + utility floor (SAGE §3.2). */
export function canPromote(entry: SkillLibraryEntry, minObservations: number, minUtility: number): { ok: boolean; reason?: string } {
  if (entry.skill.status !== 'candidate') return { ok: false, reason: `status is ${entry.skill.status}` };
  if (entry.skill.retrievalCount < minObservations) {
    return { ok: false, reason: `only ${entry.skill.retrievalCount} observations (need ${minObservations})` };
  }
  if (entry.skill.utility < minUtility) {
    return { ok: false, reason: `utility ${entry.skill.utility.toFixed(2)} below floor ${minUtility}` };
  }
  return { ok: true };
}
