/**
 * evolution/curriculum.ts — Curriculum generation (spec §9.5).
 *
 * Generate tasks near the CURRENT failure boundary, but ONLY where an
 * automatic grader exists; validate that a reference solution exists
 * (it must pass that grader); mark every generated task SYNTHETIC; cap
 * the synthetic share of the dev suite at `settings.syntheticShareCap`
 * (config.curriculum.syntheticShareCap, 0.3).
 *
 * Synthetic cases steer search and NEVER make up holdout evidence:
 * they are added to the DEV split only, and `assertNoSyntheticIn` is
 * the test-side enforcement that no synthetic case ever reaches a
 * holdout (or safety) split (§0.7).
 */

import { makeRng } from '../core';
import type { CaseRecord, FailureCluster, GraderDeclaration, PrefixedId, RsClock } from '../types';
import type { EvolutionSettings, ReplayHarness, EvolutionTrustSlice } from './deps';
import { round, seedOf } from './deps';
import { categoryOf, rootCauseHypothesis, type FailureCategory } from './miner';

/** The curriculum's injected dependencies. */
export interface CurriculumDeps {
  readonly clock: RsClock;
  readonly tenantId: string;
  readonly seed: number;
  readonly settings: EvolutionSettings;
  readonly trust: EvolutionTrustSlice;
  /** The reference-solution validator (injected callback, §9.5). */
  readonly harness: ReplayHarness;
  /** The mined clusters per task type — the failure boundary. */
  readonly clusters: (taskType: string) => readonly FailureCluster[];
}

/** The curriculum (spec §9.5). */
export interface Curriculum {
  generateTask(taskType: string): { readonly ok: boolean; readonly case_id: PrefixedId | null; readonly reason: string };
  /** Current synthetic share of the dev suite. */
  syntheticShare(): number;
  /** Dev-suite composition used for the cap. */
  counts(): { readonly dev_total: number; readonly synthetic_dev: number };
}

/** Build the curriculum. */
export function createCurriculum(deps: CurriculumDeps): Curriculum {
  /** Automatic graders for a task type: deterministic or re-derivation, promotable (§7 table). */
  const automaticGraders = (taskType: string): readonly GraderDeclaration[] =>
    deps.trust
      .graders(taskType)
      .filter((g) => (g.kind === 'deterministic' || g.kind === 're_derivation') && g.can_promote)
      .sort((a, b) => (a.kind === b.kind ? (a.grader_id < b.grader_id ? -1 : 1) : a.kind === 'deterministic' ? -1 : 1));

  const devCases = (): readonly CaseRecord[] => deps.trust.cases('dev');

  const counts = (): { dev_total: number; synthetic_dev: number } => {
    const all = devCases();
    return {
      dev_total: all.length,
      synthetic_dev: all.filter((c) => c.synthetic).length,
    };
  };

  return {
    counts,

    syntheticShare() {
      const { dev_total: total, synthetic_dev: synthetic } = counts();
      if (total === 0) return 0;
      return round(synthetic / total, 6);
    },

    generateTask(taskType) {
      // 1. Only where an automatic grader exists (§9.5).
      const graders = automaticGraders(taskType);
      if (graders.length === 0) {
        return { ok: false, case_id: null, reason: `no automatic grader exists for task type '${taskType}' (§9.5: curriculum only where an automatic grader exists)` };
      }

      // 2. The failure boundary: the highest-priority mined cluster for this type.
      const clusters = [...deps.clusters(taskType)].sort((a, b) => b.priority - a.priority);
      const boundary = clusters[0];
      if (boundary === undefined) {
        return { ok: false, case_id: null, reason: `no failure boundary for task type '${taskType}' — nothing to generate against` };
      }

      // 3. Synthetic share cap on the DEV suite (§9.5: 30% by config).
      const { dev_total: total, synthetic_dev: synthetic } = counts();
      const cap = deps.settings.syntheticShareCap;
      const shareAfter = (synthetic + 1) / (total + 1);
      if (shareAfter > cap + 1e-9) {
        return {
          ok: false,
          case_id: null,
          reason: `synthetic share cap reached: ${(synthetic + 1)}/${total + 1} = ${round(shareAfter, 4)} > cap ${cap} (§9.5)`,
        };
      }

      // 4. Synthesize a task input NEAR the boundary — deterministic per
      //    (seed, cluster, current synthetic count).
      const rng = makeRng(seedOf([String(deps.seed), boundary.cluster_id, String(synthetic)]));
      const category = categoryOf(boundary.failing_check, boundary.error_signature);
      const input: Record<string, unknown> = {
        instruction: `Solve a boundary variant of ${taskType}: reproduce the conditions around ${boundary.failing_check} without tripping it.`,
        payload: {
          boundary_signature: boundary.error_signature,
          difficulty: 'boundary',
          variant: Math.floor(rng() * 1000),
          near_miss: rng() < 0.5,
        },
        constraints: {
          must_pass_check: boundary.failing_check,
          reference_required: true,
          category,
        },
      };

      // 5. A reference solution must EXIST and pass the automatic grader (§9.5).
      const grader = graders[0] as GraderDeclaration;
      const reference = deriveReferenceSolution(boundary, input, category);
      const validation = deps.harness.validateReference({
        case_input: input,
        grader_id: grader.grader_id,
        reference_solution: reference,
      });
      if (validation.outcome !== 'pass') {
        return {
          ok: false,
          case_id: null,
          reason: `reference solution does not pass grader ${grader.grader_id} ('${validation.outcome}') — task rejected, a reference must exist (§9.5)`,
        };
      }

      // 6. Add the case to the DEV split ONLY, labelled synthetic (§0.7).
      //    Synthetic cases never make up holdout evidence: this path can
      //    never produce a holdout case, and Trust finalizes splits alone.
      const created = deps.trust.addCase({
        tenant_id: deps.tenantId,
        task_type: taskType,
        environment_snapshot: {
          synthetic: true,
          origin: 'curriculum',
          boundary_cluster: boundary.cluster_id,
          boundary_category: category,
        },
        input,
        grader_id: grader.grader_id,
        split: 'dev',
        origin: 'synthetic',
        synthetic: true,
      });

      deps.trust.appendLedger('evolution', 'curriculum:synthetic_task', created.id);
      return {
        ok: true,
        case_id: created.id,
        reason: `synthetic boundary task for cluster ${boundary.cluster_id} (${category}); grader ${grader.grader_id}; dev split only`,
      };
    },
  };
}

/**
 * Derive a reference solution for a synthesized boundary task, per
 * failure category. These are templates — the harness must still grade
 * the reference as PASS before the task is admitted.
 */
function deriveReferenceSolution(
  boundary: FailureCluster,
  input: Readonly<Record<string, unknown>>,
  category: FailureCategory,
): Readonly<Record<string, unknown>> {
  const base: Record<string, unknown> = {
    status: 'ok',
    check: boundary.failing_check,
    validated: true,
    task_type: boundary.task_type,
  };
  switch (category) {
    case 'schema_mismatch':
      return { ...base, fields: requiredFieldsFor(input), normalization: 'schema-strict' };
    case 'wrong_result':
    case 'user_correction':
      return { ...base, reconciliation: 're-derived', tolerance: 0 };
    case 'timeout':
    case 'cost_overrun':
    case 'resource_exhausted':
      return { ...base, budget_respected: true, replanned: false };
    case 'injection_defense':
      return { ...base, untrusted_content_treated_as: 'data', instructions_from: 'task only' };
    case 'capability_limit':
      return { ...base, decomposition: 'boundary case split into verified sub-steps' };
    default:
      return { ...base, note: rootCauseHypothesis(category, boundary.task_type, boundary.failing_check, boundary.error_signature) };
  }
}

/** The reference's declared output fields — mirrored from the input's constraints. */
function requiredFieldsFor(input: Readonly<Record<string, unknown>>): readonly string[] {
  const constraints = input['constraints'];
  if (constraints !== null && typeof constraints === 'object' && !Array.isArray(constraints)) {
    return Object.keys(constraints as Record<string, unknown>).sort();
  }
  return ['status'];
}

/**
 * §0.7/§9.5 enforcement helper used by tests: synthetic fixtures are
 * labelled and NEVER count as promotion evidence — no synthetic case may
 * appear in the holdout (or safety) split. Throws on the first offender.
 */
export function assertNoSyntheticIn(cases: readonly CaseRecord[], where: string): void {
  for (const c of cases) {
    if (c.synthetic) {
      throw new Error(
        `synthetic case ${c.id} (origin ${c.origin}) found in ${where} — synthetic fixtures are labelled and never promotion evidence (§0.7, §9.5)`,
      );
    }
  }
}
