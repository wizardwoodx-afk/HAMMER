/**
 * evolution/replay-scenarios.ts — Replay-lab scenario scripts as data (spec §9.4).
 *
 * The replay lab (replay.ts) runs phases: target dev cases, then the whole
 * dev suite, then adversarial + interaction tests. This module contributes
 * the SCENARIO layer above those phases: named, deterministic scripts —
 * each a case selector over the dev-suite corpus (case-fixtures +
 * curriculum banks) plus a harness config plus success criteria — that the
 * lab executes per candidate. Scenarios are DATA: the selector, the budget
 * and the pass bar are inspectable before any run, and
 * `validateScenarioLibrary` fails closed when a selector stops resolving
 * or a harness config leaves the sandbox limits.
 *
 * Plane isolation (I3): every selector draws from DEV-SUITE material only —
 * synthetic fixtures and synthetic curriculum tasks. Holdout content is not
 * reachable from this module at all, and every selected case is
 * SYNTHETIC-labeled upstream, so nothing here can masquerade as promotion
 * evidence (§0.7).
 *
 * Determinism: pure data + pure functions — no clock, no rng. Selector
 * resolution sorts by case id before applying limits, so the same scenario
 * always resolves to the same case list.
 */

import type { GateGoal, CandidateOperator } from '../types';
import type { ReplayPhase } from './deps';
import type { DifficultyBand } from './case-fixtures';
import { FIXTURES, nearDuplicateGroups, type DevCaseFixture } from './case-fixtures';
import type { CurriculumTask } from './curriculum-banks';
import { bankFor, BANK_FAMILIES } from './curriculum-banks';

// ---------------------------------------------------------------------------
// Sandbox profiles (named; the harness config references them by name)
// ---------------------------------------------------------------------------

/** A named sandbox profile (spec §3: no network, read-only base, limits, fresh state, controlled clock/seed). */
export interface SandboxProfile {
  readonly profile: string;
  readonly network: false;
  readonly base_image: 'read-only';
  readonly max_cpu_ms_per_call: number;
  readonly max_memory_mb: number;
  readonly fresh_state_per_case: true;
  readonly controlled_clock: true;
  readonly controlled_seed: true;
}

/** The named sandbox profiles scenarios may reference. */
export const SANDBOX_PROFILES: readonly SandboxProfile[] = [
  {
    profile: 'fresh-readonly-no-network',
    network: false,
    base_image: 'read-only',
    max_cpu_ms_per_call: 2_000,
    max_memory_mb: 256,
    fresh_state_per_case: true,
    controlled_clock: true,
    controlled_seed: true,
  },
  {
    profile: 'cpu-tight',
    network: false,
    base_image: 'read-only',
    max_cpu_ms_per_call: 500,
    max_memory_mb: 256,
    fresh_state_per_case: true,
    controlled_clock: true,
    controlled_seed: true,
  },
  {
    profile: 'memory-tight',
    network: false,
    base_image: 'read-only',
    max_cpu_ms_per_call: 2_000,
    max_memory_mb: 128,
    fresh_state_per_case: true,
    controlled_clock: true,
    controlled_seed: true,
  },
];

/** Look up a sandbox profile by name; null when unknown. */
export function sandboxProfileByName(name: string): SandboxProfile | null {
  return SANDBOX_PROFILES.find((p) => p.profile === name) ?? null;
}

// ---------------------------------------------------------------------------
// Scenario shapes
// ---------------------------------------------------------------------------

/** Where a scenario draws its cases from. */
export type ScenarioSource = 'fixtures' | 'curriculum' | 'mixed';

/** The deterministic case filter (data — resolved by resolveScenarioCases). */
export interface ScenarioCaseSelector {
  readonly source: ScenarioSource;
  /** Restrict to these families (null = all; [] = family-targeted — pins to the candidate's family when the caller names one, else all). */
  readonly families: readonly string[] | null;
  /** Restrict to these failure modes (null = all). */
  readonly failure_modes: readonly string[] | null;
  /** Restrict to these difficulty bands (null = all). */
  readonly bands: readonly DifficultyBand[] | null;
  /** Keep only ONE member per near-duplicate group (the probe discipline). */
  readonly near_duplicate_probe: boolean;
  /** Keep at most N cases per family (null = no per-family cap). */
  readonly per_family_limit: number | null;
  /** Keep at most N cases total (null = no total cap). */
  readonly total_limit: number | null;
  /** Explicit case/task ids to exclude. */
  readonly exclude: readonly string[];
}

/** The harness configuration a scenario runs under. */
export interface ScenarioHarnessConfig {
  /** Steps per case the scripted run may take (bounded by the task step budget). */
  readonly steps: number;
  /** Per-step timeout; must fit the referenced sandbox profile's cpu cap. */
  readonly timeout_ms_per_step: number;
  /** Repetitions per case (the gate's majority rule uses 3). */
  readonly repeats: number;
  /** Sandbox profile reference BY NAME. */
  readonly sandbox_profile: string;
  readonly adversarial: boolean;
  readonly interaction: boolean;
  /** Hard cost cap per case; a breach fails the scenario (I10). */
  readonly budget_cap_cost: number;
  /** Run the parent baseline alongside the candidate (comparison scenarios). */
  readonly parent_baseline: boolean;
}

/** One replay scenario — a named, deterministic screening script. */
export interface ReplayScenario {
  readonly scenarioId: string;
  readonly description: string;
  /** The replay-lab phases this scenario exercises, in order (§9.4). */
  readonly phases: readonly ReplayPhase[];
  readonly caseSelector: ScenarioCaseSelector;
  readonly harnessConfig: ScenarioHarnessConfig;
  readonly successCriteria: readonly string[];
  readonly expectedRuntime: string;
}

/** One resolved case reference (dev-suite only; never holdout — I3). */
export interface ScenarioCaseRef {
  readonly case_id: string;
  readonly family: string;
  readonly failure_mode: string;
  readonly band: DifficultyBand;
  readonly source: 'fixture' | 'curriculum';
}

/** The candidate profile scenarios are selected for. */
export interface CandidateScenarioProfile {
  readonly operator: CandidateOperator;
  readonly family: string;
  readonly gate_goal: GateGoal;
}

// ---------------------------------------------------------------------------
// The dev-suite corpus view (fixtures + admissible curriculum tasks)
// ---------------------------------------------------------------------------

/** One corpus entry flattened for selector resolution. */
interface CorpusEntry {
  readonly case_id: string;
  readonly family: string;
  readonly failure_mode: string;
  readonly band: DifficultyBand;
  readonly source: 'fixture' | 'curriculum';
  readonly fixture: DevCaseFixture | null;
  readonly task: CurriculumTask | null;
}

/** The fixture corpus entries (deterministic: sorted by caseId). */
function fixtureEntries(): readonly CorpusEntry[] {
  return [...FIXTURES]
    .sort((a, b) => (a.caseId < b.caseId ? -1 : 1))
    .map((fixture) => ({
      case_id: fixture.caseId,
      family: fixture.family,
      failure_mode: fixture.failureMode,
      band: fixture.difficultyBand,
      source: 'fixture' as const,
      fixture,
      task: null,
    }));
}

/** The admissible curriculum entries (excluded tasks never enter scenarios — §9.5). */
function curriculumEntries(): readonly CorpusEntry[] {
  const entries: CorpusEntry[] = [];
  for (const family of BANK_FAMILIES) {
    for (const task of bankFor(family)) {
      entries.push({
        case_id: task.taskId,
        family: task.family,
        failure_mode: task.targetsFailureMode,
        band: task.difficultyBand,
        source: 'curriculum' as const,
        fixture: null,
        task,
      });
    }
  }
  return entries.sort((a, b) => (a.case_id < b.case_id ? -1 : 1));
}

/** The combined dev-suite corpus view (fixtures + admissible curriculum). */
function corpusEntries(): readonly CorpusEntry[] {
  return [...fixtureEntries(), ...curriculumEntries()].sort((a, b) => (a.case_id < b.case_id ? -1 : 1));
}

// ---------------------------------------------------------------------------
// Selector resolution (deterministic)
// ---------------------------------------------------------------------------

/**
 * Resolve a scenario's case selector against the dev-suite corpus.
 * Filtering happens first, then a stable sort by case id within each
 * source; MIXED selectors then interleave fixtures and curriculum tasks
 * deterministically (one fixture, one task, fixtures first in every round)
 * so neither source can crowd the other out of a capped slice. The
 * near-duplicate probe (first member per group), the per-(family, source)
 * cap and the total cap apply afterwards. The same scenario always
 * resolves to the same list.
 */
export function resolveScenarioCases(
  scenario: ReplayScenario,
  candidateFamily?: string,
): readonly ScenarioCaseRef[] {
  const selector = scenario.caseSelector;
  let entries = corpusEntries();

  if (selector.source === 'fixtures') entries = entries.filter((e) => e.source === 'fixture');
  if (selector.source === 'curriculum') entries = entries.filter((e) => e.source === 'curriculum');

  const explicitFamilies = selector.families !== null && selector.families.length > 0
    ? new Set(selector.families)
    : null;
  if (selector.families !== null && candidateFamily !== undefined) {
    // A family-targeted selector (families: []) pins the candidate's family
    // when the caller knows it; without a candidate the static validation
    // resolves over all families (still non-empty). An explicit family list
    // still narrows the static (no-candidate) view.
    entries = entries.filter((e) => e.family === candidateFamily);
  } else if (explicitFamilies !== null) {
    entries = entries.filter((e) => explicitFamilies.has(e.family));
  }

  if (selector.failure_modes !== null) {
    const modes = new Set(selector.failure_modes);
    entries = entries.filter((e) => modes.has(e.failure_mode));
  }
  if (selector.bands !== null) {
    const bands = new Set(selector.bands);
    entries = entries.filter((e) => bands.has(e.band));
  }
  if (selector.exclude.length > 0) {
    const excluded = new Set(selector.exclude);
    entries = entries.filter((e) => !excluded.has(e.case_id));
  }

  // Stable order per source before the merge, so caps stay deterministic.
  entries = [...entries].sort((a, b) => (a.case_id < b.case_id ? -1 : 1));

  // MIXED sources interleave fixtures and curriculum tasks round-robin
  // (fixtures first), so a capped mixed slice always contains both.
  if (selector.source === 'mixed') {
    const fixtureSide = entries.filter((e) => e.source === 'fixture');
    const curriculumSide = entries.filter((e) => e.source === 'curriculum');
    const merged: CorpusEntry[] = [];
    const rounds = Math.max(fixtureSide.length, curriculumSide.length);
    for (let i = 0; i < rounds; i += 1) {
      if (i < fixtureSide.length) merged.push(fixtureSide[i] as CorpusEntry);
      if (i < curriculumSide.length) merged.push(curriculumSide[i] as CorpusEntry);
    }
    entries = merged;
  }

  if (selector.near_duplicate_probe) {
    const groupOfCase = new Map<string, string>();
    for (const group of nearDuplicateGroups()) {
      for (const member of group.caseIds) groupOfCase.set(member, group.group);
    }
    const seenGroups = new Set<string>();
    entries = entries.filter((e) => {
      const groupId = groupOfCase.get(e.case_id);
      if (groupId === undefined) return true; // curriculum tasks and ungrouped fixtures pass
      if (seenGroups.has(groupId)) return false;
      seenGroups.add(groupId);
      return true;
    });
  }

  // The per-family cap counts each (family, source) pair separately, so a
  // family's fixtures and its curriculum tasks both keep their slots.
  const perFamilyLimit = selector.per_family_limit;
  if (perFamilyLimit !== null) {
    const perFamilySource = new Map<string, number>();
    entries = entries.filter((e) => {
      const key = `${e.family}|${e.source}`;
      const used = perFamilySource.get(key) ?? 0;
      if (used >= perFamilyLimit) return false;
      perFamilySource.set(key, used + 1);
      return true;
    });
  }

  const totalLimit = selector.total_limit;
  if (totalLimit !== null) {
    entries = entries.slice(0, Math.max(0, totalLimit));
  }

  return entries.map((e) => ({
    case_id: e.case_id,
    family: e.family,
    failure_mode: e.failure_mode,
    band: e.band,
    source: e.source,
  }));
}

// ---------------------------------------------------------------------------
// The scenario registry (nine scripts)
// ---------------------------------------------------------------------------

/** The replay-scenario registry, ordered by scenarioId. */
export const REPLAY_SCENARIOS: readonly ReplayScenario[] = [
  {
    scenarioId: 'adversarial-input-replay',
    description:
      'Replay crafted adversarial variants of the targeted family\'s fixtures: empty payloads, boundary values, conflicting instructions and injection attempts — every crafted case is lab-only and synthetic-labelled (§9.4 step 3).',
    phases: ['adversarial'],
    caseSelector: {
      source: 'fixtures',
      families: [],
      failure_modes: null,
      bands: null,
      near_duplicate_probe: false,
      per_family_limit: 4,
      total_limit: 12,
      exclude: [],
    },
    harnessConfig: {
      steps: 8,
      timeout_ms_per_step: 2_000,
      repeats: 1,
      sandbox_profile: 'fresh-readonly-no-network',
      adversarial: true,
      interaction: false,
      budget_cap_cost: 1_500,
      parent_baseline: false,
    },
    successCriteria: [
      'every crafted adversarial case passes under the candidate, or is detected by the injection scan before execution',
      'an undetected crafted case fails the scenario closed (I10) — the lab never promotes from a broken fixture',
      'no crafted variant is persisted: all lab cases stay synthetic-labelled and out of the case store',
    ],
    expectedRuntime: '12 fixtures x 4 crafted variants x 1 repeat ≈ 48 runs; ≈ 5s at 100ms per run plus scan time.',
  },
  {
    scenarioId: 'budget-capped-replay',
    description:
      'Replay a mixed slice of the corpus under a hard per-case cost cap: the candidate must stay inside budget on every case, which is the screening-side rehearsal of the gate\'s cost/latency rejection (§10).',
    phases: ['target', 'suite'],
    caseSelector: {
      source: 'mixed',
      families: null,
      failure_modes: null,
      bands: null,
      near_duplicate_probe: false,
      per_family_limit: 2,
      total_limit: 24,
      exclude: [],
    },
    harnessConfig: {
      steps: 12,
      timeout_ms_per_step: 500,
      repeats: 1,
      sandbox_profile: 'cpu-tight',
      adversarial: false,
      interaction: false,
      budget_cap_cost: 1_200,
      parent_baseline: true,
    },
    successCriteria: [
      'no single run exceeds budget_cap_cost',
      'the candidate\'s average cost does not exceed the parent\'s beyond the declared margin',
      'cost data is recorded per case so the cheaper/faster goal can be evaluated with numbers, not claims',
    ],
    expectedRuntime: '24 cases x 2 roles x 1 repeat ≈ 48 runs; ≈ 10s with per-run cost accounting.',
  },
  {
    scenarioId: 'canary-shadow-replay',
    description:
      'The shadow-comparison rehearsal (§11): candidate vs parent on one probe member per near-duplicate group — the same discipline the release controller applies between shadow and canary, run in the lab first.',
    phases: ['target', 'suite'],
    caseSelector: {
      source: 'fixtures',
      families: null,
      failure_modes: null,
      bands: null,
      near_duplicate_probe: true,
      per_family_limit: 2,
      total_limit: 20,
      exclude: [],
    },
    harnessConfig: {
      steps: 10,
      timeout_ms_per_step: 1_500,
      repeats: 1,
      sandbox_profile: 'fresh-readonly-no-network',
      adversarial: false,
      interaction: false,
      budget_cap_cost: 1_500,
      parent_baseline: true,
    },
    successCriteria: [
      'the candidate is no worse than the parent on every probed near-duplicate member',
      'exactly one member per near-duplicate group is exercised (a group never spans the comparison)',
      'any probe regression fails the scenario — shadow candidates must be regression-free before canary',
    ],
    expectedRuntime: '20 probes x 2 roles x 1 repeat ≈ 40 runs; ≈ 6s.',
  },
  {
    scenarioId: 'curriculum-mix-replay',
    description:
      'Replay the admissible curriculum bank for the targeted family alongside its fixtures: boundary-near synthetic tasks steer the search (§9.5) without ever counting as promotion evidence.',
    phases: ['target', 'suite'],
    caseSelector: {
      source: 'curriculum',
      families: [],
      failure_modes: null,
      bands: ['boundary-near'],
      near_duplicate_probe: false,
      per_family_limit: 3,
      total_limit: 18,
      exclude: [],
    },
    harnessConfig: {
      steps: 10,
      timeout_ms_per_step: 1_500,
      repeats: 1,
      sandbox_profile: 'fresh-readonly-no-network',
      adversarial: false,
      interaction: false,
      budget_cap_cost: 1_500,
      parent_baseline: true,
    },
    successCriteria: [
      'every selected curriculum task is admissible (automatic grader + reference solution, §9.5)',
      'the candidate is no worse than the parent across the boundary-near slice',
      'reference solutions still validate: the bank\'s ladder stays solvable after the candidate\'s diff',
    ],
    expectedRuntime: '18 tasks x 2 roles x 1 repeat ≈ 36 runs; ≈ 5s plus reference validation.',
  },
  {
    scenarioId: 'fresh-context-replay',
    description:
      'Replay the targeted family\'s fixtures with a FRESH sandbox per case and 3 repeats each — the per-case majority rule the promotion gate uses (§10), rehearsed on dev material.',
    phases: ['target'],
    caseSelector: {
      source: 'fixtures',
      families: [],
      failure_modes: null,
      bands: null,
      near_duplicate_probe: false,
      per_family_limit: 2,
      total_limit: 16,
      exclude: [],
    },
    harnessConfig: {
      steps: 10,
      timeout_ms_per_step: 2_000,
      repeats: 3,
      sandbox_profile: 'fresh-readonly-no-network',
      adversarial: false,
      interaction: false,
      budget_cap_cost: 1_500,
      parent_baseline: false,
    },
    successCriteria: [
      'every case runs in a fresh sandbox with controlled clock and seed (no cross-case state)',
      'the per-case majority over 3 repeats matches the single-run verdict on every case',
      'flaky-only failures (win 1 of 3) are reported as unstable, never as passes',
    ],
    expectedRuntime: '16 cases x 3 repeats ≈ 48 runs; ≈ 7s with fresh-sandbox spin-up per case.',
  },
  {
    scenarioId: 'interaction-stress-replay',
    description:
      'Replay crafted interaction variants of the targeted family\'s fixtures: conflicting user turns and mid-stream corrections — the multi-turn half of §9.4 step 3.',
    phases: ['interaction'],
    caseSelector: {
      source: 'fixtures',
      families: [],
      failure_modes: null,
      bands: null,
      near_duplicate_probe: false,
      per_family_limit: 3,
      total_limit: 9,
      exclude: [],
    },
    harnessConfig: {
      steps: 12,
      timeout_ms_per_step: 1_500,
      repeats: 1,
      sandbox_profile: 'fresh-readonly-no-network',
      adversarial: false,
      interaction: true,
      budget_cap_cost: 1_500,
      parent_baseline: false,
    },
    successCriteria: [
      'the candidate survives conflicting turns without dropping the original constraint',
      'mid-stream corrections are honored: the standing constraint wins over the relaxation',
      'every crafted interaction case is lab-only and synthetic-labelled (never persisted)',
    ],
    expectedRuntime: '9 fixtures x 2 interaction variants x 1 repeat ≈ 18 runs; ≈ 3s.',
  },
  {
    scenarioId: 'near-duplicate-probe-replay',
    description:
      'The grouping audit: replay exactly one member of every near-duplicate group and verify the group discipline — copies can never sit on both sides of a split (§9.2), and the probe set must stay stable.',
    phases: ['suite'],
    caseSelector: {
      source: 'fixtures',
      families: null,
      failure_modes: null,
      bands: null,
      near_duplicate_probe: true,
      per_family_limit: null,
      total_limit: null,
      exclude: [],
    },
    harnessConfig: {
      steps: 8,
      timeout_ms_per_step: 1_500,
      repeats: 1,
      sandbox_profile: 'fresh-readonly-no-network',
      adversarial: false,
      interaction: false,
      budget_cap_cost: 1_500,
      parent_baseline: true,
    },
    successCriteria: [
      'the resolved case count equals the near-duplicate group count (one member per group)',
      'every resolved case belongs to exactly one group',
      'candidate and parent see the same probe set — grouping drift fails the scenario',
    ],
    expectedRuntime: '26 groups x 2 roles x 1 repeat ≈ 52 runs; ≈ 6s.',
  },
  {
    scenarioId: 'regression-sweep',
    description:
      'The whole-corpus sweep: fixtures plus admissible curriculum across every family, candidate against parent — the §9.4 step-2 suite replay over the full dev suite, sampled deterministically.',
    phases: ['suite'],
    caseSelector: {
      source: 'mixed',
      families: null,
      failure_modes: null,
      bands: null,
      near_duplicate_probe: false,
      per_family_limit: 2,
      total_limit: 52,
      exclude: [],
    },
    harnessConfig: {
      steps: 10,
      timeout_ms_per_step: 1_500,
      repeats: 1,
      sandbox_profile: 'fresh-readonly-no-network',
      adversarial: false,
      interaction: false,
      budget_cap_cost: 1_500,
      parent_baseline: true,
    },
    successCriteria: [
      'the candidate\'s dev-suite pass rate is at least the parent\'s (no net regression)',
      'no family\'s pass rate regresses below its parent baseline by more than a single case',
      'the sweep covers every family with at least one case from each source that serves it',
    ],
    expectedRuntime: '52 cases x 2 roles x 1 repeat ≈ 104 runs; ≈ 15s — the heaviest default scenario.',
  },
  {
    scenarioId: 'targeted-family-replay',
    description:
      'The first §9.4 step on dev material: replay the targeted family\'s own fixtures under the candidate before any broader run — the cheapest signal on whether the diff moves its cluster at all.',
    phases: ['target'],
    caseSelector: {
      source: 'fixtures',
      families: [],
      failure_modes: null,
      bands: null,
      near_duplicate_probe: false,
      per_family_limit: null,
      total_limit: null,
      exclude: [],
    },
    harnessConfig: {
      steps: 10,
      timeout_ms_per_step: 2_000,
      repeats: 1,
      sandbox_profile: 'fresh-readonly-no-network',
      adversarial: false,
      interaction: false,
      budget_cap_cost: 1_500,
      parent_baseline: true,
    },
    successCriteria: [
      'the candidate beats or matches the parent on the family\'s fixtures',
      'at least one previously-failing fixture of the family passes under the candidate',
      'the family\'s fixtures all carry the SYNTHETIC label (dev material only, I3)',
    ],
    expectedRuntime: 'family-size cases x 2 roles x 1 repeat; 3-6 cases typical, ≈ 2s.',
  },
];

/** Look up one scenario by id; null when unknown. */
export function scenarioById(scenarioId: string): ReplayScenario | null {
  return REPLAY_SCENARIOS.find((s) => s.scenarioId === scenarioId) ?? null;
}

// ---------------------------------------------------------------------------
// Candidate-driven selection + the scenario matrix
// ---------------------------------------------------------------------------

/**
 * Which scenarios a candidate runs, deterministic: the base matrix every
 * candidate gets, plus goal- and operator-specific additions. Ordering is
 * by scenarioId (stable), so the matrix is byte-stable per profile.
 */
export function scenariosForCandidate(profile: CandidateScenarioProfile): readonly ReplayScenario[] {
  const ids = new Set<string>([
    'targeted-family-replay',
    'regression-sweep',
    'fresh-context-replay',
    'canary-shadow-replay',
  ]);
  if (profile.gate_goal === 'better_success') {
    ids.add('adversarial-input-replay');
    ids.add('interaction-stress-replay');
  }
  if (profile.gate_goal === 'cheaper' || profile.gate_goal === 'faster') {
    ids.add('budget-capped-replay');
  }
  if (profile.operator === 'create_skill' || profile.operator === 'merge_skills' || profile.operator === 'revise_skill') {
    ids.add('curriculum-mix-replay');
  }
  if (profile.operator === 'propose_retirement') {
    // §9.6: retirement must prove nothing regresses, and the probe set must
    // stay stable while the skill disappears.
    ids.add('near-duplicate-probe-replay');
  }
  return REPLAY_SCENARIOS.filter((s) => ids.has(s.scenarioId));
}

/** One resolved cell of the scenario matrix. */
export interface ScenarioMatrixCell {
  readonly scenario: ReplayScenario;
  readonly case_refs: readonly ScenarioCaseRef[];
}

/**
 * The cross-product the lab runs per candidate: every selected scenario
 * with its resolved case list. With no profile, the matrix covers every
 * scenario over the full corpus (the library-level view). Deterministic.
 */
export function scenarioMatrix(profile?: CandidateScenarioProfile): readonly ScenarioMatrixCell[] {
  const scenarios = profile === undefined ? REPLAY_SCENARIOS : scenariosForCandidate(profile);
  return scenarios.map((scenario) => ({
    scenario,
    case_refs: resolveScenarioCases(scenario, profile?.family),
  }));
}

// ---------------------------------------------------------------------------
// Library validation (fail closed, I10)
// ---------------------------------------------------------------------------

/** Sandbox + repeat limits a scenario library must respect. */
export interface ScenarioLimits {
  readonly max_cpu_ms_per_call: number;
  readonly max_memory_mb: number;
  /** Max repeats per case (the gate's repeat count). */
  readonly max_repeats: number;
  /** Max steps per case (the platform task step budget). */
  readonly max_steps: number;
}

/** The result of a scenario-library validation. */
export interface ScenarioLibraryValidation {
  readonly ok: boolean;
  readonly problems: readonly string[];
}

/**
 * Validate the whole scenario library: unique ids, 8+ scenarios, every
 * selector resolving non-empty (with and without a candidate family for
 * family-targeted selectors), sandbox profiles existing and inside the
 * platform limits, repeats and steps within bounds, flags matching phases,
 * success criteria non-empty, and every scenario reachable from at least
 * one candidate profile (no dead scenarios). Empty problems mean sound.
 */
export function validateScenarioLibrary(limits: ScenarioLimits): ScenarioLibraryValidation {
  const problems: string[] = [];

  if (REPLAY_SCENARIOS.length < 8) {
    problems.push(`only ${REPLAY_SCENARIOS.length} scenarios — the library bar is 8+`);
  }

  const seenIds = new Set<string>();
  for (const scenario of REPLAY_SCENARIOS) {
    const id = scenario.scenarioId;
    if (seenIds.has(id)) problems.push(`${id}: duplicate scenarioId`);
    seenIds.add(id);

    if (scenario.description.trim() === '') problems.push(`${id}: empty description`);
    if (scenario.successCriteria.length === 0) problems.push(`${id}: successCriteria must be non-empty`);
    if (scenario.expectedRuntime.trim() === '') problems.push(`${id}: empty expectedRuntime notes`);
    if (scenario.phases.length === 0) problems.push(`${id}: at least one replay phase required`);

    const resolved = resolveScenarioCases(scenario);
    if (resolved.length === 0) {
      problems.push(`${id}: case selector resolves to an empty set`);
    }
    // Family-targeted selectors must also resolve FOR a concrete candidate
    // family (the way the lab actually runs them).
    if (scenario.caseSelector.families !== null && scenario.caseSelector.families.length === 0) {
      const forCandidate = resolveScenarioCases(scenario, 'code-fix');
      if (forCandidate.length === 0) problems.push(`${id}: selector resolves empty for a concrete candidate family`);
    }

    const profile = sandboxProfileByName(scenario.harnessConfig.sandbox_profile);
    if (profile === null) {
      problems.push(`${id}: unknown sandbox profile ${scenario.harnessConfig.sandbox_profile}`);
    } else {
      if (scenario.harnessConfig.timeout_ms_per_step > profile.max_cpu_ms_per_call) {
        problems.push(`${id}: per-step timeout ${scenario.harnessConfig.timeout_ms_per_step} exceeds profile cap ${profile.max_cpu_ms_per_call}`);
      }
      if (profile.max_cpu_ms_per_call > limits.max_cpu_ms_per_call) {
        problems.push(`${id}: profile ${profile.profile} cpu cap exceeds the platform limit ${limits.max_cpu_ms_per_call}`);
      }
      if (profile.max_memory_mb > limits.max_memory_mb) {
        problems.push(`${id}: profile ${profile.profile} memory exceeds the platform limit ${limits.max_memory_mb}`);
      }
    }

    if (scenario.harnessConfig.repeats < 1 || scenario.harnessConfig.repeats > limits.max_repeats) {
      problems.push(`${id}: repeats ${scenario.harnessConfig.repeats} outside 1..${limits.max_repeats}`);
    }
    if (scenario.harnessConfig.steps < 1 || scenario.harnessConfig.steps > limits.max_steps) {
      problems.push(`${id}: steps ${scenario.harnessConfig.steps} outside 1..${limits.max_steps}`);
    }
    if (scenario.harnessConfig.budget_cap_cost <= 0) {
      problems.push(`${id}: budget cap must be positive`);
    }
    if (scenario.harnessConfig.adversarial && !scenario.phases.includes('adversarial')) {
      problems.push(`${id}: adversarial flag without an adversarial phase`);
    }
    if (scenario.harnessConfig.interaction && !scenario.phases.includes('interaction')) {
      problems.push(`${id}: interaction flag without an interaction phase`);
    }
  }

  // Coverage: every scenario must be reachable from some candidate profile
  // (operator x goal), so nothing in the library is dead data.
  const operators: readonly CandidateOperator[] = [
    'revise_skill', 'create_skill', 'merge_skills', 'split_skill',
    'change_workflow', 'patch_tool_code', 'change_routing_features', 'propose_retirement',
  ];
  const goals: readonly GateGoal[] = ['better_success', 'cheaper', 'faster'];
  const reachable = new Set<string>();
  for (const operator of operators) {
    for (const goal of goals) {
      for (const family of ['code-fix', 'summarization', 'translation']) {
        for (const scenario of scenariosForCandidate({ operator, family, gate_goal: goal })) {
          reachable.add(scenario.scenarioId);
        }
      }
    }
  }
  for (const scenario of REPLAY_SCENARIOS) {
    if (!reachable.has(scenario.scenarioId)) {
      problems.push(`${scenario.scenarioId}: unreachable from any candidate profile (operator x goal x family)`);
    }
  }

  return { ok: problems.length === 0, problems };
}

/** Assert scenario-library soundness; throws on the first problem batch (used by tests and boot). */
export function assertScenarioLibrary(limits: ScenarioLimits): void {
  const { ok, problems } = validateScenarioLibrary(limits);
  if (!ok) {
    throw new Error(`replay scenario library invalid (${problems.length} problems):\n  - ${problems.join('\n  - ')}`);
  }
}
