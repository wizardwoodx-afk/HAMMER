import {
  bestPlanFor,
  HORIZON_PROJECTORS,
  HORIZON_RELIABILITY_POLICIES,
  HORIZON_RUNWAY_STRATEGIES,
  HORIZON_WORKSTYLE_STRATEGIES,
  planWithStrategy,
  projectAll,
  criticalProjections,
  projectionDigest,
  reliabilityReview,
  RUNWAY_STRATEGY_COUNT,
  RUNWAY_REGISTRY,
  RELIABILITY_POLICY_COUNT,
  RELIABILITY_REGISTRY,
  PROJECTOR_COUNT,
  PROJECTOR_REGISTRY,
  scoreClass,
  openBreakers,
  strategiesForScale,
  WORKSTYLE_STRATEGY_COUNT,
  WORKSTYLE_REGISTRY,
} from './index';
import type {
  RunwayConstraints,
  WorkstyleCalendarBlock,
  WorkstyleWorkProfile,
} from './index';
import {
  AttemptOutcome,
  BreakerState,
  HorizonScale,
} from './types';
import type {
  AttemptOutcomeValue,
  AttemptRecord,
  HorizonDiagnostics,
  HorizonScaleValue,
  Projection,
  ReliabilityScore,
  RunwayItem,
  RunwayPlan,
  WorkstyleSlot,
} from './types';

/** Options for building the horizon engine. */
export interface HorizonEngineOptions {
  /** Clock override for deterministic verification. */
  readonly now?: () => number;
  /** Default runway strategy id. */
  readonly strategyId?: string;
  /** Breaker open threshold: consecutive failures before the breaker trips. */
  readonly failureThreshold?: number;
  /** Maximum journaled attempts kept in memory. */
  readonly maxAttempts?: number;
}

/** The report of one tick pipeline pass. */
export interface TickPipelineReport {
  readonly at: number;
  readonly stages: readonly { readonly stage: string; readonly actions: number; readonly detail: string }[];
  readonly criticalProjections: number;
  readonly openBreakers: number;
}

/** Serializable horizon state for snapshots. */
export interface HorizonState {
  readonly attempts: readonly AttemptRecord[];
  readonly plans: readonly RunwayPlan[];
  readonly lastRunwayAt: number;
  readonly lastProjectionAt: number;
}

const DEFAULT_MAX_ATTEMPTS = 5_000;
const DEFAULT_FAILURE_THRESHOLD = 4;

/**
 * The horizon engine. One instance per composition root.
 */
export class HorizonEngine {
  private readonly nowFn: () => number;
  private readonly failureThreshold: number;
  private readonly maxAttempts: number;
  private readonly attempts: AttemptRecord[] = [];
  private readonly plans: RunwayPlan[] = [];
  private strategyId: string;
  private lastRunwayAt = 0;
  private lastProjectionAt = 0;
  private attemptCounter = 0;

  constructor(options: HorizonEngineOptions = {}) {
    this.nowFn = options.now ?? (() => Date.now());
    this.strategyId = options.strategyId ?? HORIZON_RUNWAY_STRATEGIES[0]?.id ?? 'week-ladder';
    this.failureThreshold = options.failureThreshold ?? DEFAULT_FAILURE_THRESHOLD;
    this.maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  }

  // -------------------------------------------------------------------------
  // Runway planning
  // -------------------------------------------------------------------------

  /** Plan a runway at a scale; returns the plan with its warnings attached. */
  planRunway(scale: HorizonScaleValue, items: readonly RunwayItem[], constraints?: Partial<RunwayConstraints>): RunwayPlan | null {
    const now = this.nowFn();
    const full: RunwayConstraints = {
      now,
      horizonEnd: constraints?.horizonEnd ?? this.defaultHorizonEnd(scale, now),
      dailySpoons: constraints?.dailySpoons ?? 8,
      meetingLoadMinutes: constraints?.meetingLoadMinutes ?? 0,
    };
    const candidates = strategiesForScale(scale);
    const preferred = candidates.some((s) => s.id === this.strategyId) ? this.strategyId : candidates[0]?.id;
    const plan = preferred ? planWithStrategy(preferred, items, full, now) : null;
    if (!plan) {
      const fallback = bestPlanFor(items, full, now);
      if (fallback) this.plans.push(fallback);
      return fallback;
    }
    this.plans.push(plan);
    if (this.plans.length > 100) this.plans.shift();
    this.lastRunwayAt = now;
    return plan;
  }

  /** Compare strategies for one set of items: the leaderboard prose. */
  compareStrategies(items: readonly RunwayItem[], constraints?: Partial<RunwayConstraints>): string {
    const now = this.nowFn();
    const full: RunwayConstraints = {
      now,
      horizonEnd: constraints?.horizonEnd ?? this.defaultHorizonEnd(HorizonScale.Week, now),
      dailySpoons: constraints?.dailySpoons ?? 8,
      meetingLoadMinutes: constraints?.meetingLoadMinutes ?? 0,
    };
    return this.runwayLeaderboard(items, full);
  }

  /** Strategies that serve a scale. */
  strategiesFor(scale: HorizonScaleValue): readonly { id: string; name: string }[] {
    return strategiesForScale(scale).map((s) => ({ id: s.id, name: s.name }));
  }

  /** The most recent plan, if any. */
  latestPlan(): RunwayPlan | null {
    return this.plans.length === 0 ? null : this.plans[this.plans.length - 1]!;
  }

  // -------------------------------------------------------------------------
  // Reliability engineering
  // -------------------------------------------------------------------------

  /** Journal one attempt of a proactive action. */
  recordAttempt(actionClass: string, outcome: AttemptOutcomeValue, latencyMs: number, retries?: number, note?: string): AttemptRecord {
    const at = this.nowFn();
    this.attemptCounter += 1;
    const record: AttemptRecord = {
      id: `attempt-${at}-${this.attemptCounter}`,
      actionClass,
      at,
      outcome,
      latencyMs,
      retries: retries ?? 0,
      ...(note !== undefined ? { note } : {}),
    };
    this.attempts.push(record);
    if (this.attempts.length > this.maxAttempts) this.attempts.splice(0, this.attempts.length - this.maxAttempts);
    return record;
  }

  /** Reliability scorecards per action class. */
  reliability(): readonly ReliabilityScore[] {
    return this.reliabilityTable();
  }

  /** Action classes whose breaker is open — these must not be proposed. */
  blockedActionClasses(): readonly string[] {
    return openBreakers(this.attempts)
      .filter((b) => b.breaker === BreakerState.Open)
      .map((b) => b.actionClass);
  }

  /** Whether an action class may be attempted right now. */
  canAttempt(actionClass: string): { allowed: boolean; reason: string } {
    const score = scoreClass(actionClass, this.attempts);
    if (score.breaker === BreakerState.Open) {
      return { allowed: false, reason: `breaker open for '${actionClass}' after repeated failures` };
    }
    if (score.sampleSize >= 5 && score.successRate < 0.3) {
      return { allowed: false, reason: `success rate ${(score.successRate * 100).toFixed(0)}% below the propose floor` };
    }
    return { allowed: true, reason: `reliability ${(score.successRate * 100).toFixed(0)}% over ${score.sampleSize} attempt(s)` };
  }

  /** The reliability review prose for dashboards. */
  reliabilityReviewText(): string {
    return this.buildReliabilityReview(this.attempts);
  }

  // -------------------------------------------------------------------------
  // Projection
  // -------------------------------------------------------------------------

  /** Run every projector; findings sorted critical-first. */
  project(items?: readonly RunwayItem[], attempts?: readonly AttemptRecord[]): readonly Projection[] {
    const now = this.nowFn();
    const findings = projectAll(items ?? [], attempts ?? this.attempts, now);
    this.lastProjectionAt = now;
    return findings;
  }

  /** Critical projections only. */
  criticalFindings(items?: readonly RunwayItem[]): readonly Projection[] {
    return criticalProjections(items ?? [], this.attempts, this.nowFn());
  }

  /** One-paragraph projection digest. */
  projectionDigestText(items?: readonly RunwayItem[]): string {
    return projectionDigest(items ?? [], this.attempts, this.nowFn());
  }

  // -------------------------------------------------------------------------
  // Working-style scheduling
  // -------------------------------------------------------------------------

  /** Best workstyle slot for one item; null when nothing fits. */
  bestSlot(item: RunwayItem, calendar: readonly WorkstyleCalendarBlock[], workProfile: WorkstyleWorkProfile, dayStart: number): WorkstyleSlot | null {
    return this.planBestSlotFor(item, calendar, workProfile, dayStart);
  }

  // -------------------------------------------------------------------------
  // Tick pipeline (driven by the engine heartbeat)
  // -------------------------------------------------------------------------

  /** One pipeline pass: roll reliability, refresh projections, sweep plans. */
  tickPipeline(at: number, items?: readonly RunwayItem[]): TickPipelineReport {
    const stages: { stage: string; actions: number; detail: string }[] = [];
    const blocked = this.blockedActionClasses();
    stages.push({
      stage: 'reliability',
      actions: blocked.length,
      detail: blocked.length === 0 ? 'all breakers closed' : `breakers open: ${blocked.join(', ')}`,
    });
    const critical = this.criticalFindings(items);
    stages.push({
      stage: 'projection',
      actions: critical.length,
      detail: critical.length === 0 ? 'no critical projections' : `${critical.length} critical finding(s)`,
    });
    const stalePlans = this.plans.filter((p) => at - p.at > 3 * DAY_MS).length;
    if (stalePlans > 0) {
      for (let i = this.plans.length - 1; i >= 0; i--) {
        if (at - this.plans[i]!.at > 3 * DAY_MS) this.plans.splice(i, 1);
      }
    }
    stages.push({ stage: 'plan-sweep', actions: stalePlans, detail: `${stalePlans} stale plan(s) retired` });
    return {
      at,
      stages,
      criticalProjections: critical.length,
      openBreakers: blocked.length,
    };
  }

  /** Set the preferred runway strategy. */
  setStrategy(strategyId: string): boolean {
    if (!HORIZON_RUNWAY_STRATEGIES.some((s) => s.id === strategyId)) return false;
    this.strategyId = strategyId;
    return true;
  }

  /** The active strategy id. */
  currentStrategy(): string {
    return this.strategyId;
  }

  // -------------------------------------------------------------------------
  // Snapshot / restore / diagnostics
  // -------------------------------------------------------------------------

  /** Lossless snapshot of horizon state. */
  snapshot(): HorizonState {
    return {
      attempts: [...this.attempts],
      plans: [...this.plans],
      lastRunwayAt: this.lastRunwayAt,
      lastProjectionAt: this.lastProjectionAt,
    };
  }

  /** Restore from a snapshot produced by snapshot(). */
  restore(state: HorizonState): void {
    this.attempts.splice(0, this.attempts.length, ...state.attempts);
    this.plans.splice(0, this.plans.length, ...state.plans);
    this.lastRunwayAt = state.lastRunwayAt;
    this.lastProjectionAt = state.lastProjectionAt;
  }

  /** Diagnostics for dashboards. */
  diagnostics(): HorizonDiagnostics {
    return {
      attempts: this.attempts.length,
      breakersOpen: this.blockedActionClasses().length,
      plans: this.plans.length,
      projections: this.project().length,
      criticalProjections: this.criticalFindings().length,
      ladders: this.plans.filter((p) => p.ladder !== null).length,
    };
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  private defaultHorizonEnd(scale: HorizonScaleValue, now: number): number {
    switch (scale) {
      case HorizonScale.Today: return now + DAY_MS;
      case HorizonScale.Week: return now + 7 * DAY_MS;
      case HorizonScale.Month: return now + 30 * DAY_MS;
      case HorizonScale.Quarter: return now + 91 * DAY_MS;
      default: return now + 7 * DAY_MS;
    }
  }

  // Registry indirections kept as methods so the class surface stays stable
  // if the generated registries regenerate.
  private runwayLeaderboard(items: readonly RunwayItem[], constraints: RunwayConstraints): string {
    return runLeaderboard(items, constraints);
  }

  private reliabilityTable(): readonly ReliabilityScore[] {
    return allScores(this.attempts);
  }

  private buildReliabilityReview(records: readonly AttemptRecord[]): string {
    return reliabilityReview(records);
  }

  private planBestSlotFor(item: RunwayItem, calendar: readonly WorkstyleCalendarBlock[], workProfile: WorkstyleWorkProfile, dayStart: number): WorkstyleSlot | null {
    return bestSlotFor(item, calendar, workProfile, dayStart);
  }
}

const DAY_MS = 86_400_000;

// Late-bound registry helpers imported through the barrel to keep the
// import list flat.
import { runwayLeaderboard as runLeaderboard } from './runway/registry';
import { bestSlotFor } from './workstyle/registry';
import { healthTable } from './reliability/registry';

/** Scorecards per action class, derived from the health table. */
function allScores(records: readonly AttemptRecord[]): readonly ReliabilityScore[] {
  const byClass = new Map<string, AttemptRecord[]>();
  for (const record of records) {
    const list = byClass.get(record.actionClass) ?? [];
    list.push(record);
    byClass.set(record.actionClass, list);
  }
  return [...byClass.keys()].map((actionClass) => scoreClass(actionClass, byClass.get(actionClass) ?? []));
}

void healthTable;

export { AttemptOutcome, BreakerState, HorizonScale };
export type {
  AttemptOutcomeValue,
  AttemptRecord,
  HorizonDiagnostics,
  HorizonScaleValue,
  Projection,
  ReliabilityScore,
  RunwayItem,
  RunwayPlan,
  WorkstyleSlot,
};
