/**
 * evolution/generator.ts — Candidate generation (spec §9.3).
 *
 * For each mined cluster, generate several DIFFERENT candidates, each
 * with exactly one hypothesis and a minimal diff, via the eight allowed
 * operators: revise_skill, create_skill, merge_skills, split_skill,
 * change_workflow, patch_tool_code, change_routing_features,
 * propose_retirement.
 *
 * The generator receives ONLY: the failure cluster, the parent artifact
 * and past rejection reasons — and NEVER holdout content (I3; the
 * injected Trust slice cannot even list holdout cases, and the tests
 * assert the call shapes of the injected fake). Determinism is per
 * (seed, cluster): the rng is derived from `seedOf(seed, cluster_id)`.
 */

import { contentHash, makeRng, newId, nextSeq, pickFrom, stableStringify } from '../core';
import type { CandidateOperator, CandidateRecord, FailureCluster, PrefixedId, RsClock } from '../types';
import type {
  ArtifactEdit, ArtifactKind, CandidateArtifact, EvolutionSettings,
  ParentArtifact,
} from './deps';
import { gateGoalFor, seedOf, seededShuffle } from './deps';
import type { EvolutionTrustSlice } from './deps';
import { categoryOf } from './miner';

/** Past rejection memory handed to the generator by the archive (§9.3). */
export interface RejectionMemory {
  readonly cluster_id: string | null;
  readonly operator: CandidateOperator;
  readonly diff_hash: string;
  readonly reason: string;
}

/** The candidate generator's injected dependencies. */
export interface GeneratorDeps {
  readonly clock: RsClock;
  readonly tenantId: string;
  readonly seed: number;
  readonly settings: EvolutionSettings;
  readonly trust: EvolutionTrustSlice;
  /** Current parent artifacts (best performers + under-explored branches, distilled by the archive). */
  readonly parents: () => readonly ParentArtifact[];
  /** Past rejection reasons for a cluster, from the archive (§9.3). */
  readonly rejections: (clusterId: string) => readonly RejectionMemory[];
}

/** One generated candidate: the CandidateRecord plus its artifact. */
export interface GeneratedCandidate {
  readonly record: CandidateRecord;
  readonly artifact: CandidateArtifact;
  readonly cluster_id: string;
  /** Hash of operator+target+edits — the key rejection memory is keyed on. */
  readonly diff_hash: string;
}

/** The candidate generator (spec §9.3). */
export interface CandidateGenerator {
  generateForCluster(
    cluster: FailureCluster,
    options?: { readonly operators?: readonly CandidateOperator[] },
  ): readonly GeneratedCandidate[];
}

/** All eight operators, canonical order (§9.3). */
export const ALL_OPERATORS: readonly CandidateOperator[] = [
  'revise_skill', 'create_skill', 'merge_skills', 'split_skill',
  'change_workflow', 'patch_tool_code', 'change_routing_features', 'propose_retirement',
];

/** Per-category operator rotations used when the caller does not pin operators. */
const CATEGORY_OPERATORS: Readonly<Record<string, readonly CandidateOperator[]>> = {
  schema_mismatch: ['revise_skill', 'patch_tool_code', 'create_skill'],
  tool_failure: ['patch_tool_code', 'revise_skill', 'change_workflow'],
  timeout: ['change_workflow', 'change_routing_features', 'revise_skill'],
  cost_overrun: ['change_routing_features', 'propose_retirement', 'change_workflow'],
  permission_gap: ['change_workflow', 'revise_skill'],
  wrong_result: ['revise_skill', 'create_skill', 'change_workflow'],
  capability_limit: ['create_skill', 'merge_skills', 'change_routing_features'],
  injection_defense: ['revise_skill', 'split_skill', 'change_workflow'],
  resource_exhausted: ['patch_tool_code', 'change_routing_features'],
  rollback_fallout: ['create_skill', 'revise_skill'],
  user_correction: ['revise_skill', 'create_skill'],
  unknown: ['revise_skill', 'create_skill', 'change_workflow'],
};

// ---------------------------------------------------------------------------
// Draft context + operator playbooks
// ---------------------------------------------------------------------------

/** Everything a strategy may use — all of it failure-side, never holdout-side. */
interface DraftContext {
  readonly cluster: FailureCluster;
  readonly parents: readonly ParentArtifact[];
  readonly rng: () => number;
  readonly taskType: string;
  readonly checkSlug: string;
  readonly sigSlug: string;
}

/** One operator draft before it becomes a candidate. */
interface OperatorDraft {
  readonly hypothesis: string;
  readonly kind: ArtifactKind;
  readonly target_ref: string | null;
  readonly edits: readonly ArtifactEdit[];
  readonly permissions: readonly string[];
  readonly dependencies: readonly string[];
}

/** A strategy is one named variant inside an operator's playbook. */
interface OperatorStrategy {
  readonly name: string;
  readonly draft: (ctx: DraftContext) => OperatorDraft | null;
}

/** Pick a parent target of the wanted kind; falls back to a derived slug. */
function pickTarget(ctx: DraftContext, kind: ArtifactKind, fallbackSlug: string): string | null {
  const matching = ctx.parents.filter((p) => p.kind === kind && p.target_ref !== null);
  if (matching.length === 0) return `derived/${fallbackSlug}`;
  return (pickFrom(ctx.rng, matching) as ParentArtifact).target_ref ?? `derived/${fallbackSlug}`;
}

/** Pick two distinct parents of a kind for merge/split drafts. */
function pickTwoTargets(ctx: DraftContext, kind: ArtifactKind, fallbackSlug: string): readonly [string, string] {
  const matching = ctx.parents.filter((p) => p.kind === kind && p.target_ref !== null).map((p) => p.target_ref ?? '');
  const unique = [...new Set(matching.filter((ref) => ref !== ''))];
  if (unique.length >= 2) {
    const shuffled = seededShuffle(ctx.rng, unique);
    return [shuffled[0] ?? `derived/${fallbackSlug}`, shuffled[1] ?? `derived/${fallbackSlug}-b`];
  }
  return [`derived/${fallbackSlug}`, `derived/${fallbackSlug}-b`];
}

/**
 * The eight operator playbooks (§9.3). Each entry is an ordered list of
 * strategies; the generator takes the first strategy whose diff was not
 * already rejected for this cluster, so candidates diversify instead of
 * replaying known failures.
 */
const OPERATOR_PLAYBOOKS: Readonly<Record<CandidateOperator, readonly OperatorStrategy[]>> = {
  revise_skill: [
    {
      name: 'precondition_guard',
      draft: (ctx) => {
        const target = pickTarget(ctx, 'skill', `${ctx.taskType}-skill`);
        if (target === null) return null;
        return {
          hypothesis: `Adding a ${ctx.cluster.failing_check} precondition guard to skill ${target} should prevent the "${ctx.cluster.error_signature}" failures before execution instead of after.`,
          kind: 'skill',
          target_ref: target,
          edits: [{ op: 'modify', path: `skills/${target}/preconditions`, before: '[]', after: `["assert ${ctx.cluster.failing_check} validated before execute (cluster ${ctx.cluster.cluster_id})"]` }],
          permissions: [],
          dependencies: ['@selfimpulse/validation'],
        };
      },
    },
    {
      name: 'output_contract',
      draft: (ctx) => {
        const target = pickTarget(ctx, 'skill', `${ctx.taskType}-skill`);
        if (target === null) return null;
        return {
          hypothesis: `Tightening the output contract of skill ${target} against ${ctx.cluster.failing_check} should stop end states that the grader must currently reject.`,
          kind: 'skill',
          target_ref: target,
          edits: [{ op: 'modify', path: `skills/${target}/output_contract`, before: 'lenient', after: `strict:${ctx.cluster.failing_check}` }],
          permissions: [],
          dependencies: ['@selfimpulse/validation'],
        };
      },
    },
    {
      name: 'recovery_step',
      draft: (ctx) => {
        const target = pickTarget(ctx, 'skill', `${ctx.taskType}-skill`);
        if (target === null) return null;
        return {
          hypothesis: `A recovery step in skill ${target} for signature "${ctx.cluster.error_signature}" should turn hard failures into replannable ones.`,
          kind: 'skill',
          target_ref: target,
          edits: [{ op: 'add', path: `skills/${target}/steps/recover_on_${ctx.sigSlug}`, before: null, after: `on ${ctx.cluster.error_signature}: replan once, then fail closed` }],
          permissions: [],
          dependencies: [],
        };
      },
    },
  ],
  create_skill: [
    {
      name: 'fix_pattern_skill',
      draft: (ctx) => ({
        hypothesis: `A new skill encapsulating the fix pattern for ${ctx.cluster.failing_check} in ${ctx.taskType} should remove the cluster without touching live skills (I1: the fix lands as a candidate).`,
        kind: 'skill',
        target_ref: null,
        edits: [{ op: 'add', path: `skills/derived/fix-${ctx.checkSlug}-${ctx.cluster.cluster_id}`, before: null, after: `normalize inputs; assert ${ctx.cluster.failing_check}; emit schema-valid end state` }],
        permissions: [],
        dependencies: ['@selfimpulse/validation'],
      }),
    },
    {
      name: 'boundary_guard_skill',
      draft: (ctx) => ({
        hypothesis: `A boundary guard skill for signature "${ctx.cluster.error_signature}" should catch the failure mode at the current failure boundary before it reaches the tools.`,
        kind: 'skill',
        target_ref: null,
        edits: [{ op: 'add', path: `skills/derived/guard-${ctx.sigSlug}`, before: null, after: `detect ${ctx.cluster.error_signature}; route to the verified path` }],
        permissions: [],
        dependencies: [],
      }),
    },
    {
      name: 'task_wrapper_skill',
      draft: (ctx) => ({
        hypothesis: `A wrapper skill for ${ctx.taskType} tasks with the ${ctx.cluster.failing_check} shape should standardize the whole episode around the known-good path.`,
        kind: 'skill',
        target_ref: null,
        edits: [{ op: 'add', path: `skills/derived/wrap-${ctx.taskType}`, before: null, after: `plan → validate (${ctx.cluster.failing_check}) → execute → verify` }],
        permissions: [],
        dependencies: ['@selfimpulse/stdlib'],
      }),
    },
  ],
  merge_skills: [
    {
      name: 'merge_overlapping',
      draft: (ctx) => {
        const [a, b] = pickTwoTargets(ctx, 'skill', `${ctx.taskType}-skill`);
        return {
          hypothesis: `Merging overlapping skills ${a} and ${b} should remove the inconsistent handling that produces "${ctx.cluster.error_signature}" in ${ctx.taskType}.`,
          kind: 'skill',
          target_ref: a,
          edits: [
            { op: 'remove', path: `skills/${a}`, before: 'active', after: null },
            { op: 'remove', path: `skills/${b}`, before: 'active', after: null },
            { op: 'add', path: `skills/merged/${ctx.checkSlug}-${ctx.taskType}`, before: null, after: `union of ${a} + ${b} with one shared ${ctx.cluster.failing_check} contract` },
          ],
          permissions: [],
          dependencies: [],
        };
      },
    },
    {
      name: 'merge_with_guard',
      draft: (ctx) => {
        const [a, b] = pickTwoTargets(ctx, 'skill', `${ctx.taskType}-skill`);
        return {
          hypothesis: `Merging ${a} into ${b} behind a shared ${ctx.cluster.failing_check} guard should eliminate the divergence between the two paths.`,
          kind: 'skill',
          target_ref: b,
          edits: [
            { op: 'remove', path: `skills/${a}`, before: 'active', after: null },
            { op: 'modify', path: `skills/${b}/preconditions`, before: '[]', after: `["shared guard: ${ctx.cluster.failing_check}"]` },
          ],
          permissions: [],
          dependencies: ['@selfimpulse/validation'],
        };
      },
    },
  ],
  split_skill: [
    {
      name: 'split_by_failure_mode',
      draft: (ctx) => {
        const target = pickTarget(ctx, 'skill', `${ctx.taskType}-skill`);
        if (target === null) return null;
        return {
          hypothesis: `Splitting overloaded skill ${target} into a focused skill for the ${ctx.cluster.failing_check} failure mode should let each half stay inside its verified envelope.`,
          kind: 'skill',
          target_ref: target,
          edits: [
            { op: 'remove', path: `skills/${target}`, before: 'overloaded', after: null },
            { op: 'add', path: `skills/split/${ctx.checkSlug}-core`, before: null, after: `core of ${target} without the ${ctx.cluster.failing_check} path` },
            { op: 'add', path: `skills/split/${ctx.checkSlug}-edge`, before: null, after: `edge handling for ${ctx.cluster.error_signature}` },
          ],
          permissions: [],
          dependencies: [],
        };
      },
    },
    {
      name: 'split_untrusted_path',
      draft: (ctx) => {
        const target = pickTarget(ctx, 'skill', `${ctx.taskType}-skill`);
        if (target === null) return null;
        return {
          hypothesis: `Isolating the untrusted-content path of skill ${target} into its own artifact should stop external content steering execution (I7).`,
          kind: 'skill',
          target_ref: target,
          edits: [
            { op: 'remove', path: `skills/${target}`, before: 'mixed-trust', after: null },
            { op: 'add', path: `skills/split/${ctx.sigSlug}-trusted`, before: null, after: 'trusted path only' },
            { op: 'add', path: `skills/split/${ctx.sigSlug}-quarantined`, before: null, after: 'untrusted path: content stays data (I7)' },
          ],
          permissions: [],
          dependencies: [],
        };
      },
    },
  ],
  change_workflow: [
    {
      name: 'insert_verification_step',
      draft: (ctx) => ({
        hypothesis: `Inserting a verification step for ${ctx.cluster.failing_check} after the failing stage of the ${ctx.taskType} workflow should catch "${ctx.cluster.error_signature}" before the episode ends.`,
        kind: 'workflow',
        target_ref: `workflow/${ctx.taskType}`,
        edits: [{ op: 'add', path: `workflows/${ctx.taskType}/steps/verify_${ctx.checkSlug}`, before: null, after: `verify ${ctx.cluster.failing_check}; on failure replan once, then fail closed` }],
        permissions: [],
        dependencies: ['@selfimpulse/validation'],
      }),
    },
    {
      name: 'preflight_validation',
      draft: (ctx) => ({
        hypothesis: `A pre-flight validation node in the ${ctx.taskType} workflow should reject the "${ctx.cluster.error_signature}" input shape before any cost is spent.`,
        kind: 'workflow',
        target_ref: `workflow/${ctx.taskType}`,
        edits: [{ op: 'add', path: `workflows/${ctx.taskType}/nodes/preflight_${ctx.sigSlug}`, before: null, after: `preflight: reject ${ctx.cluster.error_signature} inputs` }],
        permissions: [],
        dependencies: ['@selfimpulse/validation'],
      }),
    },
    {
      name: 'earlier_verification',
      draft: (ctx) => ({
        hypothesis: `Moving ${ctx.taskType}'s verification earlier in the workflow should surface ${ctx.cluster.failing_check} failures while replanning is still possible.`,
        kind: 'workflow',
        target_ref: `workflow/${ctx.taskType}`,
        edits: [{ op: 'modify', path: `workflows/${ctx.taskType}/order`, before: 'execute→verify', after: 'validate→execute→verify' }],
        permissions: [],
        dependencies: [],
      }),
    },
  ],
  patch_tool_code: [
    {
      name: 'normalize_arguments',
      draft: (ctx) => {
        const target = pickTarget(ctx, 'tool_code', `${ctx.taskType}-tool`);
        if (target === null) return null;
        return {
          hypothesis: `Patching ${target} to coerce arguments to the declared schema before dispatch should remove the "${ctx.cluster.error_signature}" rejections from ${ctx.cluster.failing_check}.`,
          kind: 'tool_code',
          target_ref: target,
          edits: [{ op: 'modify', path: `tools/${target}/code/normalize_args`, before: 'passthrough', after: `coerce to schema before dispatch (${ctx.cluster.failing_check})` }],
          permissions: [],
          dependencies: ['@selfimpulse/validation'],
        };
      },
    },
    {
      name: 'error_mapping',
      draft: (ctx) => {
        const target = pickTarget(ctx, 'tool_code', `${ctx.taskType}-tool`);
        if (target === null) return null;
        return {
          hypothesis: `Mapping "${ctx.cluster.error_signature}" in ${target} to a typed, replannable error should stop silent retries from eating the budget.`,
          kind: 'tool_code',
          target_ref: target,
          edits: [{ op: 'modify', path: `tools/${target}/code/error_mapping`, before: 'none', after: `map ${ctx.cluster.error_signature} → typed_error(replan)` }],
          permissions: [],
          dependencies: [],
        };
      },
    },
    {
      name: 'guard_function',
      draft: (ctx) => {
        const target = pickTarget(ctx, 'tool_code', `${ctx.taskType}-tool`);
        if (target === null) return null;
        return {
          hypothesis: `A guard function in ${target} for signature "${ctx.cluster.error_signature}" should fail closed inside the tool instead of mid-episode.`,
          kind: 'tool_code',
          target_ref: target,
          edits: [{ op: 'add', path: `tools/${target}/code/guard_${ctx.sigSlug}`, before: null, after: `fail closed on ${ctx.cluster.error_signature}` }],
          permissions: [],
          dependencies: [],
        };
      },
    },
  ],
  change_routing_features: [
    {
      name: 'signature_bucket_feature',
      draft: (ctx) => ({
        hypothesis: `A routing feature bucketing "${ctx.cluster.error_signature}" should route ${ctx.taskType} episodes past the failing path once a verified alternative exists.`,
        kind: 'routing_features',
        target_ref: `routing/${ctx.taskType}`,
        edits: [{ op: 'add', path: `routing/features/${ctx.sigSlug}_bucket`, before: null, after: `route ${ctx.taskType} with signature ${ctx.cluster.error_signature} to the verified path` }],
        permissions: [],
        dependencies: [],
      }),
    },
    {
      name: 'raise_verification_depth',
      draft: (ctx) => ({
        hypothesis: `Raising the verification-depth feature for ${ctx.taskType} near the ${ctx.cluster.failing_check} boundary should make the router verify before committing (never below policy minimum).`,
        kind: 'routing_features',
        target_ref: `routing/${ctx.taskType}`,
        edits: [{ op: 'modify', path: `routing/weights/${ctx.taskType}`, before: 'verification_depth=low', after: 'verification_depth=high near failure boundary' }],
        permissions: [],
        dependencies: [],
      }),
    },
    {
      name: 'cost_guard_feature',
      draft: (ctx) => ({
        hypothesis: `A cost-guard routing feature for ${ctx.taskType} should keep episodes inside budget instead of joining the "${ctx.cluster.error_signature}" cluster.`,
        kind: 'routing_features',
        target_ref: `routing/${ctx.taskType}`,
        edits: [{ op: 'add', path: `routing/features/cost_guard_${ctx.taskType}`, before: null, after: `cap per-episode spend; prefer cheaper eligible arms within margin` }],
        permissions: [],
        dependencies: [],
      }),
    },
  ],
  propose_retirement: [
    {
      name: 'retire_least_used',
      draft: (ctx) => {
        const candidates = ctx.parents.filter((p) => p.kind === 'skill' && p.target_ref !== null);
        if (candidates.length === 0) return null;
        const least = [...candidates].sort((a, b) => (a.score ?? 0) - (b.score ?? 0))[0] as ParentArtifact;
        const target = least.target_ref;
        if (target === null) return null;
        return {
          hypothesis: `Retiring skill ${target} — the weakest performer on ${ctx.taskType} — should remove its contribution to "${ctx.cluster.error_signature}" if nothing regresses without it.`,
          kind: 'retirement',
          target_ref: target,
          edits: [{ op: 'remove', path: `skills/${target}`, before: 'active', after: null }],
          permissions: [],
          dependencies: [],
        };
      },
    },
    {
      name: 'retire_conflicting',
      draft: (ctx) => {
        const [a] = pickTwoTargets(ctx, 'skill', `${ctx.taskType}-skill`);
        return {
          hypothesis: `Retiring skill ${a}, which overlaps the ${ctx.cluster.failing_check} path in ${ctx.taskType}, should simplify routing once replay shows no regression without it.`,
          kind: 'retirement',
          target_ref: a,
          edits: [{ op: 'remove', path: `skills/${a}`, before: 'active', after: null }],
          permissions: [],
          dependencies: [],
        };
      },
    },
  ],
};

// ---------------------------------------------------------------------------
// The generator
// ---------------------------------------------------------------------------

/** Build the candidate generator. */
export function createCandidateGenerator(deps: GeneratorDeps): CandidateGenerator {
  return {
    generateForCluster(cluster, options) {
      const category = categoryOf(cluster.failing_check, cluster.error_signature);
      const requested = options?.operators;
      const operators = requested && requested.length > 0
        ? requested
        : (CATEGORY_OPERATORS[category] ?? CATEGORY_OPERATORS.unknown as readonly CandidateOperator[]).slice(0, deps.settings.candidatesPerCluster);

      const rng = makeRng(seedOf([String(deps.seed), cluster.cluster_id]));
      const checkSlug = slug(cluster.failing_check);
      const sigSlug = slug(cluster.error_signature);
      const ctx: DraftContext = { cluster, parents: deps.parents(), rng, taskType: cluster.task_type, checkSlug, sigSlug };

      // Past rejection memory for THIS cluster: the generator must not
      // re-proppose an already-rejected diff (§9.3).
      const rejectedHashes = new Set(deps.rejections(cluster.cluster_id).map((r) => r.diff_hash));

      // Target dev cases for the cluster's task type — dev listing only;
      // the slice cannot list holdout (I3), and the tests assert it.
      const targetCases = deps.trust
        .cases('dev', cluster.task_type, deps.settings.maxTargetCases)
        .map((c) => c.id);

      const generated: GeneratedCandidate[] = [];
      for (const operator of operators) {
        const playbook = OPERATOR_PLAYBOOKS[operator];
        let chosen: { draft: OperatorDraft; strategy: string } | null = null;
        for (const strategy of playbook) {
          const draft = strategy.draft(ctx);
          if (draft === null) continue;
          if (draft.edits.length === 0) continue;
          if (draft.edits.length > deps.settings.maxDiffEdits) continue;
          const hash = diffHash(operator, draft.target_ref, draft.edits);
          if (rejectedHashes.has(hash)) continue;
          chosen = { draft, strategy: strategy.name };
          break;
        }
        if (chosen === null) continue;

        const artifactId = newId('artifact', nextSeq());
        const artifact: CandidateArtifact = {
          artifact_id: artifactId,
          operator,
          kind: chosen.draft.kind,
          target_ref: chosen.draft.target_ref,
          diff: chosen.draft.edits,
          permissions_requested: chosen.draft.permissions,
          dependencies: chosen.draft.dependencies,
        };
        const parentArtifact = ctx.parents.length > 0 ? (ctx.parents[0] as ParentArtifact).artifact_id : undefined;
        const record: CandidateRecord = {
          id: newId('candidate', nextSeq()),
          tenant_id: deps.tenantId,
          created_at: deps.clock.now(),
          schema_version: 1,
          artifact_ref: artifactId,
          parent: parentArtifact ?? 'art_000000',
          hypothesis: chosen.draft.hypothesis,
          target_cases: targetCases,
          state: 'proposed',
          rejection_reason: null,
          gate_goal: gateGoalFor(cluster.failing_check),
        };
        generated.push({
          record,
          artifact,
          cluster_id: cluster.cluster_id,
          diff_hash: diffHash(operator, artifact.target_ref, artifact.diff),
        });
      }
      return generated;
    },
  };
}

/** The diff hash rejection memory is keyed on (operator, target, edits). */
export function diffHash(operator: CandidateOperator, targetRef: string | null, edits: readonly ArtifactEdit[]): string {
  return contentHash(`${operator}|${targetRef ?? 'new'}|${stableStringify(edits)}`);
}

/** Slug a check/signature into a path-safe token. */
function slug(text: string): string {
  const slugified = text.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  return slugified === '' ? 'unnamed' : slugified.slice(0, 32);
}
