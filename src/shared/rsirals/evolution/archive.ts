/**
 * evolution/archive.ts — Screening archive + parent selection (spec §9.4).
 *
 * Every candidate is archived with its full lineage (parent chain) and
 * result. Parent selection mixes best performers with under-explored
 * branches — deterministically, through the injected rng — and records
 * the mix ratio of every selection so the improver's parent-selection
 * policy can be audited (§12 lineage).
 */

import type { CandidateRecord, Iso8601, PrefixedId, RsClock } from '../types';
import type { ArchiveOutcome, CandidateArtifact, EvolutionSettings } from './deps';
import type { CandidateOperator } from '../types';
import { outcomeOfState, seededShuffle } from './deps';
import type { ScreeningResult } from './replay';
import { diffHash, type RejectionMemory } from './generator';

/** One archived candidate with lineage and result. */
export interface ArchivedCandidate {
  readonly candidate_id: PrefixedId;
  readonly artifact: CandidateArtifact;
  readonly record: CandidateRecord;
  readonly cluster_id: string | null;
  readonly generation: number;
  /** Parent chain of candidate ids, oldest first (this candidate last). */
  readonly lineage: readonly PrefixedId[];
  readonly outcome: ArchiveOutcome;
  readonly score: number | null;
  readonly rejection_reason: string | null;
  readonly screening: ScreeningResult | null;
  readonly archived_at: Iso8601;
}

/** Input for archiving a freshly generated candidate. */
export interface ArchiveEntryInput {
  readonly record: CandidateRecord;
  readonly artifact: CandidateArtifact;
  readonly cluster_id: string | null;
  readonly lineage: readonly PrefixedId[];
  readonly generation: number;
}

/** State patches applied when a candidate transitions. */
export interface ArchivePatch {
  readonly record?: CandidateRecord;
  readonly score?: number | null;
  readonly screening?: ScreeningResult | null;
}

/** A parent-selection result, including the recorded mix ratio. */
export interface ParentSelection {
  readonly parents: readonly ArchivedCandidate[];
  readonly from_best: number;
  readonly from_exploration: number;
  readonly best_share: number;
  readonly at: Iso8601;
}

/** The archive's injected dependencies. */
export interface ArchiveDeps {
  readonly clock: RsClock;
  /** Injected seeded rng — same seed → same parent mix (§9.4). */
  readonly rng: () => number;
  readonly settings: EvolutionSettings;
}

/** The candidate archive (spec §9.4). */
export interface CandidateArchive {
  add(entry: ArchiveEntryInput): ArchivedCandidate;
  update(candidateId: PrefixedId, patch: ArchivePatch): ArchivedCandidate | null;
  byId(candidateId: PrefixedId): ArchivedCandidate | null;
  byArtifact(artifactRef: PrefixedId): ArchivedCandidate | null;
  /** Summary for the operator surface: candidate id, state, lineage. */
  summary(limit: number): readonly { readonly candidate_id: PrefixedId; readonly state: CandidateRecord['state']; readonly lineage: readonly PrefixedId[] }[];
  /** Parent selection mixing best performers with under-explored branches. */
  selectParents(count: number): ParentSelection;
  /** The most recent selection with its mix ratio (audited by the improver). */
  lastSelection(): ParentSelection | null;
  /** Past rejection reasons, optionally scoped to one cluster (§9.3 generator input). */
  rejections(clusterId?: string): readonly RejectionMemory[];
  /** Operators of the most recent archived candidates (diversity input, §9.4). */
  recentOperators(count: number): readonly CandidateOperator[];
  /** Full lineage of one archived candidate. */
  lineageOf(candidateId: PrefixedId): readonly PrefixedId[];
  /** Total archived count. */
  size(): number;
}

/** Build the archive. */
export function createCandidateArchive(deps: ArchiveDeps): CandidateArchive {
  const entries: ArchivedCandidate[] = [];
  let lastSel: ParentSelection | null = null;

  const branchKeyOf = (entry: ArchivedCandidate): string =>
    `${entry.artifact.operator}:${entry.cluster_id ?? 'root'}`;

  return {
    add(entry) {
      const archived: ArchivedCandidate = {
        candidate_id: entry.record.id,
        artifact: entry.artifact,
        record: entry.record,
        cluster_id: entry.cluster_id,
        generation: entry.generation,
        lineage: entry.lineage,
        outcome: outcomeOfState(entry.record.state),
        score: null,
        rejection_reason: entry.record.rejection_reason,
        screening: null,
        archived_at: deps.clock.now(),
      };
      entries.push(archived);
      return archived;
    },

    update(candidateId, patch) {
      const index = entries.findIndex((e) => e.candidate_id === candidateId);
      if (index < 0) return null;
      const current = entries[index] as ArchivedCandidate;
      const record = patch.record ?? current.record;
      const updated: ArchivedCandidate = {
        ...current,
        record,
        outcome: outcomeOfState(record.state),
        rejection_reason: record.rejection_reason,
        score: patch.score !== undefined ? patch.score : current.score,
        screening: patch.screening !== undefined ? patch.screening : current.screening,
      };
      entries[index] = updated;
      return updated;
    },

    byId(candidateId) {
      return entries.find((e) => e.candidate_id === candidateId) ?? null;
    },

    byArtifact(artifactRef) {
      return entries.find((e) => e.artifact.artifact_id === artifactRef) ?? null;
    },

    summary(limit) {
      const ordered = [...entries].sort((a, b) => (a.archived_at < b.archived_at ? 1 : a.archived_at > b.archived_at ? -1 : 0));
      return ordered.slice(0, Math.max(0, limit)).map((e) => ({
        candidate_id: e.candidate_id,
        state: e.record.state,
        lineage: e.lineage,
      }));
    },

    selectParents(count) {
      const at = deps.clock.now();
      if (count <= 0 || entries.length === 0) {
        lastSel = { parents: [], from_best: 0, from_exploration: 0, best_share: deps.settings.parentBestShare, at };
        return lastSel;
      }

      // Pool A — best performers: advanced candidates ranked by screening score.
      const bestPool = entries
        .filter((e) => e.outcome === 'advanced' && e.score !== null)
        .sort((a, b) => {
          const scoreA = a.score ?? Number.NEGATIVE_INFINITY;
          const scoreB = b.score ?? Number.NEGATIVE_INFINITY;
          if (scoreB !== scoreA) return scoreB - scoreA;
          return a.candidate_id < b.candidate_id ? -1 : 1;
        });

      // Pool B — under-explored branches: group by operator×cluster, least
      // attempted first; each branch is represented by its newest member.
      const branches = new Map<string, ArchivedCandidate[]>();
      for (const entry of entries) {
        const key = branchKeyOf(entry);
        const bucket = branches.get(key);
        if (bucket) bucket.push(entry);
        else branches.set(key, [entry]);
      }
      const branchList = [...branches.entries()].map(([key, members]) => ({ key, members }));
      branchList.sort((a, b) => {
        if (a.members.length !== b.members.length) return a.members.length - b.members.length;
        return a.key < b.key ? -1 : 1;
      });
      const explorePool = branchList.map((branch) => {
        const newest = [...branch.members].sort((a, b) => (a.archived_at < b.archived_at ? 1 : -1))[0] as ArchivedCandidate;
        return newest;
      });

      const bestCount = Math.min(bestPool.length, Math.max(1, Math.round(count * deps.settings.parentBestShare)));
      const exploreCount = Math.max(0, count - bestCount);

      const picked: ArchivedCandidate[] = [];
      const pickedIds = new Set<PrefixedId>();
      // The recorded mix ratio must say WHICH MECHANISM picked each parent:
      // a parent chosen by the exploration criterion counts as exploration,
      // even when it also happens to sit in the best-performers pool —
      // otherwise a 50/50 mix can be recorded as all-best and the improver's
      // parent-selection audit (§12 lineage) reads a ratio that never
      // happened. from_best + from_exploration always equals parents.length.
      let fromBest = 0;
      let fromExploration = 0;
      for (const entry of bestPool) {
        if (picked.length >= bestCount) break;
        if (pickedIds.has(entry.candidate_id)) continue;
        picked.push(entry);
        pickedIds.add(entry.candidate_id);
        fromBest += 1;
      }
      // Ties inside the exploration pool are broken by the injected rng.
      for (const entry of seededShuffle(deps.rng, explorePool)) {
        if (picked.length >= bestCount + exploreCount) break;
        if (pickedIds.has(entry.candidate_id)) continue;
        picked.push(entry);
        pickedIds.add(entry.candidate_id);
        fromExploration += 1;
      }
      // Fill any shortfall from the other pool, deterministically (best
      // pool first — same iteration order as before, now with attribution).
      if (picked.length < count) {
        for (const entry of bestPool) {
          if (picked.length >= count) break;
          if (pickedIds.has(entry.candidate_id)) continue;
          picked.push(entry);
          pickedIds.add(entry.candidate_id);
          fromBest += 1;
        }
        for (const entry of explorePool) {
          if (picked.length >= count) break;
          if (pickedIds.has(entry.candidate_id)) continue;
          picked.push(entry);
          pickedIds.add(entry.candidate_id);
          fromExploration += 1;
        }
      }

      lastSel = {
        parents: picked,
        from_best: fromBest,
        from_exploration: fromExploration,
        best_share: deps.settings.parentBestShare,
        at,
      };
      return lastSel;
    },

    lastSelection() {
      return lastSel;
    },

    rejections(clusterId) {
      return entries
        .filter((e) => e.outcome === 'rejected' && (clusterId === undefined || e.cluster_id === clusterId))
        .map((e) => ({
          cluster_id: e.cluster_id,
          operator: e.artifact.operator,
          diff_hash: diffHash(e.artifact.operator, e.artifact.target_ref, e.artifact.diff),
          reason: e.rejection_reason ?? 'rejected',
          at: e.archived_at,
        }));
    },

    recentOperators(count) {
      // A non-positive count means "no recent operators" — `slice(-0)` would
      // return EVERYTHING, so guard before slicing.
      if (count <= 0) return [];
      return entries.slice(-count).map((e) => e.artifact.operator);
    },

    lineageOf(candidateId) {
      const entry = entries.find((e) => e.candidate_id === candidateId);
      return entry ? entry.lineage : [];
    },

    size() {
      return entries.length;
    },
  };
}
