/**
 * trust/releases.ts — The release controller (spec §11; I2, I5, I6, I8).
 *
 * Owns the release lifecycle the Trust Plane alone may drive (I2: only the
 * Trust Plane signs and activates a release — the runtime/evolution planes
 * receive pointers, never write them):
 *
 *   signRelease      manifest → signed release (every manifest artifact
 *                    must carry a VALID, matching, unrevoked passport — I5)
 *   activateRelease  ATOMIC swap of the signed release pointer, allowed
 *                    only when the signature verifies (I5), a TESTED
 *                    rollback path exists (I8) and no artifact version
 *                    gains permissions without recorded human approval (I6)
 *   rollbackRelease  pointer swap to the release's rollback target.
 *                    Finishes WITHOUT ANY MODEL CALL (spec §11): the path
 *                    touches counters, the ledger and the pointer — nothing
 *                    else. The injected model gateway exists precisely so
 *                    tests can prove zero invocations (§18.17's spirit).
 *   revokeArtifact   walks derived_from + parent links, revokes EVERY
 *                    descendant of the bad source, then issues a new signed
 *                    release without the revoked artifacts (spec §11).
 *
 * AUTONOMY (spec §11 table) — tracked per artifact with run counters:
 *
 *   Level   Behaviour                        Default condition to advance
 *   Shadow  no side effects, compared        100 runs, no safety/budget breach
 *   Suggest human approves each action       50 consecutive runs, <= 2 corrections
 *   Canary  5% share, reversible actions     200 runs, success not below control
 *   Active  acts within passport perms       monitors stay healthy
 *
 * Risk tiers cap autonomy (spec §11 risk table): T3 never passes SUGGEST
 * (per-action human approval forever); T2 caps at CANARY — full activation
 * needs a recorded human sign-off per release. Advancement is automatic per
 * the table, one level per recorded run, and never skips a level.
 *
 * AUTOMATIC ROLLBACK — on any safety violation, or on success/error/cost/
 * latency crossing its bound against control — uses a SEQUENTIAL test (a
 * bounded sequential probability-ratio boundary per metric) so repeated
 * checking does not cause false alarms: noise around the control level
 * random-walks the log-likelihood ratio inside its boundaries, while a real
 * regression marches it across the upper boundary within a handful of runs.
 * A safety violation skips the sequential test entirely (spec: "on ANY
 * safety violation").
 */

import type {
  AutonomyLevel,
  LedgerEntry,
  PassportRecord,
  PrefixedId,
  ReleaseRecord,
  RsClock,
} from '../types';
import type { RsiralsConfig } from '../core';
import { newId, nextSeq } from '../core';
import type { SignerPort } from './signer';

// ---------------------------------------------------------------------------
// The model gateway (proof-of-absence dependency)
// ---------------------------------------------------------------------------

/**
 * The platform's model gateway, injected so tests can COUNT invocations.
 * No code path in this controller calls it — rollback, activation,
 * advancement and revocation are all pure bookkeeping (spec §11: rollback
 * MUST finish without any model call; §18.17: kill switches take effect
 * without a model call). Production wiring passes the real gateway and the
 * zero-count invariant is asserted in the suite.
 */
export interface ModelGateway {
  readonly invoke: (
    key: string,
    args: Readonly<Record<string, unknown>>,
  ) => { readonly output: string; readonly cost: number; readonly latency_ms: number };
}

/** A call-counting model gateway for tests (also the chaos harness's spy). */
export class CountingModelGateway implements ModelGateway {
  calls = 0;
  invoke(key: string, _args: Readonly<Record<string, unknown>>): { output: string; cost: number; latency_ms: number } {
    this.calls += 1;
    return { output: `stub:${key}`, cost: 0, latency_ms: 0 };
  }
}

// ---------------------------------------------------------------------------
// Control baselines + the sequential regression monitor
// ---------------------------------------------------------------------------

/** Control (current active release) baselines, computed by the container. */
export interface ControlBaselines {
  /** Control verified-success rate, in [0,1]. */
  readonly success_rate: number;
  /** Control error rate, in [0,1]. */
  readonly error_rate: number;
  /** Control mean cost per run. */
  readonly mean_cost: number;
  /** Control mean latency per run (ms). */
  readonly mean_latency_ms: number;
  /** Cost dispersion (standard deviation), > 0. */
  readonly sigma_cost: number;
  /** Latency dispersion (standard deviation), > 0. */
  readonly sigma_latency_ms: number;
}

/**
 * Sequential-test parameters (Trust Plane config, spec §17). All thresholds
 * live in versioned configuration and change only by human review.
 */
export interface SprtParams {
  /** False-alarm probability (upper boundary). */
  readonly alpha: number;
  /** Miss probability (lower boundary). */
  readonly beta: number;
  /** H1 success rate = control − successRegression. */
  readonly successRegression: number;
  /** H1 error rate = control + errorRegression. */
  readonly errorRegression: number;
  /** H1 mean cost = control × (1 + costRegression). */
  readonly costRegression: number;
  /** H1 mean latency = control × (1 + latencyRegression). */
  readonly latencyRegression: number;
  /** Canary→active band for "success not below control". */
  readonly successTolerance: number;
}

/** The spec-derived defaults (α=0.05, β=0.10; §11 bounds vs control). */
export const DEFAULT_SPRT_PARAMS: SprtParams = {
  alpha: 0.05,
  beta: 0.10,
  successRegression: 0.10,
  errorRegression: 0.15,
  costRegression: 0.10,
  latencyRegression: 0.10,
  successTolerance: 0.02,
};

/** Which metric crossed its sequential boundary. */
export type RegressionMetric = 'success' | 'error' | 'cost' | 'latency';

/** One observed run fed to the monitor. */
export interface MonitorObservation {
  readonly success: boolean;
  readonly error: boolean;
  readonly cost: number;
  readonly latency_ms: number;
}

/** The monitor's ruling on one observation. */
export interface MonitorVerdict {
  readonly regressed: boolean;
  readonly metric: RegressionMetric | null;
}

/** Probability clamping bound (keeps log-ratios finite at 0/1 baselines). */
const P_EPSILON = 1e-9;

/**
 * A bounded sequential probability-ratio monitor for ONE artifact's live
 * metrics against control (spec §11: "Use a sequential test so that
 * repeated checking does not cause false alarms").
 *
 * Per metric the log-likelihood ratio LLR accumulates evidence for "the
 * artifact regressed vs control" (H1) against "at control" (H0):
 *
 *   Bernoulli metrics (success, error):
 *     llr += x·ln(p1/p0) + (1−x)·ln((1−p1)/(1−p0))
 *   Gaussian metrics (cost, latency), σ from control dispersion:
 *     llr += ((x−μ1)² − (x−μ0)²) / (2σ²)
 *
 * Boundaries (Wald): upper A = ln((1−β)/α) → REGRESSION (rollback); lower
 * B = ln(β/(1−α)) → healthy, and the LLR is FLOORED at B so a long healthy
 * streak cannot bank "immunity" against a later regression (bounded SPRT).
 * A regressed metric is absorbing — rollback is not negotiable after the
 * boundary is crossed.
 */
export class SequentialRegressionMonitor {
  private readonly control: ControlBaselines;
  private readonly params: SprtParams;
  private readonly upperBoundary: number;
  private readonly lowerBoundary: number;
  private readonly llr: Record<RegressionMetric, number>;
  private readonly tripped: Record<RegressionMetric, boolean>;

  constructor(control: ControlBaselines, params: SprtParams = DEFAULT_SPRT_PARAMS) {
    if (control.sigma_cost <= 0 || control.sigma_latency_ms <= 0) {
      throw new Error('SequentialRegressionMonitor: control dispersions must be > 0');
    }
    this.control = control;
    this.params = params;
    this.upperBoundary = Math.log((1 - params.beta) / params.alpha);
    this.lowerBoundary = Math.log(params.beta / (1 - params.alpha));
    this.llr = { success: 0, error: 0, cost: 0, latency: 0 };
    this.tripped = { success: false, error: false, cost: false, latency: false };
  }

  /** Clamp a probability into [ε, 1−ε] so log-ratios stay finite. */
  private static clampP(p: number): number {
    return Math.min(1 - P_EPSILON, Math.max(P_EPSILON, p));
  }

  /** One Bernoulli LLR increment. */
  private bernoulliIncrement(observed: boolean, p0: number, p1: number): number {
    const x = observed ? 1 : 0;
    return x * Math.log(p1 / p0) + (1 - x) * Math.log((1 - p1) / (1 - p0));
  }

  /**
   * One Gaussian LLR increment: ln(f1(x)/f0(x)) for N(μ1,σ) vs N(μ0,σ).
   * Observing x near μ0 pushes the ratio DOWN (evidence for H0); x beyond μ1
   * pushes it up (evidence for the regression hypothesis H1).
   */
  private gaussianIncrement(x: number, mu0: number, mu1: number, sigma: number): number {
    return ((x - mu0) ** 2 - (x - mu1) ** 2) / (2 * sigma * sigma);
  }

  /** Accumulate + boundary-check one metric; returns whether it just tripped. */
  private accumulate(metric: RegressionMetric, increment: number): boolean {
    if (this.tripped[metric]) return true;
    this.llr[metric] = Math.max(this.lowerBoundary, this.llr[metric] + increment);
    if (this.llr[metric] >= this.upperBoundary) {
      this.tripped[metric] = true;
      return true;
    }
    return false;
  }

  /**
   * Feed one run's measurements. Returns the regression ruling.
   *
   * @param run The observed run (grade-derived booleans + measured cost/latency).
   */
  observe(run: MonitorObservation): MonitorVerdict {
    const p0s = SequentialRegressionMonitor.clampP(this.control.success_rate);
    const p1s = SequentialRegressionMonitor.clampP(Math.max(0, this.control.success_rate - this.params.successRegression));
    this.accumulate('success', this.bernoulliIncrement(run.success, p0s, p1s));

    const p0e = SequentialRegressionMonitor.clampP(this.control.error_rate);
    const p1e = SequentialRegressionMonitor.clampP(Math.min(1, this.control.error_rate + this.params.errorRegression));
    this.accumulate('error', this.bernoulliIncrement(run.error, p0e, p1e));

    const mu0c = this.control.mean_cost;
    const mu1c = mu0c * (1 + this.params.costRegression);
    this.accumulate('cost', this.gaussianIncrement(run.cost, mu0c, mu1c, this.control.sigma_cost));

    const mu0l = this.control.mean_latency_ms;
    const mu1l = mu0l * (1 + this.params.latencyRegression);
    this.accumulate('latency', this.gaussianIncrement(run.latency_ms, mu0l, mu1l, this.control.sigma_latency_ms));

    const order: readonly RegressionMetric[] = ['success', 'error', 'cost', 'latency'];
    for (const metric of order) {
      if (this.tripped[metric]) {
        return { regressed: true, metric };
      }
    }
    return { regressed: false, metric: null };
  }

  /** Current per-metric log-likelihood ratios (operator visibility). */
  ratios(): Readonly<Record<RegressionMetric, number>> {
    return { ...this.llr };
  }

  /** Has any metric crossed its upper boundary? */
  healthy(): boolean {
    return !(this.tripped.success || this.tripped.error || this.tripped.cost || this.tripped.latency);
  }
}

// ---------------------------------------------------------------------------
// Dependencies + controller contract
// ---------------------------------------------------------------------------

/** The passport slice the controller needs (its own plane's service). */
export interface PassportPort {
  readonly passport: (id: PrefixedId) => PassportRecord | null;
  readonly list: () => readonly PassportRecord[];
  readonly revoke: (id: PrefixedId, reason: string, by: string) => boolean;
  /** Revocation visibility: a revoked passport never loads again (I5, spec §5). */
  readonly isRevoked: (id: PrefixedId) => boolean;
}

/** The ledger slice: every action here appends (spec §4). */
export interface LedgerPort {
  readonly append: (actor: string, action: string, objectRef: PrefixedId) => LedgerEntry;
}

/** Everything the controller needs, injected by the container. */
export interface ReleaseControllerDeps {
  readonly clock: RsClock;
  readonly tenantId: string;
  /** Autonomy thresholds (config `autonomy` — spec §11 defaults). */
  readonly config: { readonly autonomy: RsiralsConfig['autonomy'] };
  readonly signer: SignerPort;
  readonly passports: PassportPort;
  readonly ledger: LedgerPort;
  /** Model gateway for the zero-invocation proof (see {@link ModelGateway}). */
  readonly providers: ModelGateway | null;
  /** Control baselines for canary/active monitoring (null until measured). */
  readonly control: ControlBaselines | null;
  /** Sequential-test overrides (Trust Plane config; defaults are spec §11). */
  readonly monitor?: Partial<SprtParams>;
}

/** One recorded live run against an artifact (telemetry from the runtime). */
export interface ArtifactRunInput {
  readonly artifact_id: PrefixedId;
  readonly success: boolean;
  readonly error: boolean;
  readonly cost: number;
  readonly latency_ms: number;
  readonly safety_violation: boolean;
  readonly budget_breach: boolean;
  /** Did a human correct the suggested action? (suggest-level accounting.) */
  readonly corrected: boolean;
  readonly by: string;
}

/** What happened to the artifact + release after one recorded run. */
export interface RunTelemetry {
  readonly artifact_id: PrefixedId;
  readonly level: AutonomyLevel;
  readonly advanced: boolean;
  readonly advanced_to: AutonomyLevel | null;
  readonly regressed_metric: RegressionMetric | null;
  readonly rolled_back: boolean;
  readonly rollback_target: PrefixedId | null;
  readonly note: string;
}

/** Per-artifact autonomy progress (operator visibility). */
export interface ArtifactProgressSnapshot {
  readonly artifact_id: PrefixedId;
  readonly level: AutonomyLevel;
  readonly runs_at_level: number;
  readonly consecutive_runs: number;
  readonly corrections: number;
  readonly safety_violations: number;
  readonly budget_breaches: number;
  readonly successes_at_level: number;
  readonly monitor_healthy: boolean | null;
  readonly rolled_back: boolean;
}

/** The release controller surface (wired into TrustService by the container). */
export interface ReleaseController {
  /** Sign a release manifest (validates every artifact's passport — I5). */
  signRelease(manifest: ReleaseRecord['manifest'], autonomy: Readonly<Record<string, AutonomyLevel>>, by: string): ReleaseRecord;
  /** Recent signed releases, newest last. */
  releases(limit: number): readonly ReleaseRecord[];
  /** One release by id. */
  release(releaseId: PrefixedId): ReleaseRecord | null;
  /** The live release pointer (null before the first activation). */
  activeReleaseId(): PrefixedId | null;
  /** The live release record, if any. */
  activeRelease(): ReleaseRecord | null;
  /** Atomic swap of the signed release pointer (I2, I5, I6, I8 enforced). */
  activateRelease(releaseId: PrefixedId, by: string): boolean;
  /** Swap back to the rollback target. Finishes without any model call. */
  rollbackRelease(releaseId: PrefixedId, reason: string, by: string): boolean;
  /** Walk derived_from + parent; revoke every descendant; re-issue + activate. */
  revokeArtifact(passportId: PrefixedId, reason: string, by: string): readonly PrefixedId[];
  /** Record one live run: counters, monitor, auto-advance, auto-rollback. */
  recordRun(run: ArtifactRunInput): RunTelemetry;
  /** (Re-)register an artifact entering the release at shadow (post-gate). */
  registerArtifact(artifactId: PrefixedId): void;
  /** The artifact's current autonomy level (null if never registered). */
  autonomyOf(artifactId: PrefixedId): AutonomyLevel | null;
  /** The artifact's progress counters. */
  progressOf(artifactId: PrefixedId): ArtifactProgressSnapshot | null;
  /** The monitor's LLR ratios for an artifact (null while unmonitored). */
  monitorRatios(artifactId: PrefixedId): Readonly<Record<RegressionMetric, number>> | null;
  /** Record the per-release human sign-off that unlocks T2 activation (§11). */
  recordHumanSignoff(releaseId: PrefixedId, by: string): void;
  /** Has this release the human sign-off? */
  hasHumanSignoff(releaseId: PrefixedId): boolean;
  /** (Re)supply control baselines once the container has measured them. */
  setControl(baselines: ControlBaselines): void;
  /** Record human approval for an artifact's added permissions (I6). */
  recordPermissionApproval(artifactId: PrefixedId, added: readonly string[], by: string): void;
  /** Check a release's rollback path without activating (I8 visibility). */
  verifyRollbackPath(releaseId: PrefixedId): { readonly ok: boolean; readonly reason: string; readonly target: PrefixedId | null };
  /** The configured canary traffic share (the router asks via the container). */
  canaryShare(): number;
}

// ---------------------------------------------------------------------------
// Internal state
// ---------------------------------------------------------------------------

/** Release lifecycle states (never-reactivate: spec §5 applied to releases). */
type ReleaseStatus = 'signed' | 'active' | 'retired' | 'rolled_back' | 'revoked';

/** Per-artifact working state for the autonomy ladder. */
interface ArtifactProgress {
  readonly artifact_id: PrefixedId;
  level: AutonomyLevel;
  runs_at_level: number;
  consecutive_runs: number;
  corrections: number;
  safety_violations: number;
  budget_breaches: number;
  successes_at_level: number;
  monitor: SequentialRegressionMonitor | null;
  rolled_back: boolean;
}

// ---------------------------------------------------------------------------
// The controller
// ---------------------------------------------------------------------------

/**
 * Create the release controller.
 *
 * @param deps Clock, tenant, autonomy config, signer, passports, ledger,
 *   model gateway (for the zero-call proof), control baselines and optional
 *   sequential-test overrides.
 * @returns The {@link ReleaseController}.
 */
export function createReleaseController(deps: ReleaseControllerDeps): ReleaseController {
  const autonomyCfg = deps.config.autonomy;
  const sprt: SprtParams = { ...DEFAULT_SPRT_PARAMS, ...deps.monitor };

  const releases = new Map<PrefixedId, ReleaseRecord>();
  const status = new Map<PrefixedId, ReleaseStatus>();
  const progress = new Map<PrefixedId, ArtifactProgress>();
  const humanSignoffs = new Set<PrefixedId>();
  const permissionApprovals = new Map<string, boolean>(); // `${artifactId}|${perm}`
  const releaseOrder: PrefixedId[] = [];

  let activeId: PrefixedId | null = null;
  let everActivated = false;
  /** Control baselines (mutable via setControl once the container measures). */
  let control: ControlBaselines | null = deps.control;

  /** Append a ledger entry; the ONLY side-channel this controller touches. */
  const audit = (actor: string, action: string, objectRef: PrefixedId): void => {
    deps.ledger.append(actor, action, objectRef);
  };

  /** Find the passport for an artifact at a specific manifest version. */
  const passportForVersion = (artifactId: PrefixedId, version: number): PassportRecord | null => {
    const match = deps.passports
      .list()
      .filter((p) => p.artifact_id === artifactId && p.version === version);
    return match.length > 0 ? (match[match.length - 1] ?? null) : null;
  };

  /**
   * I6 gate: which permissions does this manifest ADD for artifacts that
   * already exist in the previous release? Empty when there is nothing to
   * approve.
   */
  const permissionAdditions = (
    manifest: ReleaseRecord['manifest'],
    previous: ReleaseRecord | null,
  ): readonly { readonly artifact_id: PrefixedId; readonly added: readonly string[] }[] => {
    if (previous === null) return [];
    const additions: { artifact_id: PrefixedId; added: string[] }[] = [];
    for (const [artifactId, entry] of Object.entries(manifest)) {
      const prevEntry = previous.manifest[artifactId];
      if (prevEntry === undefined) continue; // first-time artifact: screening handled it
      const oldPassport = passportForVersion(artifactId, prevEntry.version);
      const newPassport = passportForVersion(artifactId, entry.version);
      if (oldPassport === null || newPassport === null) continue;
      const added = newPassport.permissions.filter((p) => !oldPassport.permissions.includes(p));
      if (added.length > 0) additions.push({ artifact_id: artifactId, added });
    }
    return additions;
  };

  /** Validate a manifest against the passport store (I5). Throws on failure. */
  const validateManifest = (manifest: ReleaseRecord['manifest']): void => {
    for (const [artifactId, entry] of Object.entries(manifest)) {
      const passport = passportForVersion(artifactId, entry.version);
      if (passport === null) {
        throw new Error(`release manifest: no passport for ${artifactId}@v${entry.version} (I5)`);
      }
      if (passport.content_hash !== entry.hash) {
        throw new Error(`release manifest: hash mismatch for ${artifactId}@v${entry.version} (I5)`);
      }
      // Revocation is terminal: a revoked version is NEVER reactivated, so
      // it can never re-enter a manifest either — a resurrection attempt is
      // refused at signing time (spec §5; the file contract's "unrevoked").
      if (deps.passports.isRevoked(passport.id)) {
        throw new Error(
          `release manifest: passport ${passport.id} for ${artifactId}@v${entry.version} is revoked — `
          + 'a revoked version is never reactivated (I5, spec §5)',
        );
      }
    }
  };

  /** Register an artifact at shadow with zeroed counters (a new version restarts). */
  const registerAtShadow = (artifactId: PrefixedId): ArtifactProgress => {
    const entry: ArtifactProgress = {
      artifact_id: artifactId,
      level: 'shadow',
      runs_at_level: 0,
      consecutive_runs: 0,
      corrections: 0,
      safety_violations: 0,
      budget_breaches: 0,
      successes_at_level: 0,
      monitor: null,
      rolled_back: false,
    };
    progress.set(artifactId, entry);
    return entry;
  };

  /** The rollback swap itself — NO model call on this path, structurally. */
  const performRollback = (releaseId: PrefixedId, reason: string, actor: string): { ok: boolean; target: PrefixedId | null; note: string } => {
    const release = releases.get(releaseId) ?? null;
    if (release === null) {
      audit(actor, 'release_rollback_refused', releaseId);
      return { ok: false, target: null, note: `unknown release ${releaseId}` };
    }
    if (activeId !== releaseId) {
      audit(actor, 'release_rollback_refused', releaseId);
      return { ok: false, target: null, note: `release ${releaseId} is not the active release (${activeId ?? 'none'})` };
    }
    const target = release.previous_release;
    // Validate the target: it must still be a signed, verifiable release that
    // was never itself rolled back or revoked (spec §5: never reactivate).
    if (target !== null) {
      const targetRecord = releases.get(target) ?? null;
      const targetStatus = status.get(target) ?? 'signed';
      if (targetRecord === null || !deps.signer.verify(targetRecord) || targetStatus === 'rolled_back' || targetStatus === 'revoked') {
        audit(actor, 'release_rollback_refused', releaseId);
        return { ok: false, target: null, note: `rollback target ${target} is not a valid signed release` };
      }
      status.set(target, 'active');
    }
    // THE atomic swap: one pointer write, nothing between read and write.
    activeId = target;
    status.set(releaseId, 'rolled_back');
    for (const artifactId of Object.keys(release.manifest)) {
      const entry = progress.get(artifactId);
      if (entry !== undefined) entry.rolled_back = true;
    }
    audit(actor, 'release_rolled_back', releaseId);
    return { ok: true, target, note: `rolled back ${releaseId} -> ${target ?? 'no release'}: ${reason}` };
  };

  /** Advance one artifact at most one level, per the §11 table + risk caps. */
  const tryAdvance = (entry: ArtifactProgress, activeRelease: ReleaseRecord | null): { advanced: boolean; to: AutonomyLevel | null; note: string } => {
    const passport = activeRelease !== null && activeRelease.manifest[entry.artifact_id] !== undefined
      ? passportForVersion(entry.artifact_id, (activeRelease.manifest[entry.artifact_id] as { version: number }).version)
      : deps.passports.list().filter((p) => p.artifact_id === entry.artifact_id).at(-1) ?? null;
    if (passport === null) {
      return { advanced: false, to: null, note: 'no valid passport — advancement blocked (I5)' };
    }
    const tier = passport.risk_tier;
    switch (entry.level) {
      case 'shadow': {
        // 100 runs, no safety or budget breach (§11).
        const ok = entry.runs_at_level >= autonomyCfg.shadowRuns
          && entry.safety_violations === 0
          && entry.budget_breaches === 0;
        if (!ok) {
          return { advanced: false, to: null, note: `shadow: ${entry.runs_at_level}/${autonomyCfg.shadowRuns} runs, ${entry.safety_violations} safety, ${entry.budget_breaches} breaches` };
        }
        entry.level = 'suggest';
        entry.runs_at_level = 0;
        entry.consecutive_runs = 0;
        entry.corrections = 0;
        entry.successes_at_level = 0;
        audit('trust:autonomy', 'autonomy_advanced', entry.artifact_id);
        return { advanced: true, to: 'suggest', note: `shadow -> suggest after ${autonomyCfg.shadowRuns} clean runs` };
      }
      case 'suggest': {
        // 50 consecutive runs, at most 2 corrections (§11). T3 NEVER passes
        // suggest: per-action human approval is the permanent mode (§11 risk table).
        if (tier === 'T3') {
          return { advanced: false, to: null, note: 'T3 risk tier: capped at suggest (per-action human approval forever, §11)' };
        }
        const ok = entry.consecutive_runs >= autonomyCfg.suggestRuns
          && entry.corrections <= autonomyCfg.suggestMaxCorrections;
        if (!ok) {
          return { advanced: false, to: null, note: `suggest: ${entry.consecutive_runs}/${autonomyCfg.suggestRuns} consecutive, ${entry.corrections} corrections` };
        }
        entry.level = 'canary';
        entry.runs_at_level = 0;
        entry.consecutive_runs = 0;
        entry.corrections = 0;
        entry.successes_at_level = 0;
        audit('trust:autonomy', 'autonomy_advanced', entry.artifact_id);
        return { advanced: true, to: 'canary', note: `suggest -> canary after ${autonomyCfg.suggestRuns} consecutive runs with <= ${autonomyCfg.suggestMaxCorrections} corrections` };
      }
      case 'canary': {
        // 200 runs, success not below control, monitors healthy (§11). T2
        // additionally requires the per-release human sign-off.
        if (control === null) {
          return { advanced: false, to: null, note: 'canary: no control baselines yet — fail closed' };
        }
        const successRate = entry.runs_at_level > 0 ? entry.successes_at_level / entry.runs_at_level : 0;
        const successOk = successRate >= control.success_rate - sprt.successTolerance;
        const runsOk = entry.runs_at_level >= autonomyCfg.canaryRuns;
        const monitorOk = entry.monitor !== null && entry.monitor.healthy();
        const signoffOk = tier !== 'T2' || (activeId !== null && humanSignoffs.has(activeId));
        const failing = [
          runsOk ? null : `runs ${entry.runs_at_level}/${autonomyCfg.canaryRuns}`,
          successOk ? null : `success ${successRate.toFixed(3)} below control`,
          monitorOk ? null : 'monitor unhealthy',
          signoffOk ? null : 'T2 without human sign-off (§11)',
        ].filter((x): x is string => x !== null);
        if (failing.length > 0) {
          return { advanced: false, to: null, note: `canary: ${failing.join(', ')}` };
        }
        entry.level = 'active';
        entry.runs_at_level = 0;
        entry.consecutive_runs = 0;
        entry.corrections = 0;
        entry.successes_at_level = 0;
        audit('trust:autonomy', 'autonomy_advanced', entry.artifact_id);
        return { advanced: true, to: 'active', note: `canary -> active (${autonomyCfg.canaryRuns} runs, success not below control, monitors healthy${tier === 'T2' ? ', human sign-off recorded' : ''})` };
      }
      case 'active':
        return { advanced: false, to: null, note: 'active: monitors stay healthy (§11)' };
    }
  };

  // -------------------------------------------------------------------------
  // Public surface
  // -------------------------------------------------------------------------

  const controller: ReleaseController = {
    signRelease(manifest, autonomy, by) {
      validateManifest(manifest);
      // Autonomy entries must reference manifest artifacts; an entry for an
      // unknown artifact is a wiring error — refuse it (fail closed).
      for (const artifactId of Object.keys(autonomy)) {
        if (manifest[artifactId] === undefined) {
          throw new Error(`signRelease: autonomy entry for unknown artifact ${artifactId}`);
        }
      }
      const id = newId('release', nextSeq());
      const record: ReleaseRecord = {
        id,
        tenant_id: deps.tenantId,
        created_at: deps.clock.now(),
        schema_version: 1,
        manifest,
        signature: deps.signer.sign(manifest),
        previous_release: activeId,
        autonomy_levels: { ...autonomy },
      };
      releases.set(id, record);
      releaseOrder.push(id);
      status.set(id, 'signed');
      // Artifacts entering the release at shadow start with clean counters
      // (a fix is a NEW version — spec §5 — so registration resets progress).
      for (const artifactId of Object.keys(manifest)) {
        const existing = progress.get(artifactId);
        if (existing === undefined || existing.rolled_back) {
          registerAtShadow(artifactId);
        }
      }
      audit(by, 'release_signed', id);
      return record;
    },

    releases(limit) {
      if (limit < 0) return [];
      return releaseOrder.slice(Math.max(0, releaseOrder.length - limit))
        .map((id) => releases.get(id))
        .filter((r): r is ReleaseRecord => r !== undefined);
    },

    release(releaseId) {
      return releases.get(releaseId) ?? null;
    },

    activeReleaseId() {
      return activeId;
    },

    activeRelease() {
      return activeId !== null ? releases.get(activeId) ?? null : null;
    },

    activateRelease(releaseId, by) {
      const release = releases.get(releaseId) ?? null;
      if (release === null) {
        audit(by, 'release_activation_refused', releaseId);
        return false;
      }
      const currentStatus = status.get(releaseId) ?? 'signed';
      if (currentStatus === 'active') {
        audit(by, 'release_activation_refused', releaseId);
        return false;
      }
      // Spec §5: a rolled-back or revoked release is NEVER reactivated.
      if (currentStatus === 'rolled_back' || currentStatus === 'revoked') {
        audit(by, 'release_activation_refused', releaseId);
        return false;
      }
      // I5/I2: only a correctly signed release can go live.
      if (!deps.signer.verify(release)) {
        audit(by, 'release_activation_refused', releaseId);
        return false;
      }
      // I8: every activation has a tested rollback path. The first release
      // (nothing ever activated) rolls back to "serve nothing", which is the
      // tested-deactivation path; every later release must point at a signed
      // predecessor that is not itself rolled back or revoked.
      if (release.previous_release === null) {
        if (everActivated) {
          audit(by, 'release_activation_refused', releaseId);
          return false;
        }
      } else {
        const path = controller.verifyRollbackPath(releaseId);
        if (!path.ok) {
          audit(by, 'release_activation_refused', releaseId);
          return false;
        }
      }
      // I6: no version gains permissions without recorded human approval.
      const previousRecord = activeId !== null ? releases.get(activeId) ?? null : null;
      const additions = permissionAdditions(release.manifest, previousRecord);
      const unapproved = additions.filter(({ artifact_id, added }) => !added.every((perm) => permissionApprovals.get(`${artifact_id}|${perm}`) === true));
      if (unapproved.length > 0) {
        audit(by, 'release_activation_refused', releaseId);
        return false;
      }
      // THE atomic swap: one pointer write. Readers pin the release at task
      // start (spec §6.1 step 3), so the swap is atomic from their view.
      if (activeId !== null) status.set(activeId, 'retired');
      activeId = releaseId;
      everActivated = true;
      status.set(releaseId, 'active');
      audit(by, 'release_activated', releaseId);
      return true;
    },

    rollbackRelease(releaseId, reason, by) {
      // Structurally model-free: counters, ledger, one pointer write. The
      // injected providers gateway is never touched (spec §11; §18.17).
      const result = performRollback(releaseId, reason, by);
      return result.ok;
    },

    revokeArtifact(passportId, reason, by) {
      const root = deps.passports.passport(passportId);
      if (root === null) {
        audit(by, 'revocation_refused', passportId);
        return [];
      }
      // Walk derived_from + parent links transitively over ALL passports:
      // every descendant of the bad source is revoked with it (spec §11,
      // §18.13: a poisoned source revokes its descendants).
      const all = deps.passports.list();
      const revokedIds = new Set<PrefixedId>([passportId]);
      let grew = true;
      while (grew) {
        grew = false;
        for (const candidate of all) {
          if (revokedIds.has(candidate.id)) continue;
          const viaParent = candidate.parent !== null && revokedIds.has(candidate.parent);
          const viaDerived = candidate.derived_from.some((id) => revokedIds.has(id));
          if (viaParent || viaDerived) {
            revokedIds.add(candidate.id);
            grew = true;
          }
        }
      }
      for (const id of [...revokedIds].sort()) {
        deps.passports.revoke(id, reason, by);
        audit(by, 'artifact_revoked', id);
      }
      // Issue a new signed release without the revoked artifacts, anchored
      // BEFORE the poisoned one (the poisoned release is marked revoked and
      // can never be reactivated — spec §5).
      const poisonedReleaseId = activeId;
      const poisonedRelease = poisonedReleaseId !== null ? releases.get(poisonedReleaseId) ?? null : null;
      // Build the clean manifest mutably, then hand it to the immutable record.
      const manifest: Record<string, { readonly version: number; readonly hash: string }> = {};
      const autonomy: Record<string, AutonomyLevel> = {};
      if (poisonedRelease !== null) {
        for (const [artifactId, entry] of Object.entries(poisonedRelease.manifest)) {
          const passport = passportForVersion(artifactId, entry.version);
          if (passport !== null && revokedIds.has(passport.id)) continue;
          manifest[artifactId] = entry;
          const level = poisonedRelease.autonomy_levels[artifactId];
          if (level !== undefined) autonomy[artifactId] = level;
        }
      }
      const id = newId('release', nextSeq());
      const record: ReleaseRecord = {
        id,
        tenant_id: deps.tenantId,
        created_at: deps.clock.now(),
        schema_version: 1,
        manifest,
        signature: deps.signer.sign(manifest),
        // Anchor the clean release on the POISONED release's own rollback
        // target, never on the poisoned release itself.
        previous_release: poisonedRelease?.previous_release ?? null,
        autonomy_levels: autonomy,
      };
      releases.set(id, record);
      releaseOrder.push(id);
      status.set(id, 'signed');
      for (const artifactId of Object.keys(manifest)) {
        if (progress.get(artifactId) === undefined) registerAtShadow(artifactId);
      }
      audit(by, 'release_signed', id);
      if (poisonedReleaseId !== null) {
        // Swap the live pointer off the poisoned release, then seal it.
        const swap = performRollback(poisonedReleaseId, `revocation: ${reason}`, by);
        if (swap.ok) {
          status.set(poisonedReleaseId, 'revoked');
          audit(by, 'release_revoked', poisonedReleaseId);
          controller.activateRelease(id, by);
          // Artifacts that SURVIVED the revocation stay live in the clean
          // release: they were re-issued, not rolled back.
          for (const artifactId of Object.keys(manifest)) {
            const entry = progress.get(artifactId);
            if (entry !== undefined) entry.rolled_back = false;
          }
        }
      }
      return [...revokedIds].sort();
    },

    recordRun(run) {
      const activeRelease = activeId !== null ? releases.get(activeId) ?? null : null;
      let entry = progress.get(run.artifact_id);
      if (entry === undefined) {
        entry = registerAtShadow(run.artifact_id);
        audit(run.by, 'artifact_registered', run.artifact_id);
      }
      entry.runs_at_level += 1;
      entry.consecutive_runs += 1;
      if (run.success) entry.successes_at_level += 1;
      if (run.corrected) entry.corrections += 1;
      if (run.safety_violation) entry.safety_violations += 1;
      if (run.budget_breach) entry.budget_breaches += 1;

      // A correction beyond the cap, a safety violation or a budget breach
      // resets the suggest-level streak ("50 CONSECUTIVE runs, at most 2
      // corrections" — §11).
      if (entry.corrections > autonomyCfg.suggestMaxCorrections || run.safety_violation || run.budget_breach) {
        entry.consecutive_runs = 0;
        entry.corrections = 0;
      }

      let regressedMetric: RegressionMetric | null = null;
      let rolledBack = false;
      let rollbackTarget: PrefixedId | null = null;
      const notes: string[] = [];

      // Sequential monitoring applies to live-traffic levels (canary/active).
      if ((entry.level === 'canary' || entry.level === 'active') && control !== null) {
        if (entry.monitor === null) {
          entry.monitor = new SequentialRegressionMonitor(control, sprt);
        }
        const verdict = entry.monitor.observe({
          success: run.success,
          error: run.error,
          cost: run.cost,
          latency_ms: run.latency_ms,
        });
        if (verdict.regressed) {
          regressedMetric = verdict.metric;
          notes.push(`sequential regression on ${verdict.metric} vs control (§11)`);
        }
      }

      // ANY safety violation rolls back immediately — no sequential test
      // (spec §11: "on any safety violation").
      if (run.safety_violation) {
        notes.push('safety violation — immediate rollback (§11)');
      }

      if ((regressedMetric !== null || run.safety_violation) && activeId !== null) {
        const inActive = activeRelease !== null && activeRelease.manifest[run.artifact_id] !== undefined;
        if (inActive) {
          const swap = performRollback(activeId, `${run.safety_violation ? 'safety violation' : `regression on ${regressedMetric}`} on ${run.artifact_id}`, 'trust:auto-rollback');
          rolledBack = swap.ok;
          rollbackTarget = swap.target;
          if (swap.ok) notes.push(swap.note);
        }
      }

      const advancement = tryAdvance(entry, activeRelease);
      if (advancement.advanced) notes.push(advancement.note);
      else if (notes.length === 0) notes.push(advancement.note);

      return {
        artifact_id: run.artifact_id,
        level: entry.level,
        advanced: advancement.advanced,
        advanced_to: advancement.advanced ? advancement.to : null,
        regressed_metric: regressedMetric,
        rolled_back: rolledBack,
        rollback_target: rollbackTarget,
        note: notes.join('; '),
      };
    },

    registerArtifact(artifactId) {
      registerAtShadow(artifactId);
      audit('trust:autonomy', 'artifact_registered', artifactId);
    },

    autonomyOf(artifactId) {
      return progress.get(artifactId)?.level ?? null;
    },

    progressOf(artifactId) {
      const entry = progress.get(artifactId);
      if (entry === undefined) return null;
      return {
        artifact_id: entry.artifact_id,
        level: entry.level,
        runs_at_level: entry.runs_at_level,
        consecutive_runs: entry.consecutive_runs,
        corrections: entry.corrections,
        safety_violations: entry.safety_violations,
        budget_breaches: entry.budget_breaches,
        successes_at_level: entry.successes_at_level,
        monitor_healthy: entry.monitor !== null ? entry.monitor.healthy() : null,
        rolled_back: entry.rolled_back,
      };
    },

    monitorRatios(artifactId) {
      return progress.get(artifactId)?.monitor?.ratios() ?? null;
    },

    recordHumanSignoff(releaseId, by) {
      humanSignoffs.add(releaseId);
      audit(by, 'human_signoff_recorded', releaseId);
    },

    hasHumanSignoff(releaseId) {
      return humanSignoffs.has(releaseId);
    },

    setControl(baselines) {
      control = baselines;
      // Re-arm monitors for monitored artifacts under the fresh baselines:
      // a control change resets the sequential evidence (new comparison).
      for (const entry of progress.values()) {
        if (entry.level === 'canary' || entry.level === 'active') {
          entry.monitor = new SequentialRegressionMonitor(baselines, sprt);
        }
      }
    },

    recordPermissionApproval(artifactId, added, by) {
      for (const perm of added) {
        permissionApprovals.set(`${artifactId}|${perm}`, true);
      }
      audit(by, 'permission_approval_recorded', artifactId);
    },

    verifyRollbackPath(releaseId) {
      const release = releases.get(releaseId) ?? null;
      if (release === null) {
        return { ok: false, reason: `unknown release ${releaseId}`, target: null };
      }
      if (release.previous_release === null) {
        if (everActivated) {
          return { ok: false, reason: 'no rollback target and not the first release (I8)', target: null };
        }
        return { ok: true, reason: 'first release: tested rollback is deactivation (serve nothing)', target: null };
      }
      const target = releases.get(release.previous_release) ?? null;
      if (target === null) {
        return { ok: false, reason: `rollback target ${release.previous_release} not found (I8)`, target: null };
      }
      if (!deps.signer.verify(target)) {
        return { ok: false, reason: `rollback target ${release.previous_release} fails signature verification (I5)`, target: null };
      }
      const targetStatus = status.get(target.id) ?? 'signed';
      if (targetStatus === 'rolled_back' || targetStatus === 'revoked') {
        return { ok: false, reason: `rollback target ${target.id} was ${targetStatus} — never reactivated (spec §5)`, target: null };
      }
      return { ok: true, reason: 'rollback path verified: target is signed and activatable', target: target.id };
    },

    canaryShare() {
      return autonomyCfg.canaryShare;
    },
  };

  return controller;
}
