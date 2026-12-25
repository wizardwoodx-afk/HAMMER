/**
 * evolution/library.ts — Library care (spec §9.6).
 *
 * Periodically test WITHOUT each old or rarely used skill: replay the dev
 * suite with that skill's retirement artifact; if nothing regresses,
 * propose its retirement — as a CANDIDATE, never a direct edit (I1:
 * Evolution writes candidates only; the retirement still goes through
 * screening and the gate). Enforce the active-skill limit by flagging the
 * excess as forced retirement candidates, and the per-task token limit by
 * selecting which skills load into a task's context.
 */

import type { CandidateArtifact, EvolutionSettings, SkillSummary, SuiteSummary } from './deps';
import { newId, nextSeq } from '../core';
import type { Iso8601, RsClock } from '../types';
import type { SkillLibrarySlice } from './deps';

/** The library care report row (mirrors the EvolutionService surface). */
export interface LibrarySkillRow {
  readonly skill_id: string;
  readonly uses: number;
  readonly last_used: Iso8601 | null;
  readonly retire_candidate: boolean;
}

/** One care-cycle outcome. */
export interface CareCycleResult {
  readonly tested: number;
  readonly retired_candidates: readonly { readonly skill_id: string; readonly candidate_id: string; readonly forced: boolean }[];
  readonly regressions: readonly string[];
  readonly active_before: number;
  readonly active_after: number;
}

/** Which skills load into one task's context within the token limit. */
export interface SkillSelection {
  readonly selected: readonly SkillSummary[];
  readonly tokens: number;
  readonly skipped_for_budget: number;
}

/** The library-care module's injected dependencies. */
export interface LibraryDeps {
  readonly clock: RsClock;
  readonly tenantId: string;
  readonly settings: EvolutionSettings;
  readonly skills: SkillLibrarySlice;
  /** Dev-suite replay under a retirement artifact (the replay lab, injected). */
  readonly replay: { readonly runSuite: (artifact: CandidateArtifact | null) => SuiteSummary };
  /** Emits a retirement CANDIDATE (I1) — the service wires this to candidate creation + ledger. */
  readonly proposeRetirement: (skillId: string, evidence: string) => string;
}

/** The library-care module (spec §9.6). */
export interface LibraryCare {
  report(): { readonly skills: readonly LibrarySkillRow[]; readonly active_skills: number };
  runCareCycle(): CareCycleResult;
  selectSkillsForTask(taskType: string, tokenBudget: number): SkillSelection;
  /** Is this skill a retirement candidate? (old or rarely used, §9.6). */
  isRetireCandidate(skill: SkillSummary): boolean;
}

/** Build the library-care module. */
export function createLibraryCare(deps: LibraryDeps): LibraryCare {
  const daysSince = (iso: Iso8601 | null): number => {
    if (iso === null) return Number.POSITIVE_INFINITY;
    return deps.clock.minutesSince(iso) / 1_440;
  };

  const allSkills = (): readonly SkillSummary[] =>
    [...deps.skills.list()].sort((a, b) => (a.skill_id < b.skill_id ? -1 : 1));

  const isRetireCandidate = (skill: SkillSummary): boolean => {
    if (!skill.active) return false; // already retired
    const old = daysSince(skill.last_used_at) > deps.settings.oldSkillDays;
    const rare = skill.uses < deps.settings.rareUseThreshold;
    return old || rare;
  };

  /** The retirement artifact for one skill (a minimal single-edit diff). */
  const retirementArtifact = (skillId: string): CandidateArtifact => ({
    artifact_id: newId('artifact', nextSeq()),
    operator: 'propose_retirement',
    kind: 'retirement',
    target_ref: skillId,
    diff: [{ op: 'remove', path: `skills/${skillId}`, before: 'active', after: null }],
    permissions_requested: [],
    dependencies: [],
  });

  return {
    isRetireCandidate,

    report() {
      const skills = allSkills();
      const rows: LibrarySkillRow[] = skills.map((s) => ({
        skill_id: s.skill_id,
        uses: s.uses,
        last_used: s.last_used_at,
        retire_candidate: isRetireCandidate(s),
      }));
      return { skills: rows, active_skills: skills.filter((s) => s.active).length };
    },

    runCareCycle() {
      const skills = allSkills();
      const activeBefore = skills.filter((s) => s.active).length;
      // Active-skill limit (§9.6): when the library is over the limit the
      // least-used skills become FORCED retirement candidates (in addition
      // to old/rare ones), still only as candidates.
      const overLimit = Math.max(0, activeBefore - deps.settings.maxActiveSkills);
      const activeByUse = skills.filter((s) => s.active).sort((a, b) => a.uses - b.uses || (a.skill_id < b.skill_id ? -1 : 1));
      const forcedIds = new Set(overLimit > 0 ? activeByUse.slice(0, overLimit).map((s) => s.skill_id) : []);

      // Test WITHOUT each old or rarely used skill, least-used first (deterministic).
      const candidates = skills
        .filter((s) => isRetireCandidate(s) || forcedIds.has(s.skill_id))
        .sort((a, b) => a.uses - b.uses || (a.skill_id < b.skill_id ? -1 : 1));

      const retired: { skill_id: string; candidate_id: string; forced: boolean }[] = [];
      const regressions: string[] = [];
      for (const skill of candidates) {
        const summary = deps.replay.runSuite(retirementArtifact(skill.skill_id));
        const regressed = summary.pass_rate < summary.parent_pass_rate - 1e-9;
        if (regressed) {
          // Something regresses without the skill — keep it (§9.6).
          regressions.push(skill.skill_id);
          continue;
        }
        const forced = forcedIds.has(skill.skill_id);
        const evidence = `dev suite without skill: pass_rate=${summary.pass_rate} >= parent ${summary.parent_pass_rate} over ${summary.runs} runs${forced ? '; forced by active-skill limit' : ''}`;
        const candidateId = deps.proposeRetirement(skill.skill_id, evidence);
        retired.push({ skill_id: skill.skill_id, candidate_id: candidateId, forced });
      }

      // Active-after assumes every emitted retirement candidate eventually
      // clears the gate; the honest current count subtracts nothing yet.
      const activeAfter = skills.filter((s) => s.active).length;
      return { tested: candidates.length, retired_candidates: retired, regressions, active_before: activeBefore, active_after: activeAfter };
    },

    selectSkillsForTask(taskType, tokenBudget) {
      const budget = Math.min(Math.max(0, tokenBudget), deps.settings.maxTokensPerTask);
      const relevant = allSkills()
        .filter((s) => s.active && s.task_types.includes(taskType))
        .sort((a, b) => b.uses - a.uses || (a.skill_id < b.skill_id ? -1 : 1));
      const selected: SkillSummary[] = [];
      let tokens = 0;
      let skipped = 0;
      for (const skill of relevant) {
        if (tokens + skill.tokens <= budget) {
          selected.push(skill);
          tokens += skill.tokens;
        } else {
          skipped += 1;
        }
      }
      return { selected, tokens, skipped_for_budget: skipped };
    },
  };
}
