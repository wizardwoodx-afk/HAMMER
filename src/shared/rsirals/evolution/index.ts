/**
 * evolution/index.ts — The Evolution Plane barrel + service wiring (spec §9, §12).
 *
 * `createEvolutionService(deps)` wires the miner, case compiler,
 * generator, replay lab, archive, curriculum, library care and improver
 * into one `EvolutionService`. The service owns the candidate store and
 * drives `CANDIDATE_TRANSITIONS`: every legal transition writes a ledger
 * entry, every refusal writes a `candidate:transition_refused` entry, and
 * rejected/revoked/rolled-back candidates NEVER reactivate (spec §5 — a
 * fix is a new candidate).
 */

import type {
  CandidateOperator, CandidateRecord, CandidateState, EvolutionService, FailureCluster,
  PrefixedId, RsClock, SecurityService,
} from '../types';
import { CANDIDATE_TRANSITIONS, canEverReactivate, isLegal } from '../types';
import { makeRng } from '../core';
import type { RsiralsConfig } from '../core';
import type {
  CompiledGraderSpec, EpisodeMaterial, EpisodeSignal, EvolutionSettings, EvolutionTrustSlice,
  ImproverApprovalRequest, ImproverHarness, ImproverSpec, ParentArtifact, ReplayHarness,
  SkillLibrarySlice,
} from './deps';
import { resolveEvolutionSettings } from './deps';
import { createFailureMiner } from './miner';
import type { FailureMiner } from './miner';
import { createCaseCompiler } from './case-compiler';
import { createCandidateGenerator } from './generator';
import type { CandidateGenerator, GeneratedCandidate } from './generator';
import { createReplayLab } from './replay';
import type { ReplayLab, ScreeningResult } from './replay';
import { createCandidateArchive } from './archive';
import type { CandidateArchive } from './archive';
import { createCurriculum } from './curriculum';
import { createLibraryCare } from './library';
import type { CareCycleResult, LibraryCare } from './library';
import { createImprover } from './improver';
import type { Improver, ImproverEvaluation, ImproverGeneration } from './improver';

// ---------------------------------------------------------------------------
// The wired service
// ---------------------------------------------------------------------------

/** The full dependency bundle the container injects. */
export interface EvolutionDeps {
  readonly clock: RsClock;
  readonly seed: number;
  readonly config: RsiralsConfig;
  /** Evolution-local tuning overrides (the synthetic cap always follows the config). */
  readonly settings?: Partial<EvolutionSettings>;
  /** The Trust plane slice — shaped so holdout content is unreachable (I3). */
  readonly trust: EvolutionTrustSlice;
  /** Security: redaction before storage, scans before screening (§13). */
  readonly security: SecurityService;
  /** Sanitized episode signals (the plane boundary; spec §3). */
  readonly signals: () => readonly EpisodeSignal[];
  /** Sanitized episode material for case compilation (§9.2). */
  readonly materialOf: (episodeId: PrefixedId) => EpisodeMaterial | null;
  /** The deterministic replay/confirm/validate harness (injected callbacks). */
  readonly harness: ReplayHarness;
  /** Grader fixtures: deterministic grader definitions for dev cases (§9.4). */
  readonly graderOf: (graderId: PrefixedId) => CompiledGraderSpec | null;
  /** The skill library slice (§9.6). */
  readonly skills: SkillLibrarySlice;
  /** The improver surface (§12). */
  readonly improver: {
    readonly harness: ImproverHarness;
    readonly specOf: (version: string) => ImproverSpec | null;
    readonly currentVersion: string;
    readonly frozenRelease: () => PrefixedId;
    readonly auditFamilies: () => readonly string[];
    readonly developmentFamilies: () => readonly string[];
    readonly requestApproval: (request: ImproverApprovalRequest) => boolean;
  };
}

/** The concrete Evolution Plane service (the contract interface plus the plane-local surface). */
export interface EvolutionServiceImpl extends EvolutionService {
  /** §12.7: operator approval for a pending improver evaluation. */
  approveImprover(by: string): ImproverEvaluation | null;
  /** The improver lineage log (§12: every generation recorded). */
  improverHistory(): readonly ImproverGeneration[];
  /** The full screening result behind screenCandidate (§9.4 detail). */
  screeningDetail(candidateId: PrefixedId): ScreeningResult | null;
  /** One library-care cycle (§9.6): test without each old/rare skill. */
  runLibraryCareCycle(): CareCycleResult;
  /** I3 demonstration: the ONLY holdout window — binary feedback, no case naming. */
  shadowFeedback(candidateId: PrefixedId): readonly { readonly case_id: PrefixedId; readonly candidate_won: boolean | null }[];
  /** Rank screened candidates by dev gain × cost × diversity (§9.4 step 4). */
  rankScreened(candidateIds: readonly PrefixedId[]): readonly ScreeningResult[];
  /** The archive's parent-selection mix (audited by the improver, §9.4). */
  lastParentSelection(): import('./archive').ParentSelection | null;
}

/** One stored candidate: the record plus its artifact and cluster. */
interface CandidateEntry {
  record: CandidateRecord;
  artifact: import('./deps').CandidateArtifact;
  cluster_id: string | null;
}

/** Wire the full Evolution Plane service. */
export function createEvolutionService(deps: EvolutionDeps): EvolutionServiceImpl {
  const settings: EvolutionSettings = resolveEvolutionSettings(deps.config, deps.settings);
  const tenantId = deps.config.tenantId;

  // --- the candidate store + archive (shared by every part below) ---
  const store = new Map<PrefixedId, CandidateEntry>();
  const screenings = new Map<PrefixedId, ScreeningResult>();

  const archive: CandidateArchive = createCandidateArchive({
    clock: deps.clock,
    rng: makeRng(deps.seed),
    settings,
  });

  /** Store a freshly generated candidate; archive it with lineage; ledger it. */
  const storeCandidate = (generated: GeneratedCandidate): CandidateRecord => {
    const parentLineage = archive.byArtifact(generated.record.parent)?.lineage ?? [];
    store.set(generated.record.id, { record: generated.record, artifact: generated.artifact, cluster_id: generated.cluster_id });
    archive.add({
      record: generated.record,
      artifact: generated.artifact,
      cluster_id: generated.cluster_id,
      lineage: [...parentLineage, generated.record.id],
      generation: parentLineage.length + 1,
    });
    deps.trust.appendLedger('evolution', 'candidate:proposed', generated.record.id);
    return generated.record;
  };

  // --- miner ---
  const miner: FailureMiner = createFailureMiner({ settings, signals: deps.signals });

  // --- generator (parents: archived best + under-explored, else release skills) ---
  const generator: CandidateGenerator = createCandidateGenerator({
    clock: deps.clock,
    tenantId,
    seed: deps.seed,
    settings,
    trust: deps.trust,
    parents: () => {
      const parents: ParentArtifact[] = archive.selectParents(3).parents.map((p) => ({
        artifact_id: p.artifact.artifact_id,
        operator: p.artifact.operator,
        kind: p.artifact.kind,
        target_ref: p.artifact.target_ref,
        score: p.score,
      }));
      if (parents.length > 0) return parents;
      return deps.skills.list().slice(0, 4).map((s) => ({
        artifact_id: `art_skill_${s.skill_id.replace(/[^a-zA-Z0-9]/g, '')}`,
        operator: null,
        kind: 'skill' as const,
        target_ref: s.skill_id,
        score: null,
      }));
    },
    rejections: (clusterId) => archive.rejections(clusterId),
  });

  // --- replay lab ---
  const lab: ReplayLab = createReplayLab({
    clock: deps.clock,
    settings,
    margin: deps.config.router.margin,
    trust: deps.trust,
    security: deps.security,
    harness: deps.harness,
    graderOf: deps.graderOf,
    operatorShare: (operator: CandidateOperator) => {
      const recent = archive.recentOperators(10);
      if (recent.length === 0) return 0;
      return recent.filter((op) => op === operator).length / recent.length;
    },
  });

  // --- case compiler + curriculum ---
  const compiler = createCaseCompiler({
    tenantId,
    settings,
    trust: deps.trust,
    security: deps.security,
    harness: deps.harness,
    materialOf: deps.materialOf,
  });

  const curriculum = createCurriculum({
    clock: deps.clock,
    tenantId,
    seed: deps.seed,
    settings,
    trust: deps.trust,
    harness: deps.harness,
    clusters: (taskType: string) => miner.mine().filter((c) => c.task_type === taskType),
  });

  // --- library care (retirement happens through CANDIDATES only — I1) ---
  const library: LibraryCare = createLibraryCare({
    clock: deps.clock,
    tenantId,
    settings,
    skills: deps.skills,
    replay: { runSuite: (artifact) => lab.runSuite(artifact) },
    proposeRetirement: (skillId, evidence) => {
      const generated = generator.generateForCluster(retirementCluster(skillId), { operators: ['propose_retirement'] });
      const first = generated[0];
      if (first === undefined) return '';
      const record = storeCandidate(first);
      deps.trust.appendLedger('evolution', 'candidate:retirement_proposed', record.id);
      void evidence;
      return record.id;
    },
  });

  // --- improver ---
  const improver: Improver = createImprover({
    clock: deps.clock,
    seed: deps.seed,
    settings,
    trust: deps.trust,
    specOf: deps.improver.specOf,
    currentVersion: deps.improver.currentVersion,
    frozenRelease: deps.improver.frozenRelease,
    auditFamilies: deps.improver.auditFamilies,
    developmentFamilies: deps.improver.developmentFamilies,
    harness: deps.improver.harness,
    requestApproval: deps.improver.requestApproval,
  });

  /** A synthetic cluster used only to draft retirement candidates (§9.6 → §9.3 operator). */
  const retirementCluster = (skillId: string): FailureCluster => ({
    cluster_id: `fc_retire_${skillId.replace(/[^a-zA-Z0-9]/g, '')}`,
    task_type: 'library_care',
    failing_check: 'rarely_used_skill',
    error_signature: 'skill_unused',
    frequency: 0,
    harm: 0,
    fixability: 1,
    priority: 0,
    example_episodes: [],
    root_cause_hypothesis: `skill ${skillId} is old or rarely used; §9.6 requires testing without it and retiring it when nothing regresses`,
  });

  const candidateOf = (id: PrefixedId): CandidateEntry | null => store.get(id) ?? null;

  const service: EvolutionServiceImpl = {
    mineFailures(limit) {
      return miner.mine(limit);
    },

    compileCase(episodeId) {
      return compiler.compile(episodeId);
    },

    generateCandidates(clusterId, operators) {
      const cluster = miner.mine().find((c) => c.cluster_id === clusterId);
      if (cluster === undefined) return [];
      return generator.generateForCluster(cluster, { operators }).map((g) => storeCandidate(g));
    },

    candidates(state, limit) {
      const all = [...store.values()].map((e) => e.record);
      const filtered = state === undefined ? all : all.filter((r) => r.state === state);
      const capped = limit === undefined ? filtered : filtered.slice(0, Math.max(0, limit));
      return [...capped].sort((a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : a.id < b.id ? -1 : 1));
    },

    candidate(id) {
      return candidateOf(id)?.record ?? null;
    },

    screenCandidate(candidateId) {
      const entry = candidateOf(candidateId);
      if (entry === null) {
        return { passed: false, checks: ['candidate:unknown'], reason: `no candidate ${candidateId}` };
      }
      const result = lab.screen(entry.record, entry.artifact);
      screenings.set(candidateId, result);
      archive.update(candidateId, { score: result.metrics?.score ?? null, screening: result });
      if (result.passed) {
        this.transitionCandidate(candidateId, 'screened', 'evolution', `screening passed (${result.checks.filter((c) => c.endsWith(':ok')).length} static checks ok)`);
      } else {
        this.transitionCandidate(candidateId, 'rejected', 'evolution', result.reason ?? 'screening failed');
      }
      return { passed: result.passed, checks: result.checks, reason: result.reason };
    },

    screeningDetail(candidateId) {
      return screenings.get(candidateId) ?? null;
    },

    archiveSummary(limit) {
      return archive.summary(limit);
    },

    selectParents(count) {
      return archive.selectParents(count).parents.map((p) => p.candidate_id);
    },

    lastParentSelection() {
      return archive.lastSelection();
    },

    generateCurriculumTask(taskType) {
      return curriculum.generateTask(taskType);
    },

    syntheticShare() {
      return curriculum.syntheticShare();
    },

    libraryCareReport() {
      return library.report();
    },

    runLibraryCareCycle() {
      return library.runCareCycle();
    },

    improverVersion() {
      return improver.version();
    },

    evaluateImprover(newImproverVersion) {
      const evaluation = improver.evaluateImprover(newImproverVersion);
      return {
        accepted: evaluation.accepted,
        pairs_won: evaluation.pairs_won,
        pairs_total: evaluation.pairs_total,
        beats_null: evaluation.beats_null,
        reason: evaluation.reason,
      };
    },

    approveImprover(by) {
      return improver.approvePending(by);
    },

    improverHistory() {
      return improver.history();
    },

    rankScreened(candidateIds) {
      const results = candidateIds
        .map((id) => screenings.get(id))
        .filter((r): r is ScreeningResult => r !== undefined);
      return lab.rank(results);
    },

    shadowFeedback(candidateId) {
      // I3: Evolution may never NAME holdout cases — it asks for binary
      // feedback on the current epoch and Trust draws the cases.
      return deps.trust.queryHoldout(candidateId, []);
    },

    transitionCandidate(candidateId, to, by, reason) {
      const entry = candidateOf(candidateId);
      if (entry === null) {
        deps.trust.appendLedger('evolution', 'candidate:transition_refused', candidateId);
        return null;
      }
      const from = entry.record.state;
      if (!isLegal(CANDIDATE_TRANSITIONS, from, to)) {
        // Refusals are audited too. Terminal states never reactivate (§5):
        // canEverReactivate(from) is false for rejected/rolled_back/revoked/
        // retired — the refusal is recorded distinctly so an attempted
        // reactivation is visible in the ledger.
        const action = canEverReactivate(from) ? 'candidate:transition_refused' : 'candidate:reactivation_refused';
        deps.trust.appendLedger('evolution', action, candidateId);
        return null;
      }
      const terminal = to === 'rejected' || to === 'rolled_back' || to === 'revoked' || to === 'retired';
      const updated: CandidateRecord = {
        ...entry.record,
        state: to,
        rejection_reason: terminal ? reason : entry.record.rejection_reason,
      };
      store.set(candidateId, { ...entry, record: updated });
      archive.update(candidateId, { record: updated });
      deps.trust.appendLedger(by, `candidate:${from}->${to}`, candidateId);
      return updated;
    },
  };

  return service;
}

// ---------------------------------------------------------------------------
// Barrel re-exports (the Evolution Plane's public surface)
// ---------------------------------------------------------------------------

export { assertNoSyntheticIn } from './curriculum';
export { validateImproverSpec, nullImproverSpec, oneSidedSignPValue } from './improver';
export { mineableKindOf, categoryOf, fixabilityOf, rootCauseHypothesis } from './miner';
export { diffHash, ALL_OPERATORS } from './generator';
export { createFailureMiner } from './miner';
export { createCaseCompiler } from './case-compiler';
export { createCandidateGenerator } from './generator';
export { createReplayLab } from './replay';
export { createCandidateArchive } from './archive';
export { createCurriculum } from './curriculum';
export { createLibraryCare } from './library';
export { createImprover } from './improver';
export { resolveEvolutionSettings, DEFAULT_EVOLUTION_SETTINGS } from './deps';
export type {
  EpisodeSignal, EpisodeMaterial, EvolutionSettings, EvolutionTrustSlice, SecuritySlice,
  CompiledGraderSpec, CandidateArtifact, ParentArtifact, ImproverSpec, ImproverBudget,
  SkillSummary, SuiteSummary, DevVisibleSplit, ReplayHarness, ImproverHarness,
} from './deps';

// --- the operator library (§9.3 registry + line-level diff synthesis) ---
export {
  OPERATOR_REGISTRY, OPERATOR_REGISTRY_LIST, DIFF_TACTIC_IDS, TACTIC_REGISTRY,
  WORKED_EXAMPLES, operatorById, tacticById, operatorsForCluster, appliesTo,
  applyOperator, replayWorkedExample, diffSizeMetrics, isMinimalDraft, parentSourceFromSkill,
} from './operators';
export type {
  DiffTacticId, TacticVariant, ApplicabilityRule, SynthesisPath, ParentArtifactSource,
  ApplicabilityVerdict, ApplicableOperator, OperatorSpec, DiffHunk, DiffSizeMetrics,
  CandidateDraft, OperatorContext, DiffTacticSpec, WorkedExample, WorkedExampleExpectation,
} from './operators';

// --- the labeled dev-suite fixture corpus (§9.2/§9.4 material, §0.7 labels) ---
export {
  FIXTURES, FIXTURES_BY_FAMILY, FIXTURE_FAMILY_IDS, FIXTURE_FAILURE_MODES, DIFFICULTY_BANDS,
  BOUNDARY_NEAR, fixtureById, fixturesForCluster, fixturesForFamily, fixturesForFailureMode,
  nearDuplicateGroups, fixtureCount, corpusIntegrity, assertCorpusIntegrity,
} from './case-fixtures';
export type {
  DevCaseFixture, FixtureFamily, FixtureFailureMode, FailingBehavior, DifficultyBand,
  FixtureGraderKind, NearDuplicateGroup, CorpusIntegrity,
} from './case-fixtures';

// --- the curriculum task banks (§9.5; automatic-grader requirement, 30% cap) ---
export {
  CURRICULUM_BANKS, BANK_FAMILIES, rawBank, bankFor, excludedFromBank, ladderProgression,
  banksByPriority, admissibleTaskCount, bankTaskCount, syntheticShare, syntheticCapAllows,
  roomForSynthetic, bankSummary, curriculumIntegrity, assertCurriculumIntegrity,
} from './curriculum-banks';
export type {
  CurriculumTask, BankFamily, BankGraderKind, ExcludedTask, BankPriorityEntry,
  SyntheticShareCounts, CapVerdict, BankSummaryRow, BankIntegrity,
} from './curriculum-banks';

// --- the replay scenario library (§9.4 scripts as data) ---
export {
  REPLAY_SCENARIOS, SANDBOX_PROFILES, sandboxProfileByName, scenarioById,
  resolveScenarioCases, scenariosForCandidate, scenarioMatrix, validateScenarioLibrary,
  assertScenarioLibrary,
} from './replay-scenarios';
export type {
  SandboxProfile, ScenarioSource, ScenarioCaseSelector, ScenarioHarnessConfig,
  ReplayScenario, ScenarioCaseRef, CandidateScenarioProfile, ScenarioMatrixCell,
  ScenarioLimits, ScenarioLibraryValidation,
} from './replay-scenarios';
