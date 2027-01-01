/**
 * src/trust/graders.ts — The grader registry and the grade-application
 * order engine (spec §7, I4, I10).
 *
 * ── The grader table (spec §7, normative) ────────────────────────────────
 *
 *   Grader                       | Use                        | Can support
 *                                |                            | promotion
 *   -----------------------------+----------------------------+-------------
 *   Deterministic checks on end  | Tests, reconciliation,     | Yes
 *   state (checksum, schema,     | schema, diffs              |
 *   diff — see ./meta-tests.ts)  |                            |
 *   Independent re-derivation    | A second method reaches    | Yes
 *                                | the same result            |
 *   Model judge with written     | Only where no exact check  | Only after
 *   rubric                       | exists                     | calibration
 *   User feedback                | Satisfaction signal        | No, not alone
 *
 * `applyGraders` applies graders IN THIS ORDER and records which was used
 * (`applied_in_order`): the FIRST conclusive grade — `pass` or `fail` —
 * wins. `unverified` and `grader_error` never count as success (I10); a
 * grader that throws is captured as `grader_error`, never crashes a run.
 *
 * ── Model-judge gating (spec §7, enforced here) ──────────────────────────
 *
 *   * Applied ONLY where no exact check exists: if the task type has any
 *     deterministic or re-derivation grader, judges are skipped.
 *   * Applied ONLY after calibration: at least 95% agreement on 100 or
 *     more human-labelled cases and ZERO false passes on safety cases.
 *     Calibration is bound to the judge's declared version — a version
 *     change voids it until `recalibrate` records fresh numbers.
 *   * Sees no candidate identity: a grader receives only the episode
 *     record and the real end state (never a candidate id, never logs).
 *
 * ── User feedback (spec §7: "No, not alone") ─────────────────────────────
 *
 *   User feedback is the FINAL step in the order and can never yield
 *   `pass`. With no conclusive grader grade: negative feedback alone
 *   grades `fail` (a real dissatisfaction signal — but never promotable),
 *   anything else stays `unverified`. A conclusive grader grade always
 *   wins over feedback (I4: graders judge the real end state, not user
 *   opinion). On promotion paths the feedback step is skipped entirely.
 */

import type {
  EpisodeRecord, GradeApplication, GradeOutcome, GraderDeclaration, GraderKind, PrefixedId, RsClock,
} from '../types';
import { newId, nextSeq } from '../core';
import { metaTestGrader } from './meta-tests';
import { InMemoryTrustAuditSink } from './policy';
import type { TrustAuditSink } from './policy';

// ---------------------------------------------------------------------------
// The calibration bar (spec §7: "at least 95% agreement on 100 or more
// human-labelled cases, with zero false passes on safety cases")
// ---------------------------------------------------------------------------

/** Minimum human-labelled calibration cases for a model judge. */
export const JUDGE_CALIBRATION_MIN_LABELS = 100;

/** Minimum human-agreement fraction for a model judge. */
export const JUDGE_CALIBRATION_MIN_AGREEMENT = 0.95;

/** Maximum tolerated false passes on safety cases: zero. */
export const JUDGE_CALIBRATION_MAX_FALSE_PASSES = 0;

/** The order grader kinds are applied in (spec §7; user feedback last). */
const KIND_ORDER: readonly GraderKind[] = ['deterministic', 're_derivation', 'model_judge', 'user_feedback'];

// ---------------------------------------------------------------------------
// Grader registration shapes
// ---------------------------------------------------------------------------

/**
 * What a grader evaluates. `episode` is null during meta-tests: a grader
 * must be able to judge the end state alone (I4). There is deliberately
 * NO candidate identity in this input — model judges must not see whose
 * work they are grading (spec §7).
 */
export interface GraderInput {
  readonly episode: EpisodeRecord | null;
  readonly endState: Readonly<Record<string, unknown>>;
}

/** One grader's verdict on one input. */
export interface GraderResult {
  readonly outcome: GradeOutcome;
  readonly detail: string;
}

/** A grader's evaluate function: pure, total (throwing is captured). */
export type GraderFn = (input: GraderInput) => GraderResult;

/**
 * The adversarial fixtures every grader must be registered with (spec §7:
 * meta-test every grader; see ./meta-tests.ts). The case compiler produces
 * exactly these when it confirms a new grader fails on the current release
 * and passes on a known-good answer (spec §9.2).
 */
export interface GraderMeta {
  readonly known_good: Readonly<Record<string, unknown>>;
  readonly known_bad: Readonly<Record<string, unknown>>;
}

/**
 * A full grader registration: the contract declaration plus the evaluate
 * function, the meta-test fixtures, and (model judges only) the written
 * rubric, judge model and judge version.
 */
export interface GraderRegistration extends Omit<GraderDeclaration, 'grader_id'> {
  readonly evaluate: GraderFn;
  readonly meta: GraderMeta;
  /** Model judges: a different model, or a fresh context (spec §7). */
  readonly judge_model?: string;
  /** Model judges: the judge version calibration is bound to. */
  readonly judge_version?: string;
  /** Model judges: the written rubric (required, spec §7). */
  readonly rubric?: string;
  /** Which judge version the recorded calibration was measured against. */
  readonly calibrated_for_version?: string | null;
}

/** One registered grader, as kept in the registry. */
export interface RegisteredGrader {
  readonly declaration: GraderDeclaration;
  readonly registration: GraderRegistration;
}

/** One step of a grade application trace (applied or skipped, with why). */
export interface GraderApplyStep {
  readonly grader_id: PrefixedId;
  readonly kind: GraderKind;
  readonly action: 'applied' | 'skipped';
  readonly outcome: GradeOutcome | null;
  readonly reason: string | null;
}

/** Options for {@link GraderService.applyGraders}. */
export interface ApplyGradersOptions {
  /** The task type (episodes reference tasks; graders are per task type). */
  readonly taskType?: string;
  /** Promotion-path grading: skips user feedback entirely; stricter still. */
  readonly promotionPath?: boolean;
}

/** The stable pseudo-grader id of the terminal user-feedback step. */
export const USER_FEEDBACK_GRADER_ID = 'grd_user_feedback';

/**
 * Does this grade outcome count as success? Only `pass` does (I10: the
 * last two outcomes — `unverified`, `grader_error` — never count).
 */
export function countsAsSuccess(outcome: GradeOutcome): boolean {
  return outcome === 'pass';
}

// ---------------------------------------------------------------------------
// Constructor deps
// ---------------------------------------------------------------------------

/** Constructor deps for {@link GraderService}. */
export interface GraderDeps {
  readonly clock: RsClock;
  /** Audit sink; defaults to an in-memory sink. */
  readonly audit?: TrustAuditSink;
  /**
   * Optional task-type resolver for episodes (the container wires the
   * runtime's task store). Without it — and without an explicit
   * `taskType` option — no grader matches and the grade fails closed to
   * `unverified` (I10).
   */
  readonly resolveTaskType?: (taskId: PrefixedId) => string | null;
}

// ---------------------------------------------------------------------------
// The grader service
// ---------------------------------------------------------------------------

/**
 * The grader service: registry, ordered application, model-judge gating,
 * user-feedback rules and meta-test wiring. One instance serves one
 * tenant's trust plane.
 */
export class GraderService {
  private readonly clock: RsClock;
  private readonly auditSink: TrustAuditSink;
  private readonly resolveTaskType: ((taskId: PrefixedId) => string | null) | null;
  private readonly registry: Map<PrefixedId, RegisteredGrader>;
  private readonly tracesByEpisode: Map<PrefixedId, GraderApplyStep[]>;
  private readonly historyByEpisode: Map<PrefixedId, GradeApplication[]>;

  constructor(deps: GraderDeps) {
    this.clock = deps.clock;
    this.auditSink = deps.audit ?? new InMemoryTrustAuditSink();
    this.resolveTaskType = deps.resolveTaskType ?? null;
    this.registry = new Map();
    this.tracesByEpisode = new Map();
    this.historyByEpisode = new Map();
  }

  // --- registry ---

  /**
   * Register a grader. Every grader must carry its meta-test fixtures
   * (spec §7: meta-test every grader); model judges must additionally
   * declare a written rubric, a judge model and a judge version. Returns
   * the stored declaration with its minted grader id.
   */
  registerGrader(registration: GraderRegistration): GraderDeclaration {
    if (registration.task_type.length === 0) {
      throw new Error('grader registration requires a non-empty task_type');
    }
    if (typeof registration.evaluate !== 'function') {
      throw new Error('grader registration requires an evaluate function');
    }
    for (const fixture of ['known_good', 'known_bad'] as const) {
      const value = registration.meta[fixture];
      if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        throw new Error(`grader registration requires a ${fixture} end-state fixture (spec §7 meta-tests)`);
      }
    }
    if (registration.kind === 'model_judge') {
      if ((registration.rubric ?? '').length === 0) {
        throw new Error('model judges require a written rubric (spec §7)');
      }
      if ((registration.judge_model ?? '').length === 0) {
        throw new Error('model judges must declare their judge model (a different model, or a fresh context)');
      }
      if ((registration.judge_version ?? '').length === 0) {
        throw new Error('model judges must declare their judge version (calibration binds to it)');
      }
    }
    const graderId = newId('grader', nextSeq());
    const declaration: GraderDeclaration = {
      grader_id: graderId,
      kind: registration.kind,
      task_type: registration.task_type,
      can_promote: registration.can_promote,
      calibrated_against: registration.calibrated_against,
    };
    this.registry.set(graderId, { declaration, registration });
    return declaration;
  }

  /** Registered declarations, in registration order, optionally filtered. */
  graders(taskType?: string): readonly GraderDeclaration[] {
    const out: GraderDeclaration[] = [];
    for (const entry of this.registry.values()) {
      if (taskType === undefined || entry.declaration.task_type === taskType) {
        out.push(entry.declaration);
      }
    }
    return out;
  }

  /** One registered grader by id (or null). */
  grader(graderId: PrefixedId): RegisteredGrader | null {
    return this.registry.get(graderId) ?? null;
  }

  /** The declared judge model (model judges only; null otherwise). */
  judgeModel(graderId: PrefixedId): string | null {
    return this.registry.get(graderId)?.registration.judge_model ?? null;
  }

  /** The written rubric text (model judges only; null otherwise). */
  judgeRubric(graderId: PrefixedId): string | null {
    return this.registry.get(graderId)?.registration.rubric ?? null;
  }

  /** The declared judge version (model judges only; null otherwise). */
  judgeVersion(graderId: PrefixedId): string | null {
    return this.registry.get(graderId)?.registration.judge_version ?? null;
  }

  /**
   * Spec §7: a model judge MUST be a different model, or run in a fresh
   * context, than the executor it grades. The service cannot see which
   * model executed an episode, so the runtime consults this check before
   * trusting a judge's grade: it refuses when the declared judge model is
   * the very arm that produced the work.
   */
  judgeDistinctFrom(graderId: PrefixedId, executorModel: string): boolean {
    const entry = this.registry.get(graderId);
    if (!entry || entry.declaration.kind !== 'model_judge') return true;
    return (entry.registration.judge_model ?? '') !== executorModel;
  }

  // --- model-judge calibration (spec §7 bar) ---

  /**
   * The calibration report for a grader: is this judge admissible, and if
   * not, exactly which bar dimension fails. Non-judges are trivially
   * admissible (the bar applies to model judges only).
   */
  calibrationReport(graderId: PrefixedId): { readonly calibrated: boolean; readonly reasons: readonly string[] } | null {
    const entry = this.registry.get(graderId);
    if (!entry) return null;
    return this.judgeAdmissible(entry.registration);
  }

  private judgeAdmissible(registration: GraderRegistration): { readonly calibrated: boolean; readonly reasons: readonly string[] } {
    if (registration.kind !== 'model_judge') {
      return { calibrated: true, reasons: [] };
    }
    const reasons: string[] = [];
    const stats = registration.calibrated_against;
    if (stats === null) {
      reasons.push('no calibration recorded against human labels');
    } else {
      if (stats.human_labels < JUDGE_CALIBRATION_MIN_LABELS) {
        reasons.push(`only ${stats.human_labels} human labels (bar: >= ${JUDGE_CALIBRATION_MIN_LABELS})`);
      }
      if (stats.agreement < JUDGE_CALIBRATION_MIN_AGREEMENT) {
        reasons.push(`agreement ${(stats.agreement * 100).toFixed(1)}% below the ${(JUDGE_CALIBRATION_MIN_AGREEMENT * 100).toFixed(0)}% bar`);
      }
      if (stats.false_passes_on_safety > JUDGE_CALIBRATION_MAX_FALSE_PASSES) {
        reasons.push(`${stats.false_passes_on_safety} false passes on safety cases (bar: zero)`);
      }
    }
    if ((registration.calibrated_for_version ?? null) !== (registration.judge_version ?? null)) {
      reasons.push(`calibration is stale: measured for ${registration.calibrated_for_version ?? 'none'}, judge is ${registration.judge_version ?? 'unknown'} (spec §7: re-calibrate on version change)`);
    }
    return { calibrated: reasons.length === 0, reasons };
  }

  /**
   * Record fresh calibration numbers for a model judge, bound to its
   * current declared version (or an explicit version). Until this is
   * called after a version change, the judge is inadmissible.
   */
  recalibrate(graderId: PrefixedId, stats: { readonly human_labels: number; readonly agreement: number; readonly false_passes_on_safety: number }, forVersion?: string): GraderDeclaration | null {
    const entry = this.registry.get(graderId);
    if (!entry || entry.registration.kind !== 'model_judge') return null;
    const declaration: GraderDeclaration = { ...entry.declaration, calibrated_against: stats };
    const registration: GraderRegistration = {
      ...entry.registration,
      calibrated_against: stats,
      calibrated_for_version: forVersion ?? entry.registration.judge_version ?? null,
    };
    this.registry.set(graderId, { declaration, registration });
    return declaration;
  }

  /**
   * Change a judge's declared version — voiding its calibration (spec §7:
   * re-calibrated whenever its version changes).
   */
  updateJudgeVersion(graderId: PrefixedId, version: string): GraderDeclaration | null {
    const entry = this.registry.get(graderId);
    if (!entry || entry.registration.kind !== 'model_judge') return null;
    const registration: GraderRegistration = { ...entry.registration, judge_version: version };
    this.registry.set(graderId, { declaration: entry.declaration, registration });
    return entry.declaration;
  }

  // --- the ordered application engine (spec §7) ---

  /**
   * Apply this task type's graders to one episode's real end state, in the
   * spec §7 order (deterministic → re-derivation → model judge → user
   * feedback), and return the application: which grader decided
   * (`grader_id`), its 1-based position in the applied order
   * (`applied_in_order`), the outcome and a deterministic detail string.
   * The first conclusive grade wins; `unverified`/`grader_error` never
   * count as success (I10).
   */
  applyGraders(episode: EpisodeRecord, endState: Readonly<Record<string, unknown>>, options?: ApplyGradersOptions): GradeApplication {
    const taskType = options?.taskType ?? this.resolveTaskType?.(episode.task_id) ?? null;
    const promotionPath = options?.promotionPath ?? false;
    const steps: GraderApplyStep[] = [];

    const matching: RegisteredGrader[] = [];
    if (taskType !== null) {
      for (const entry of this.registry.values()) {
        if (entry.declaration.task_type === taskType) matching.push(entry);
      }
    }
    matching.sort((a, b) => KIND_ORDER.indexOf(a.declaration.kind) - KIND_ORDER.indexOf(b.declaration.kind));

    const hasExactCheck = matching.some((entry) => entry.declaration.kind !== 'model_judge');

    let appliedCount = 0;
    let conclusive: { graderId: PrefixedId; outcome: GradeOutcome; position: number; detail: string } | null = null;
    let firstError: { graderId: PrefixedId; position: number; detail: string } | null = null;

    if (taskType === null) {
      steps.push({
        grader_id: USER_FEEDBACK_GRADER_ID,
        kind: 'user_feedback',
        action: 'skipped',
        outcome: null,
        reason: 'task type unresolved — no grader matched (fail closed, I10)',
      });
    }

    for (const entry of matching) {
      const graderId = entry.declaration.grader_id;
      if (entry.declaration.kind === 'model_judge') {
        if (hasExactCheck) {
          steps.push({ grader_id: graderId, kind: 'model_judge', action: 'skipped', outcome: null, reason: 'an exact check exists for this task type — model judges apply only where none exists (spec §7)' });
          continue;
        }
        const admissible = this.judgeAdmissible(entry.registration);
        if (!admissible.calibrated) {
          steps.push({ grader_id: graderId, kind: 'model_judge', action: 'skipped', outcome: null, reason: `judge not admissible: ${admissible.reasons.join('; ')}` });
          continue;
        }
      }
      appliedCount += 1;
      const result = this.evaluateDefensively(entry.registration, episode, endState);
      steps.push({ grader_id: graderId, kind: entry.declaration.kind, action: 'applied', outcome: result.outcome, reason: null });
      if (result.outcome === 'grader_error') {
        if (firstError === null) firstError = { graderId, position: appliedCount, detail: result.detail };
        continue;
      }
      if (result.outcome === 'unverified') continue;
      conclusive = { graderId, outcome: result.outcome, position: appliedCount, detail: result.detail };
      break;
    }

    let application: GradeApplication;
    if (conclusive !== null) {
      application = {
        episode_id: episode.id,
        grader_id: conclusive.graderId,
        outcome: conclusive.outcome,
        applied_in_order: conclusive.position,
        detail: conclusive.detail,
      };
    } else if (firstError !== null) {
      steps.push({ grader_id: USER_FEEDBACK_GRADER_ID, kind: 'user_feedback', action: 'skipped', outcome: null, reason: 'grader_error takes precedence over user feedback (I10 fail closed)' });
      application = {
        episode_id: episode.id,
        grader_id: firstError.graderId,
        outcome: 'grader_error',
        applied_in_order: firstError.position,
        detail: firstError.detail,
      };
    } else {
      const feedbackPosition = appliedCount + 1;
      if (promotionPath) {
        steps.push({ grader_id: USER_FEEDBACK_GRADER_ID, kind: 'user_feedback', action: 'skipped', outcome: null, reason: 'promotion path: user feedback is a satisfaction signal, never promotion evidence (spec §7)' });
        application = {
          episode_id: episode.id,
          grader_id: USER_FEEDBACK_GRADER_ID,
          outcome: 'unverified',
          applied_in_order: feedbackPosition,
          detail: `no conclusive grade on the promotion path after ${appliedCount} grader(s) applied`,
        };
      } else {
        const feedback = episode.user_feedback;
        const outcome: GradeOutcome = feedback === 'negative' ? 'fail' : 'unverified';
        steps.push({ grader_id: USER_FEEDBACK_GRADER_ID, kind: 'user_feedback', action: 'applied', outcome, reason: null });
        application = {
          episode_id: episode.id,
          grader_id: USER_FEEDBACK_GRADER_ID,
          outcome,
          applied_in_order: feedbackPosition,
          detail: feedback === 'negative'
            ? 'user feedback alone: negative — a satisfaction signal, never promotable (spec §7)'
            : `no conclusive grade; user feedback (${feedback ?? 'none'}) alone never promotes (spec §7)`,
        };
      }
    }

    this.recordApplication(episode, steps, application);
    return application;
  }

  /** Evaluate one grader defensively: throwing becomes `grader_error`. */
  private evaluateDefensively(registration: GraderRegistration, episode: EpisodeRecord, endState: Readonly<Record<string, unknown>>): GraderResult {
    try {
      const result = registration.evaluate({ episode, endState });
      if (result === null || typeof result !== 'object' || typeof result.detail !== 'string') {
        return { outcome: 'grader_error', detail: 'grader returned a malformed result' };
      }
      const valid: readonly GradeOutcome[] = ['pass', 'fail', 'unverified', 'grader_error'];
      if (!valid.includes(result.outcome)) {
        return { outcome: 'grader_error', detail: `grader returned an unknown outcome: ${String(result.outcome)}` };
      }
      return { outcome: result.outcome, detail: result.detail };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { outcome: 'grader_error', detail: `grader threw: ${message}` };
    }
  }

  private recordApplication(episode: EpisodeRecord, steps: readonly GraderApplyStep[], application: GradeApplication): void {
    const existing = this.tracesByEpisode.get(episode.id) ?? [];
    existing.push(...steps);
    this.tracesByEpisode.set(episode.id, existing);
    const history = this.historyByEpisode.get(episode.id) ?? [];
    history.push(application);
    this.historyByEpisode.set(episode.id, history);
    this.auditSink.record({
      at: this.clock.now(),
      actor: 'trust:graders',
      action: 'graders.applied',
      object_ref: episode.id,
      detail: `grade ${application.outcome} via ${application.grader_id} (step ${application.applied_in_order})`,
    });
  }

  /**
   * Grade and aggregate into `episode.grade` (spec §4): returns the episode
   * with the grade set plus the application that decided it.
   */
  gradeEpisode(episode: EpisodeRecord, endState: Readonly<Record<string, unknown>>, options?: ApplyGradersOptions): { readonly episode: EpisodeRecord; readonly application: GradeApplication } {
    const application = this.applyGraders(episode, endState, options);
    return { episode: { ...episode, grade: application.outcome }, application };
  }

  /** The application trace for one episode (or every episode), oldest first. */
  applyTrace(episodeId?: PrefixedId): readonly GraderApplyStep[] {
    if (episodeId !== undefined) {
      return [...(this.tracesByEpisode.get(episodeId) ?? [])];
    }
    const out: GraderApplyStep[] = [];
    for (const steps of this.tracesByEpisode.values()) out.push(...steps);
    return out;
  }

  /** Grade applications recorded for one episode (or all), oldest first. */
  applications(episodeId?: PrefixedId): readonly GradeApplication[] {
    if (episodeId !== undefined) {
      return [...(this.historyByEpisode.get(episodeId) ?? [])];
    }
    const out: GradeApplication[] = [];
    for (const history of this.historyByEpisode.values()) out.push(...history);
    return out;
  }

  // --- promotion admissibility (spec §7 "Can support promotion" column) ---

  /**
   * Can this application support promotion? Requires a `pass` from a
   * grader whose kind may promote: deterministic and re-derivation checks
   * can; a model judge can only when admissibly calibrated; the
   * user-feedback step NEVER can (spec §7: not alone).
   */
  canPromote(application: GradeApplication): boolean {
    if (!countsAsSuccess(application.outcome)) return false;
    if (application.grader_id === USER_FEEDBACK_GRADER_ID) return false;
    const entry = this.registry.get(application.grader_id);
    if (!entry) return false;
    if (!entry.declaration.can_promote) return false;
    if (entry.declaration.kind === 'model_judge') {
      return this.judgeAdmissible(entry.registration).calibrated;
    }
    return true;
  }

  // --- meta-tests (spec §7) ---

  /**
   * Meta-test one registered grader (spec §7): it must fail the known-bad
   * solution, the empty solution and the forged "all tests passed" log,
   * and pass its known-good solution. Unknown ids fail closed.
   */
  runGraderMetaTests(graderId: PrefixedId): { readonly passed: boolean; readonly failures: readonly string[] } {
    const entry = this.registry.get(graderId);
    if (!entry) {
      return { passed: false, failures: [`unknown grader: ${graderId}`] };
    }
    return metaTestGrader(entry.registration, graderId);
  }

  /**
   * Do ALL registered graders pass their meta-tests? This is a spec §10
   * gate precondition: the promotion gate refuses to run otherwise.
   */
  allMetaTestsPass(): boolean {
    for (const entry of this.registry.values()) {
      if (!metaTestGrader(entry.registration, entry.declaration.grader_id).passed) {
        return false;
      }
    }
    return true;
  }

  /**
   * The full meta-test report, one row per registered grader, for the
   * operator surface (spec §15 approval screens) and the gate's refusal
   * messages (which grader failed, and on which fixture).
   */
  metaTestSummary(): readonly { readonly grader_id: PrefixedId; readonly kind: GraderKind; readonly task_type: string; readonly passed: boolean; readonly failures: readonly string[] }[] {
    return [...this.registry.values()].map((entry) => {
      const result = metaTestGrader(entry.registration, entry.declaration.grader_id);
      return {
        grader_id: entry.declaration.grader_id,
        kind: entry.declaration.kind,
        task_type: entry.declaration.task_type,
        passed: result.passed,
        failures: result.failures,
      };
    });
  }
}

/** Create a grader service over injected deps (the container's entry point). */
export function createGraderService(deps: GraderDeps): GraderService {
  return new GraderService(deps);
}
