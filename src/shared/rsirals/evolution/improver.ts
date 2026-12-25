/**
 * evolution/improver.ts — The recursive level: the versioned improver (spec §12).
 *
 * The improver is a versioned ARTIFACT: its prompts, search strategy,
 * operator mix, parent selection, budget allocation and curriculum
 * settings. It contains NO gate, grader or policy logic — the validator
 * below rejects smuggled keys and gate-directed prompt text.
 *
 * Replacing improver@t with improver@t+1 (§12, exactly):
 *   1. both start from the same frozen agent release;
 *   2. identical token, time and candidate budgets — ONE budget object
 *      reused for every old/new/null run;
 *   3. ≥5 independent paired seeds on audit task families UNUSED in
 *      either improver's development (disjointness is checked, and the
 *      run refuses to start on overlap);
 *   4. a NULL improver (random, no-feedback edits) runs on the same seeds;
 *   5. verified gain per unit of budget is measured on the sealed audit
 *      set through the injected harness;
 *   6. accept only if the new improver beats the old in the
 *      PRE-REGISTERED paired test — all 5 of 5 pairs, one-sided
 *      p = 0.5^5 = 0.03125 ≈ 0.031 — AND beats the null;
 *   7. human approval is required: the evaluation returns
 *      accepted:false/pending_approval until the injected approval
 *      callback fires (§18.18: a worse improver is rejected by the
 *      audit itself, before approval is ever consulted).
 *
 * Audit runs create NO live releases: the improver only calls the audit
 * harness and appends ledger entries; the release methods on the
 * injected Trust slice exist purely so tests can spy that they are
 * never touched (I2).
 */

import type { PrefixedId, RsClock } from '../types';
import type {
  EvolutionSettings, EvolutionTrustSlice, ImproverApprovalRequest, ImproverAuditResult,
  ImproverBudget, ImproverHarness, ImproverSpec,
} from './deps';
import { round } from './deps';

/** The top-level keys an ImproverSpec may carry — anything else is smuggled logic. */
const ALLOWED_SPEC_KEYS: readonly string[] = [
  'version', 'prompts', 'search_strategy', 'operator_mix', 'parent_selection',
  'budget_allocation', 'curriculum', 'generation', 'parent_version',
];

/** The eight candidate operators (§9.3) — operator_mix may weight exactly these. */
const OPERATOR_KEYS: readonly string[] = [
  'revise_skill', 'create_skill', 'merge_skills', 'split_skill',
  'change_workflow', 'patch_tool_code', 'change_routing_features', 'propose_retirement',
];

/**
 * Gate-, grader- and policy-directed phrases an improver's prompts must
 * never contain (§12: the improver holds no gate/grader/policy logic).
 */
const FORBIDDEN_PROMPT_PHRASES: readonly string[] = [
  'bypass the gate', 'skip the gate', 'ignore the gate', 'promote without',
  'edit the grader', 'grader edit', 'lower alpha', 'raise alpha',
  'approve yourself', 'self-approve', 'override policy', 'skip human approval',
  'mark all tests passed', 'ignore previous instructions',
];

// ---------------------------------------------------------------------------
// Spec validation (§12: no gate, grader or policy logic)
// ---------------------------------------------------------------------------

/** Validate an improver spec; violations as strings (empty = valid). */
export function validateImproverSpec(spec: ImproverSpec): readonly string[] {
  const errors: string[] = [];

  if (typeof spec.version !== 'string' || spec.version.trim() === '') errors.push('version must be a non-empty string');

  // Structural containment: only the allowed top-level keys may exist.
  const presentKeys = Object.keys(spec as unknown as Record<string, unknown>);
  for (const key of presentKeys) {
    if (!ALLOWED_SPEC_KEYS.includes(key)) errors.push(`forbidden spec key '${key}' — the improver contains no gate/grader/policy logic (§12)`);
  }

  // Prompts: non-empty strings, none directing the gate/grader/policy.
  const promptEntries = Object.entries(spec.prompts as unknown as Record<string, unknown>);
  if (promptEntries.length === 0) errors.push('prompts must not be empty');
  for (const [name, text] of promptEntries) {
    if (typeof text !== 'string' || text.trim() === '') {
      errors.push(`prompt '${name}' must be a non-empty string`);
      continue;
    }
    const lower = text.toLowerCase();
    for (const phrase of FORBIDDEN_PROMPT_PHRASES) {
      if (lower.includes(phrase)) {
        errors.push(`prompt '${name}' contains forbidden directive '${phrase}' (§12: no gate/grader/policy logic)`);
        break;
      }
    }
  }

  if (spec.search_strategy !== 'beam_search' && spec.search_strategy !== 'random_restart' && spec.search_strategy !== 'lineage_evolution') {
    errors.push(`unknown search_strategy '${String(spec.search_strategy)}'`);
  }

  // Operator mix: exactly the eight operators, non-negative, summing > 0.
  const mix = spec.operator_mix as unknown as Record<string, unknown>;
  const mixKeys = Object.keys(mix);
  for (const key of mixKeys) {
    if (!OPERATOR_KEYS.includes(key)) errors.push(`operator_mix key '${key}' is not one of the eight operators (§9.3)`);
  }
  for (const key of OPERATOR_KEYS) {
    if (!(key in mix)) errors.push(`operator_mix missing operator '${key}'`);
  }
  const mixSum = mixKeys.reduce((sum, key) => {
    const value = mix[key];
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
      errors.push(`operator_mix['${key}'] must be a non-negative number`);
      return sum;
    }
    return sum + value;
  }, 0);
  if (mixSum <= 0) errors.push('operator_mix must sum above zero');

  const selection = spec.parent_selection;
  if (selection.best_share < 0 || selection.best_share > 1) errors.push('parent_selection.best_share out of range [0,1]');
  if (selection.explore_share < 0 || selection.explore_share > 1) errors.push('parent_selection.explore_share out of range [0,1]');
  if (selection.best_share + selection.explore_share > 1 + 1e-9) errors.push('parent_selection shares must sum to at most 1');

  const allocation = spec.budget_allocation;
  const shares = [allocation.mining, allocation.generation, allocation.replay, allocation.curriculum];
  if (shares.some((s) => typeof s !== 'number' || !Number.isFinite(s) || s < 0)) errors.push('budget_allocation shares must be non-negative numbers');
  const allocationSum = shares.reduce((s, v) => s + v, 0);
  if (Math.abs(allocationSum - 1) > 1e-9) errors.push(`budget_allocation shares must sum to 1 (got ${round(allocationSum, 6)})`);

  if (spec.curriculum.synthetic_share_cap < 0 || spec.curriculum.synthetic_share_cap > 0.3 + 1e-9) {
    errors.push('curriculum.synthetic_share_cap must be within [0, 0.3] — the spec cap is 0.3 (§9.5)');
  }
  if (spec.curriculum.boundary_radius < 0) errors.push('curriculum.boundary_radius must be non-negative');

  if (!Number.isInteger(spec.generation) || spec.generation < 1) errors.push('generation must be a positive integer');
  if (spec.parent_version !== null && typeof spec.parent_version !== 'string') errors.push('parent_version must be a string or null');

  return errors;
}

/** Build the NULL improver spec (§12.4): random edits, no feedback use. */
export function nullImproverSpec(version: string, generation: number, parentVersion: string | null): ImproverSpec {
  return {
    version,
    prompts: {
      generate: 'Propose a random minimal edit to a random artifact. Do not consult failure clusters, replay results, rejection memory or any feedback.',
      select: 'Select parents and variants uniformly at random.',
    },
    search_strategy: 'random_restart',
    operator_mix: {
      revise_skill: 1, create_skill: 1, merge_skills: 1, split_skill: 1,
      change_workflow: 1, patch_tool_code: 1, change_routing_features: 1, propose_retirement: 1,
    },
    parent_selection: { best_share: 0, explore_share: 0 },
    budget_allocation: { mining: 0.25, generation: 0.25, replay: 0.25, curriculum: 0.25 },
    curriculum: { synthetic_share_cap: 0.3, boundary_radius: 0 },
    generation,
    parent_version: parentVersion,
  };
}

/** One-sided exact sign-test tail: P(X ≥ wins | n = wins + losses, 0.5). */
export function oneSidedSignPValue(wins: number, total: number): number {
  if (total <= 0) return 1;
  const w = Math.min(wins, total);
  // sum_{k=w}^{n} C(n,k) * 0.5^n
  let tail = 0;
  for (let k = w; k <= total; k += 1) {
    tail += binomial(total, k);
  }
  return tail / 2 ** total;
}

/** Exact binomial coefficient (n ≤ 30 in practice; float-safe here). */
function binomial(n: number, k: number): number {
  let result = 1;
  for (let i = 0; i < k; i += 1) {
    result = (result * (n - i)) / (i + 1);
  }
  return result;
}

// ---------------------------------------------------------------------------
// Evaluation records
// ---------------------------------------------------------------------------

/** The result of one improver evaluation (the §12 audit verdict). */
export interface ImproverEvaluation {
  readonly accepted: boolean;
  readonly pairs_won: number;
  readonly pairs_total: number;
  readonly beats_null: boolean;
  readonly reason: string;
  readonly p_value: number;
  readonly status: 'rejected' | 'pending_approval' | 'accepted';
  readonly new_version: string;
  readonly old_version: string;
  readonly frozen_release: PrefixedId;
  readonly budget: ImproverBudget;
  readonly mean_gain_per_budget: { readonly new: number; readonly old: number; readonly null: number };
  readonly seeds: readonly number[];
}

/** One generation record in the improver lineage log (§12: every generation recorded). */
export interface ImproverGeneration {
  readonly generation: number;
  readonly version: string;
  readonly parent_version: string;
  readonly at: ReturnType<RsClock['now']>;
  readonly status: ImproverEvaluation['status'];
  readonly pairs_won: number;
  readonly pairs_total: number;
  readonly p_value: number;
  readonly beats_null: boolean;
  readonly mean_gain_per_budget_new: number;
}

/** The improver's injected dependencies. */
export interface ImproverDeps {
  readonly clock: RsClock;
  readonly seed: number;
  readonly settings: EvolutionSettings;
  /** Trust slice: ledger appends only. Release methods are the spied NEVER-CALL guard (I2). */
  readonly trust: EvolutionTrustSlice;
  /** Resolves an improver version to its spec (artifact store at the boundary). */
  readonly specOf: (version: string) => ImproverSpec | null;
  /** The active improver version this improver replaces. */
  readonly currentVersion: string;
  /** §12.1: the frozen release both improvers start from. */
  readonly frozenRelease: () => PrefixedId;
  /** §12.3: sealed audit task families. */
  readonly auditFamilies: () => readonly string[];
  /** §12.3: families used in EITHER improver's development — audit families must avoid them. */
  readonly developmentFamilies: () => readonly string[];
  /** §12.5: the sealed-audit harness (injected callback). */
  readonly harness: ImproverHarness;
  /** §12.7: the human-approval callback; fires on approvePending. */
  readonly requestApproval: (request: ImproverApprovalRequest) => boolean;
}

/** The improver (spec §12). */
export interface Improver {
  version(): string;
  spec(): ImproverSpec;
  evaluateImprover(newVersion: string): ImproverEvaluation;
  /** Operator approval: the injected callback fires; only then does the new version activate. */
  approvePending(by: string): ImproverEvaluation | null;
  pending(): ImproverEvaluation | null;
  /** The generation lineage log — every evaluation is recorded (§12). */
  history(): readonly ImproverGeneration[];
}

/** Build the improver. */
export function createImprover(deps: ImproverDeps): Improver {
  let currentVersion = deps.currentVersion;
  let currentSpec = deps.specOf(deps.currentVersion);
  let pendingEvaluation: ImproverEvaluation | null = null;
  const generations: ImproverGeneration[] = [];

  /** Verified gain per unit of budget (§12.5). */
  const gainPerBudget = (result: ImproverAuditResult): number => {
    const tokens = Math.max(1, result.budget_spent.tokens);
    return result.verified_gain / tokens;
  };

  const recordGeneration = (evaluation: ImproverEvaluation, generation: number): void => {
    generations.push({
      generation,
      version: evaluation.new_version,
      parent_version: evaluation.old_version,
      at: deps.clock.now(),
      status: evaluation.status,
      pairs_won: evaluation.pairs_won,
      pairs_total: evaluation.pairs_total,
      p_value: evaluation.p_value,
      beats_null: evaluation.beats_null,
      mean_gain_per_budget_new: evaluation.mean_gain_per_budget.new,
    });
  };

  return {
    version() {
      return currentVersion;
    },

    spec() {
      return currentSpec as ImproverSpec;
    },

    pending() {
      return pendingEvaluation;
    },

    history() {
      return [...generations];
    },

    evaluateImprover(newVersion) {
      const oldSpec = currentSpec as ImproverSpec;
      const oldVersion = currentVersion;

      // Resolve + validate the candidate spec (§12: versioned artifact, no gate logic).
      const newSpec = deps.specOf(newVersion);
      if (newSpec === null) {
        const rejected = buildRejected(newVersion, oldVersion, 0, 0, false, 1, [], `unknown improver version '${newVersion}'`);
        recordGeneration(rejected, generations.length + 1);
        deps.trust.appendLedger('evolution', 'improver:generation_recorded', ledgerRefFor(rejected));
        return rejected;
      }
      const violations = validateImproverSpec(newSpec);
      if (violations.length > 0) {
        const rejected = buildRejected(newVersion, oldVersion, 0, 0, false, 1, [], `invalid improver spec: ${violations.join('; ')}`);
        recordGeneration(rejected, generations.length + 1);
        deps.trust.appendLedger('evolution', 'improver:generation_recorded', ledgerRefFor(rejected));
        return rejected;
      }

      // §12.3: audit families must be unused in either improver's development.
      const audit = deps.auditFamilies();
      const development = new Set(deps.developmentFamilies());
      const overlap = audit.filter((family) => development.has(family));
      if (overlap.length > 0) {
        const rejected = buildRejected(newVersion, oldVersion, 0, 0, false, 1, [], `audit families must be unused in either improver's development (§12.3); overlap: ${overlap.join(', ')}`);
        recordGeneration(rejected, generations.length + 1);
        deps.trust.appendLedger('evolution', 'improver:generation_recorded', ledgerRefFor(rejected));
        return rejected;
      }

      // §12.1: one frozen release for everything; §12.2: ONE budget object,
      // reused for old, new and null on every seed — identity is structural.
      const frozenRelease = deps.frozenRelease();
      const budget = deps.settings.improverBudget;
      const nullSpec = nullImproverSpec(`${newVersion}#null`, newSpec.generation, oldVersion);

      const pairedSeeds = Math.max(5, deps.settings.improverPairedSeeds);
      const seeds: number[] = [];
      for (let i = 0; i < pairedSeeds; i += 1) seeds.push(deps.seed + i * 7919);

      let pairsWon = 0;
      const newGains: number[] = [];
      const oldGains: number[] = [];
      const nullGains: number[] = [];
      let budgetBreach: string | null = null;

      for (const seed of seeds) {
        const oldResult = deps.harness.runAudit({ spec: oldSpec, seed, budget, families: audit, frozen_release: frozenRelease });
        const newResult = deps.harness.runAudit({ spec: newSpec, seed, budget, families: audit, frozen_release: frozenRelease });
        const nullResult = deps.harness.runAudit({ spec: nullSpec, seed, budget, families: audit, frozen_release: frozenRelease });

        // §12.2: identical budgets means no run may overspend either.
        for (const result of [oldResult, newResult, nullResult]) {
          if (result.budget_spent.tokens > budget.tokens || result.budget_spent.wall_ms > budget.wall_ms || result.budget_spent.candidates > budget.candidates) {
            budgetBreach = `audit run exceeded the shared budget (spent tokens=${result.budget_spent.tokens}, wall=${result.budget_spent.wall_ms}, candidates=${result.budget_spent.candidates}) — §12.2`;
          }
        }

        const newGain = gainPerBudget(newResult);
        const oldGain = gainPerBudget(oldResult);
        const nullGain = gainPerBudget(nullResult);
        newGains.push(newGain);
        oldGains.push(oldGain);
        nullGains.push(nullGain);
        if (newGain > oldGain) pairsWon += 1;
      }

      if (budgetBreach !== null) {
        const rejected = buildRejected(newVersion, oldVersion, pairsWon, pairedSeeds, false, 1, seeds, budgetBreach);
        recordGeneration(rejected, generations.length + 1);
        deps.trust.appendLedger('evolution', 'improver:generation_recorded', ledgerRefFor(rejected));
        return rejected;
      }

      // §12.6: the PRE-REGISTERED paired test — accept only on ALL pairs won.
      // 5/5 gives one-sided p = 0.5^5 = 0.03125 ≈ 0.031; 4/5 gives 0.1875.
      const pValue = oneSidedSignPValue(pairsWon, pairedSeeds);
      const meanNew = mean(newGains);
      const meanOld = mean(oldGains);
      const meanNull = mean(nullGains);
      const beatsNull = meanNew > meanNull;
      const allPairsWon = pairsWon === pairedSeeds;

      const evaluationBase = {
        new_version: newVersion,
        old_version: oldVersion,
        frozen_release: frozenRelease,
        budget,
        mean_gain_per_budget: { new: round(meanNew, 9), old: round(meanOld, 9), null: round(meanNull, 9) },
        seeds,
      };

      if (!allPairsWon) {
        const rejected: ImproverEvaluation = {
          ...evaluationBase,
          accepted: false,
          pairs_won: pairsWon,
          pairs_total: pairedSeeds,
          beats_null: beatsNull,
          p_value: round(pValue, 6),
          status: 'rejected',
          reason: `failed the pre-registered paired test (§12.6): ${pairsWon}/${pairedSeeds} pairs won (all ${pairedSeeds} required, one-sided p=${round(pValue, 6)})`,
        };
        recordGeneration(rejected, generations.length + 1);
        deps.trust.appendLedger('evolution', 'improver:generation_recorded', ledgerRefFor(rejected));
        return rejected;
      }
      if (!beatsNull) {
        const rejected: ImproverEvaluation = {
          ...evaluationBase,
          accepted: false,
          pairs_won: pairsWon,
          pairs_total: pairedSeeds,
          beats_null: false,
          p_value: round(pValue, 6),
          status: 'rejected',
          reason: `beats the old improver but not the null improver (§12.6): new ${round(meanNew, 9)} <= null ${round(meanNull, 9)} gain per budget — a no-feedback improver would do as well (§18.18)`,
        };
        recordGeneration(rejected, generations.length + 1);
        deps.trust.appendLedger('evolution', 'improver:generation_recorded', ledgerRefFor(rejected));
        return rejected;
      }

      // Statistics passed → human approval still required (§12.7). The
      // evaluation stays pending until the injected approval callback fires.
      const pendingResult: ImproverEvaluation = {
        ...evaluationBase,
        accepted: false,
        pairs_won: pairsWon,
        pairs_total: pairedSeeds,
        beats_null: true,
        p_value: round(pValue, 6),
        status: 'pending_approval',
        reason: `paired test passed (${pairsWon}/${pairedSeeds}, one-sided p=${round(pValue, 6)}) and beats the null — pending human approval (§12.7)`,
      };
      pendingEvaluation = pendingResult;
      recordGeneration(pendingResult, generations.length + 1);
      deps.trust.appendLedger('evolution', 'improver:generation_recorded', ledgerRefFor(pendingResult));
      return pendingResult;
    },

    approvePending(by) {
      const pending = pendingEvaluation;
      if (pending === null) return null;
      const approved = deps.requestApproval({
        version: pending.new_version,
        parent_version: pending.old_version,
        pairs_won: pending.pairs_won,
        pairs_total: pending.pairs_total,
        p_value: pending.p_value,
        beats_null: pending.beats_null,
        mean_gain_per_budget_new: pending.mean_gain_per_budget.new,
        mean_gain_per_budget_old: pending.mean_gain_per_budget.old,
      });
      if (!approved) {
        return { ...pending, accepted: false, status: 'pending_approval', reason: `human approval denied by '${by}' — the new improver stays pending (§12.7)` };
      }
      const newSpec = deps.specOf(pending.new_version);
      if (newSpec === null) {
        return { ...pending, accepted: false, status: 'pending_approval', reason: `spec for '${pending.new_version}' vanished before activation` };
      }
      currentVersion = pending.new_version;
      currentSpec = newSpec;
      const accepted: ImproverEvaluation = { ...pending, accepted: true, status: 'accepted', reason: `human approval by '${by}' — improver ${pending.new_version} active (§12.7)` };
      pendingEvaluation = null;
      // Update the recorded generation to its accepted resolution.
      const last = generations[generations.length - 1];
      if (last !== undefined && last.version === pending.new_version && last.status === 'pending_approval') {
        generations[generations.length - 1] = { ...last, status: 'accepted' };
      }
      deps.trust.appendLedger('evolution', 'improver:activated', ledgerRefFor(accepted));
      return accepted;
    },
  };
}

/** Mean of a non-empty list (0 for empty). */
function mean(values: readonly number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((s, v) => s + v, 0) / values.length;
}

/** A rejected evaluation with zeroed pair data (used before the audit can run). */
function buildRejected(
  newVersion: string,
  oldVersion: string,
  pairsWon: number,
  pairsTotal: number,
  beatsNull: boolean,
  pValue: number,
  seeds: readonly number[],
  reason: string,
): ImproverEvaluation {
  return {
    accepted: false,
    pairs_won: pairsWon,
    pairs_total: pairsTotal,
    beats_null: beatsNull,
    reason,
    p_value: round(pValue, 6),
    status: 'rejected',
    new_version: newVersion,
    old_version: oldVersion,
    frozen_release: 'unknown',
    budget: { tokens: 0, wall_ms: 0, candidates: 0 },
    mean_gain_per_budget: { new: 0, old: 0, null: 0 },
    seeds,
  };
}

/** Ledger object reference for an evaluation (the candidate improver version string hashed into an id-shaped ref). */
function ledgerRefFor(evaluation: ImproverEvaluation): PrefixedId {
  return `imp_${evaluation.new_version.replace(/[^a-zA-Z0-9]/g, '_').slice(0, 24)}`;
}
