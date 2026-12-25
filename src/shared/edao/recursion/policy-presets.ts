/**
 * recursion/policy-presets.ts — Named spawn-policy presets (capability 4).
 *
 * A `SpawnPolicy` is the six-field spawning rights record every template
 * carries (see `../types`): whether the agent may spawn at all,
 * which child templates it may use, how wide its fan-out may grow, how
 * many descendants its root may accumulate, what share of its remaining
 * budget each child carves, and whether those children may themselves
 * spawn. The guard intersects the request policy, the template policy
 * and every ancestor policy on the chain (`intersectPolicies`: mins +
 * ANDs, never wider), so a preset is exactly the "stance" a template
 * family takes before intersection narrows it further.
 *
 * Twelve presets ship with the platform, each with a real rationale:
 *
 * | id                   | fan-out | descendants | share | grandchildren |
 * |----------------------|---------|-------------|-------|---------------|
 * | solo-leaf            | —       | —           | —     | —             |
 * | narrow-chain         | 1       | 12          | 0.50  | yes           |
 * | wide-research        | 8       | 16          | 0.12  | no            |
 * | guarded-probe        | 2       | 2           | 0.05  | no            |
 * | blast-radius-cap     | 3       | 5           | 0.10  | yes           |
 * | pyramid              | 3       | 12          | 0.30  | yes           |
 * | expedition           | 4       | 10          | 0.20  | yes           |
 * | lone-wolf-researcher | 1       | 1           | 0.15  | no            |
 * | staffed-investigation| 6       | 8           | 0.25  | no            |
 * | swarm-sweep          | 12      | 24          | 0.08  | no            |
 * | containment          | 1       | 2           | 0.05  | no            |
 * | microscope           | 1       | 3           | 0.10  | yes           |
 *
 * All numbers obey the guard's invariants: `maxFanout` is an integer
 * ≥ 1, `maxDescendants` ≥ 0, `childBudgetShare` lies in (0, 1] (a child
 * must be able to fund at least `MIN_VIABLE_CHILD_TOKENS` of work).
 * Even the dormant `solo-leaf` preset keeps a syntactically valid share
 * so intersecting it can never produce an invalid policy record.
 *
 * The algebra helpers keep composition honest:
 * - {@link mergeSpawnPolicy} — field-wise patching that can only
 *   NARROW (numeric mins, boolean ANDs, list intersection);
 * - {@link clampSpawnPolicy} — platform ceilings applied on top;
 * - {@link spawnPolicySummary} — the deterministic one-line shape a
 *   dashboard or CLI renders for each preset.
 */

import type { SpawnPolicy } from '../types';
import { EdaoError } from '../types';

// ---------------------------------------------------------------------------
// Shape validation
// ---------------------------------------------------------------------------

/** Violation list produced by {@link validateSpawnPolicyShape}. */
export interface SpawnPolicyProblem {
  readonly field: string;
  readonly message: string;
}

/**
 * Validate the invariants the guard and the template compiler both
 * enforce on a SpawnPolicy: integer fan-out ≥ 1, integer descendants
 * ≥ 0, budget share in (0, 1], and a well-formed allow-list. Returns
 * the full repair list (empty means the record is sound).
 */
export function validateSpawnPolicyShape(policy: SpawnPolicy): readonly SpawnPolicyProblem[] {
  const problems: SpawnPolicyProblem[] = [];
  if (typeof policy.canSpawn !== 'boolean') {
    problems.push({ field: 'canSpawn', message: 'canSpawn must be a boolean' });
  }
  if (!Number.isInteger(policy.maxFanout) || policy.maxFanout < 1) {
    problems.push({ field: 'maxFanout', message: `maxFanout must be an integer ≥ 1 (got ${JSON.stringify(policy.maxFanout)})` });
  }
  if (!Number.isInteger(policy.maxDescendants) || policy.maxDescendants < 0) {
    problems.push({ field: 'maxDescendants', message: `maxDescendants must be an integer ≥ 0 (got ${JSON.stringify(policy.maxDescendants)})` });
  }
  if (typeof policy.childBudgetShare !== 'number' || !Number.isFinite(policy.childBudgetShare)
    || policy.childBudgetShare <= 0 || policy.childBudgetShare > 1) {
    problems.push({ field: 'childBudgetShare', message: `childBudgetShare must lie in (0, 1] (got ${JSON.stringify(policy.childBudgetShare)})` });
  }
  if (typeof policy.childrenCanSpawn !== 'boolean') {
    problems.push({ field: 'childrenCanSpawn', message: 'childrenCanSpawn must be a boolean' });
  }
  if (policy.allowedChildTemplateIds !== 'any') {
    if (!Array.isArray(policy.allowedChildTemplateIds)
      || policy.allowedChildTemplateIds.some((id) => typeof id !== 'string' || id.length === 0)) {
      problems.push({ field: 'allowedChildTemplateIds', message: 'allowedChildTemplateIds must be "any" or an array of non-empty template ids' });
    }
  }
  return problems;
}

/** Throw `EDAO_INVALID` when a policy record breaks the shape rules. */
function assertSpawnPolicyShape(policy: SpawnPolicy, label: string): void {
  const problems = validateSpawnPolicyShape(policy);
  if (problems.length > 0) {
    throw new EdaoError('EDAO_INVALID', `invalid ${label}: ${problems.map((problem) => `${problem.field}: ${problem.message}`).join('; ')}`, {
      problems: problems.map((problem) => problem.field),
    });
  }
}

// ---------------------------------------------------------------------------
// The twelve presets
// ---------------------------------------------------------------------------

/**
 * The do-nothing agent: this template never spawns. The numeric fields
 * stay syntactically valid (fan-out 1, descendants 0, a real share) so
 * intersections with spawning ancestors remain well-formed — the
 * `canSpawn: false` flag alone carries the refusal.
 */
export const SOLO_LEAF_PRESET: SpawnPolicy = {
  canSpawn: false,
  allowedChildTemplateIds: [],
  maxFanout: 1,
  maxDescendants: 0,
  childBudgetShare: 0.1,
  childrenCanSpawn: false,
};

/**
 * Deep but exactly one-wide: a chain of specialists where each agent
 * delegates to one successor. Fan-out is pinned to 1 so the branch can
 * only grow downward, and the generous 0.5 share funds the successor
 * without starving the parent — the chain's depth is bounded by the
 * guard's `maxDepth` and by the 12-descendant root quota.
 */
export const NARROW_CHAIN_PRESET: SpawnPolicy = {
  canSpawn: true,
  allowedChildTemplateIds: 'any',
  maxFanout: 1,
  maxDescendants: 12,
  childBudgetShare: 0.5,
  childrenCanSpawn: true,
};

/**
 * Shallow but wide: a researcher that fans eight leaf scouts out at
 * once and merges their answers. Children cannot spawn (`childrenCanSpawn:
 * false` keeps the tree exactly two levels deep) and the 0.12 share
 * keeps each scout lean — a wide fan-out with fat children would
 * exhaust the parent's budget after two scouts.
 */
export const WIDE_RESEARCH_PRESET: SpawnPolicy = {
  canSpawn: true,
  allowedChildTemplateIds: 'any',
  maxFanout: 8,
  maxDescendants: 16,
  childBudgetShare: 0.12,
  childrenCanSpawn: false,
};

/**
 * A careful first contact: two tiny probes, no grandchildren, the
 * smallest share the budget plane can still carve (5% of the parent's
 * remaining tokens). Use it for templates touching unknown data — the
 * probe can look, but it cannot escalate into a subtree.
 */
export const GUARDED_PROBE_PRESET: SpawnPolicy = {
  canSpawn: true,
  allowedChildTemplateIds: 'any',
  maxFanout: 2,
  maxDescendants: 2,
  childBudgetShare: 0.05,
  childrenCanSpawn: false,
};

/**
 * Few descendants, small share: the blast-radius contract. Children
 * may spawn (sometimes the fix needs a sub-check), but the whole root
 * may never accumulate more than five descendants and every child
 * carries a tenth of its parent — a runaway branch starves itself
 * long before it becomes an incident.
 */
export const BLAST_RADIUS_CAP_PRESET: SpawnPolicy = {
  canSpawn: true,
  allowedChildTemplateIds: 'any',
  maxFanout: 3,
  maxDescendants: 5,
  childBudgetShare: 0.1,
  childrenCanSpawn: true,
};

/**
 * Staged fan-out: a coordinator that spawns a small tier of three
 * workers, each of which may spawn its own small tier. The 0.3 share
 * is calibrated for two levels — a grandchild still sees roughly 9%
 * of the root's original budget, enough for real work, not enough for
 * a fourth level to be worth anyone's tokens.
 */
export const PYRAMID_PRESET: SpawnPolicy = {
  canSpawn: true,
  allowedChildTemplateIds: 'any',
  maxFanout: 3,
  maxDescendants: 12,
  childBudgetShare: 0.3,
  childrenCanSpawn: true,
};

/**
 * The moderate everything: four children wide, ten descendants deep,
 * a fifth of the budget per child, grandchildren allowed. The balanced
 * default for templates that genuinely do not know yet whether they
 * need depth, width or both — narrow enough to survive a strict guard,
 * roomy enough that ordinary research flows never hit the walls.
 */
export const EXPEDITION_PRESET: SpawnPolicy = {
  canSpawn: true,
  allowedChildTemplateIds: 'any',
  maxFanout: 4,
  maxDescendants: 10,
  childBudgetShare: 0.2,
  childrenCanSpawn: true,
};

/**
 * One helper, one question: the researcher that is allowed exactly one
 * leaf assistant and nothing else. Fan-out 1 with `maxDescendants: 1`
 * means the helper itself cannot spawn, so the whole subtree is the
 * parent plus one specialist — the cheapest delegation that still
 * counts as delegation.
 */
export const LONE_WOLF_RESEARCHER_PRESET: SpawnPolicy = {
  canSpawn: true,
  allowedChildTemplateIds: 'any',
  maxFanout: 1,
  maxDescendants: 1,
  childBudgetShare: 0.15,
  childrenCanSpawn: false,
};

/**
 * A lead with a staff: six leaf specialists under one investigator,
 * no grandchildren (the staff reports to the lead, not to each other).
 * The quarter-share keeps the staff comfortably funded while the lead
 * retains half its budget for synthesis — the shape of a staffed
 * incident investigation.
 */
export const STAFFED_INVESTIGATION_PRESET: SpawnPolicy = {
  canSpawn: true,
  allowedChildTemplateIds: 'any',
  maxFanout: 6,
  maxDescendants: 8,
  childBudgetShare: 0.25,
  childrenCanSpawn: false,
};

/**
 * A saturation sweep: twelve leaf workers scattered over a wide
 * problem space at the thinnest share in the library (8%). Depth is
 * flat by design — the sweep's value comes from coverage, not
 * recursion, and the 24-descendant root quota leaves room for a
 * second wave after the first one reports.
 */
export const SWARM_SWEEP_PRESET: SpawnPolicy = {
  canSpawn: true,
  allowedChildTemplateIds: 'any',
  maxFanout: 12,
  maxDescendants: 24,
  childBudgetShare: 0.08,
  childrenCanSpawn: false,
};

/**
 * The containment stance: one child at a time, two descendants total,
 * no grandchildren, the minimum-viable share. Tighter than a guarded
 * probe on the WIDTH axis (a contained agent can never fork), and the
 * intent differs too — containment is what you apply to a template
 * that has ALREADY misbehaved, as a temporary leash its own policy
 * cannot widen through merge or clamp.
 */
export const CONTAINMENT_PRESET: SpawnPolicy = {
  canSpawn: true,
  allowedChildTemplateIds: 'any',
  maxFanout: 1,
  maxDescendants: 2,
  childBudgetShare: 0.05,
  childrenCanSpawn: false,
};

/**
 * Depth three, width one, tiny budgets: the microscope drills a
 * single line of magnification three levels down. Grandchildren are
 * allowed (the third level IS a grandchild), each level keeps a tenth
 * of what came before, and the guard's duplicate-signature window is
 * what stops the drill from becoming a loop.
 */
export const MICROSCOPE_PRESET: SpawnPolicy = {
  canSpawn: true,
  allowedChildTemplateIds: 'any',
  maxFanout: 1,
  maxDescendants: 3,
  childBudgetShare: 0.1,
  childrenCanSpawn: true,
};

/** The twelve preset ids, in declaration order. */
export const SPAWN_POLICY_PRESET_IDS: readonly string[] = [
  'solo-leaf',
  'narrow-chain',
  'wide-research',
  'guarded-probe',
  'blast-radius-cap',
  'pyramid',
  'expedition',
  'lone-wolf-researcher',
  'staffed-investigation',
  'swarm-sweep',
  'containment',
  'microscope',
] as const;

/** The preset table, keyed exactly by {@link SPAWN_POLICY_PRESET_IDS}. */
export const SPAWN_POLICY_PRESETS: Readonly<Record<string, SpawnPolicy>> = {
  'solo-leaf': SOLO_LEAF_PRESET,
  'narrow-chain': NARROW_CHAIN_PRESET,
  'wide-research': WIDE_RESEARCH_PRESET,
  'guarded-probe': GUARDED_PROBE_PRESET,
  'blast-radius-cap': BLAST_RADIUS_CAP_PRESET,
  pyramid: PYRAMID_PRESET,
  expedition: EXPEDITION_PRESET,
  'lone-wolf-researcher': LONE_WOLF_RESEARCHER_PRESET,
  'staffed-investigation': STAFFED_INVESTIGATION_PRESET,
  'swarm-sweep': SWARM_SWEEP_PRESET,
  containment: CONTAINMENT_PRESET,
  microscope: MICROSCOPE_PRESET,
};

/**
 * Look one preset up by id. Unknown ids resolve to null — the caller
 * (template compiler, operator tooling) decides whether to fall back
 * to a default or refuse the reference.
 */
export function spawnPolicyPresetById(id: string): SpawnPolicy | null {
  return SPAWN_POLICY_PRESETS[id] ?? null;
}

// ---------------------------------------------------------------------------
// Merge algebra
// ---------------------------------------------------------------------------

/**
 * Merge a patch into a base policy, field by field, in the only
 * direction the platform trusts: NARROWER. Numeric fields take the
 * min (a patch may tighten fan-out, descendant quota or share but
 * never widen them), booleans AND (a patch may revoke spawning rights
 * but never grant them), and the allow-lists intersect exactly like
 * the guard's `intersectPolicies` — 'any' is neutral, two concrete
 * lists keep the base's order of the surviving entries, and an
 * intersection that empties stays empty (allow nothing). Both inputs
 * are shape-validated; the result is guaranteed to be a sound policy
 * that is never wider than either input.
 */
export function mergeSpawnPolicy(base: SpawnPolicy, patch: SpawnPolicy): SpawnPolicy {
  assertSpawnPolicyShape(base, 'base spawn policy');
  assertSpawnPolicyShape(patch, 'patch spawn policy');
  return {
    canSpawn: base.canSpawn && patch.canSpawn,
    allowedChildTemplateIds: intersectAllowedLists(base.allowedChildTemplateIds, patch.allowedChildTemplateIds),
    maxFanout: Math.min(base.maxFanout, patch.maxFanout),
    maxDescendants: Math.min(base.maxDescendants, patch.maxDescendants),
    childBudgetShare: Math.min(base.childBudgetShare, patch.childBudgetShare),
    childrenCanSpawn: base.childrenCanSpawn && patch.childrenCanSpawn,
  };
}

/** Intersect two allow-lists with 'any' as the neutral element. */
function intersectAllowedLists(
  base: readonly string[] | 'any',
  patch: readonly string[] | 'any',
): readonly string[] | 'any' {
  if (base === 'any' && patch === 'any') return 'any';
  if (base === 'any') return [...patch];
  if (patch === 'any') return [...base];
  return base.filter((id) => patch.includes(id));
}

// ---------------------------------------------------------------------------
// Platform ceilings
// ---------------------------------------------------------------------------

/** The numeric ceilings a platform (or tenant) may impose on spawn policies. */
export interface SpawnPolicyCeilings {
  /** Maximum fan-out any single agent may hold. */
  readonly maxFanout: number;
  /** Maximum descendant quota any root may hold. */
  readonly maxDescendants: number;
  /** Maximum budget share any child may carve. */
  readonly childBudgetShare: number;
}

/**
 * Clamp one policy to platform ceilings: every numeric field takes the
 * min of the policy and its ceiling, booleans and allow-lists pass
 * through untouched (a ceiling is a magnitude bound, not a rights
 * change). Invalid ceilings throw `EDAO_INVALID`; the result is never
 * wider than the input and never wider than the ceilings.
 */
export function clampSpawnPolicy(policy: SpawnPolicy, ceilings: SpawnPolicyCeilings): SpawnPolicy {
  assertSpawnPolicyShape(policy, 'spawn policy');
  const problems: string[] = [];
  if (!Number.isInteger(ceilings.maxFanout) || ceilings.maxFanout < 1) {
    problems.push(`maxFanout ceiling must be an integer ≥ 1 (got ${JSON.stringify(ceilings.maxFanout)})`);
  }
  if (!Number.isInteger(ceilings.maxDescendants) || ceilings.maxDescendants < 0) {
    problems.push(`maxDescendants ceiling must be an integer ≥ 0 (got ${JSON.stringify(ceilings.maxDescendants)})`);
  }
  if (typeof ceilings.childBudgetShare !== 'number' || !Number.isFinite(ceilings.childBudgetShare)
    || ceilings.childBudgetShare <= 0 || ceilings.childBudgetShare > 1) {
    problems.push(`childBudgetShare ceiling must lie in (0, 1] (got ${JSON.stringify(ceilings.childBudgetShare)})`);
  }
  if (problems.length > 0) {
    throw new EdaoError('EDAO_INVALID', `invalid spawn policy ceilings: ${problems.join('; ')}`, { problems });
  }
  return {
    ...policy,
    maxFanout: Math.min(policy.maxFanout, ceilings.maxFanout),
    maxDescendants: Math.min(policy.maxDescendants, ceilings.maxDescendants),
    childBudgetShare: Math.min(policy.childBudgetShare, ceilings.childBudgetShare),
  };
}

// ---------------------------------------------------------------------------
// Summaries for UI + CLI
// ---------------------------------------------------------------------------

/** The structural shape a policy's numbers describe. */
export type SpawnPolicyShape = 'dormant' | 'chain' | 'fan' | 'tree' | 'bush';

/** The deterministic one-record summary a dashboard renders per policy. */
export interface SpawnPolicySummary {
  /** Preset id when the policy IS a preset, else null. */
  readonly presetId: string | null;
  /** The structural shape (see {@link SpawnPolicyShape}). */
  readonly shape: SpawnPolicyShape;
  /** One stable line of prose (byte-identical for identical inputs). */
  readonly text: string;
  readonly canSpawn: boolean;
  readonly maxFanout: number;
  readonly maxDescendants: number;
  readonly childBudgetShare: number;
  readonly allowsAnyChild: boolean;
  readonly grandchildSpawns: boolean;
}

/**
 * Classify the structural shape of a policy from its numbers: dormant
 * (cannot spawn), chain (width 1 with grandchildren), fan (width ≥ 5
 * without grandchildren), tree (width > 1 with grandchildren) and
 * bush (everything else — narrow, flat delegation).
 */
export function classifySpawnShape(policy: SpawnPolicy): SpawnPolicyShape {
  if (!policy.canSpawn) return 'dormant';
  if (policy.maxFanout === 1) return policy.childrenCanSpawn ? 'chain' : 'bush';
  if (!policy.childrenCanSpawn) return policy.maxFanout >= 5 ? 'fan' : 'bush';
  return 'tree';
}

/**
 * Render one policy as a deterministic summary record: the preset id
 * (when the policy is byte-equal to a preset), the classified shape,
 * and a one-line prose digest the dashboard and CLI print verbatim.
 */
export function spawnPolicySummary(policy: SpawnPolicy): SpawnPolicySummary {
  assertSpawnPolicyShape(policy, 'spawn policy');
  const presetId = SPAWN_POLICY_PRESET_IDS.find((id) => SPAWN_POLICY_PRESETS[id] === policy) ?? null;
  const shape = classifySpawnShape(policy);
  const label = presetId ?? 'custom';
  const allowsAnyChild = policy.allowedChildTemplateIds === 'any';
  const allows = policy.canSpawn ? (allowsAnyChild ? 'any child' : `${policy.allowedChildTemplateIds.length} allowed child templates`) : 'nothing';
  const text = `${label}: ${shape} — spawn ${policy.canSpawn ? 'yes' : 'no'}, fan-out ≤ ${policy.maxFanout},`
    + ` descendants ≤ ${policy.maxDescendants}, share ${policy.childBudgetShare}, allows ${allows},`
    + ` grandchildren ${policy.childrenCanSpawn ? 'yes' : 'no'}`;
  return {
    presetId,
    shape,
    text,
    canSpawn: policy.canSpawn,
    maxFanout: policy.maxFanout,
    maxDescendants: policy.maxDescendants,
    childBudgetShare: policy.childBudgetShare,
    allowsAnyChild,
    grandchildSpawns: policy.childrenCanSpawn,
  };
}

/** Every preset's summary, in declaration order (dashboard + CLI tables). */
export function spawnPolicyPresetSummaries(): readonly SpawnPolicySummary[] {
  return SPAWN_POLICY_PRESET_IDS.map((id) => spawnPolicySummary(SPAWN_POLICY_PRESETS[id] ?? SOLO_LEAF_PRESET));
}

// ---------------------------------------------------------------------------
// Preset rationale texts (UI + template-catalog rendering)
// ---------------------------------------------------------------------------

/**
 * The rationale paragraph of every preset, keyed by id — the prose the
 * template catalog and the dashboard render next to a preset badge
 * (the `SpawnPolicy` record itself carries no documentation fields by
 * contract, so the text lives beside it, never inside it).
 */
export const SPAWN_PRESET_RATIONALES: Readonly<Record<string, string>> = {
  'solo-leaf':
    'A leaf worker: it does its own work and never delegates. The numeric fields stay valid so the policy '
    + 'intersects cleanly with spawning ancestors, but the canSpawn flag alone answers every spawn request '
    + 'with a refusal. Choose it for terminal specialists — writers, verifiers, summarizers — where '
    + 'delegation would only add latency.',
  'narrow-chain':
    'Exactly one child at a time, but the chain may run deep. Each agent hands the baton to one successor '
    + 'and keeps half its remaining budget for itself, so long chains stay funded without a single wide '
    + 'fork. Choose it for drill-down investigations and stepwise refinement pipelines.',
  'wide-research':
    'Eight leaf scouts at once, two levels total. The thin 12% share funds a question and an answer per '
    + 'scout, and the childrenCanSpawn refusal keeps the fan-out from compounding into a forest. Choose it '
    + 'for coverage questions where breadth beats depth.',
  'guarded-probe':
    'Two probes, no grandchildren, the minimum carve the budget plane allows. The probe can look at unknown '
    + 'data and report, but it cannot escalate into a subtree. Choose it for first contact with untrusted '
    + 'inputs, third-party corpora or freshly registered templates.',
  'blast-radius-cap':
    'A hard ceiling on how much damage one agent tree can do: five descendants per root, a tenth of the '
    + 'parent per child. Children may spawn, so a genuine sub-task survives, but a runaway branch starves '
    + 'itself within two levels. Choose it for cost-sensitive tenants and shared pools.',
  pyramid:
    'A coordinator, a tier of three workers, and (rarely) one more tier under those. The 30% share is '
    + 'calibrated for exactly two funded levels: a grandchild still sees ~9% of the root grant. Choose it '
    + 'for decompositions with a real hierarchy — plan, execute, verify.',
  expedition:
    'The balanced stance when the workload shape is genuinely unknown: four wide, ten deep, a fifth of the '
    + 'budget per child, grandchildren allowed. Narrow enough to survive a strict guard, roomy enough that '
    + 'ordinary research never hits a wall. Choose it as the default for explorer archetypes.',
  'lone-wolf-researcher':
    'One assistant, one question, one level. Fan-out 1 with a single descendant means the subtree is the '
    + 'researcher plus exactly one specialist — the cheapest delegation that still counts. Choose it for '
    + 'self-reliant archetypes that need a second opinion, not a team.',
  'staffed-investigation':
    'A lead investigator with six leaf specialists and a quarter of the budget each. The staff reports to '
    + 'the lead, never to each other, and the lead keeps half its tokens for synthesis. Choose it for '
    + 'incident timelines, post-mortems and multi-angle audits.',
  'swarm-sweep':
    'Twelve workers, the thinnest share in the library, flat by design. The sweep buys coverage, not '
    + 'recursion, and the 24-descendant quota leaves room for a second wave after the first reports. '
    + 'Choose it for inventory sweeps, catalog-wide checks and saturation probing.',
  containment:
    'The leash applied to a template that has already misbehaved: one child at a time, two descendants '
    + 'total, the minimum share, no grandchildren. Tighter than a guarded probe on the width axis — a '
    + 'contained agent can never fork — and mergeSpawnPolicy guarantees the template cannot widen the '
    + 'leash back. Apply it temporarily, then relax to the stance the incident post-mortem justifies.',
  microscope:
    'One line of magnification drilled three levels deep: fan-out 1, three descendants, grandchildren '
    + 'allowed because the third level IS the grandchild. Each level keeps a tenth of the last, and the '
    + 'cycle detector — not the fan-out — is what stops the drill from looping. Choose it for root-cause '
    + 'chains where every answer begs one more "why".',
};

/** The rationale text of one preset (empty string for unknown ids). */
export function spawnPresetRationale(id: string): string {
  return SPAWN_PRESET_RATIONALES[id] ?? '';
}

// ---------------------------------------------------------------------------
// Preset recommendation + preset-chain algebra
// ---------------------------------------------------------------------------

/**
 * The numeric distance between two policies — how far a stance is from
 * a preset: one point per differing boolean/list shape, plus the
 * magnitude ratio of the numeric fields (fan-out, descendants, share).
 * Zero means byte-equal stances. Pure and deterministic.
 */
export function spawnPolicyDistance(a: SpawnPolicy, b: SpawnPolicy): number {
  const ratio = (x: number, y: number): number => {
    if (x === y) return 0;
    const max = Math.max(x, y);
    return max === 0 ? 0 : Math.abs(x - y) / max;
  };
  const listDistance = (x: readonly string[] | 'any', y: readonly string[] | 'any'): number => {
    if (x === 'any' && y === 'any') return 0;
    if (x === 'any' || y === 'any') return 1;
    const shared = x.filter((id) => y.includes(id)).length;
    const widest = Math.max(x.length, y.length);
    return widest === 0 ? 0 : 1 - shared / widest;
  };
  return (
    (a.canSpawn === b.canSpawn ? 0 : 2)
    + (a.childrenCanSpawn === b.childrenCanSpawn ? 0 : 1)
    + listDistance(a.allowedChildTemplateIds, b.allowedChildTemplateIds)
    + ratio(a.maxFanout, b.maxFanout)
    + ratio(a.maxDescendants, b.maxDescendants)
    + ratio(a.childBudgetShare, b.childBudgetShare)
  );
}

/** The recommendation {@link closestSpawnPreset} returns. */
export interface SpawnPresetRecommendation {
  /** The closest preset id. */
  readonly id: string;
  /** The preset policy itself. */
  readonly preset: SpawnPolicy;
  /** Distance to the target (0 ⇒ exact match). */
  readonly distance: number;
  /** The preset's summary record (shape + prose line). */
  readonly summary: SpawnPolicySummary;
}

/**
 * Recommend the preset closest to a desired stance. Ties resolve by
 * declaration order (stable): the first preset with the minimal
 * distance wins. Useful for tooling that turns an operator's numeric
 * wishes into a named, documented policy instead of an anonymous one.
 */
export function closestSpawnPreset(target: SpawnPolicy): SpawnPresetRecommendation {
  assertSpawnPolicyShape(target, 'target spawn policy');
  let bestId = SPAWN_POLICY_PRESET_IDS[0] ?? 'solo-leaf';
  let bestPreset = SPAWN_POLICY_PRESETS[bestId] ?? SOLO_LEAF_PRESET;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const id of SPAWN_POLICY_PRESET_IDS) {
    const preset = SPAWN_POLICY_PRESETS[id] ?? SOLO_LEAF_PRESET;
    const distance = spawnPolicyDistance(target, preset);
    if (distance < bestDistance) {
      bestId = id;
      bestPreset = preset;
      bestDistance = distance;
    }
  }
  return { id: bestId, preset: bestPreset, distance: bestDistance, summary: spawnPolicySummary(bestPreset) };
}

/**
 * Intersect the presets named by id, in argument order — the
 * convenient spelling of `intersectPolicies` for preset-based chains
 * ("what does a narrow-chain parent under a containment ceiling
 * actually allow?"). Unknown ids throw `EDAO_NOT_FOUND` before any
 * intersection runs; at least one id is required.
 */
export function intersectPresetPolicies(...ids: readonly string[]): SpawnPolicy {
  if (ids.length === 0) {
    throw new EdaoError('EDAO_INVALID', 'intersectPresetPolicies requires at least one preset id', {});
  }
  const policies: SpawnPolicy[] = [];
  for (const id of ids) {
    const preset = SPAWN_POLICY_PRESETS[id];
    if (preset === undefined) {
      throw new EdaoError('EDAO_NOT_FOUND', `unknown spawn policy preset '${id}'`, { presetId: id });
    }
    policies.push(preset);
  }
  let effective = policies[0] ?? SOLO_LEAF_PRESET;
  for (let index = 1; index < policies.length; index += 1) {
    effective = mergeSpawnPolicy(effective, policies[index] ?? SOLO_LEAF_PRESET);
  }
  return effective;
}
