/**
 * SLO objectives, error budgets and the burn-rate alert state machine.
 *
 *   healthy --(all windows breach)--> arming --(holds armingMs)--> breaching
 *      ^                                 |                           |
 *      |     (condition clears)          |                           |
 *      +---------------------------------+      (holds breachMs or
 *                                                 budget exhausted)
 *                                                 v
 *                                             breached <--> acknowledged
 *
 * Recovery requires the calm condition to hold for several consecutive
 * ticks, while firing is fast. That asymmetry is the hysteresis that keeps
 * an alert from flapping around the threshold. Every transition is emitted
 * through an injected hook; time and storage are injected too.
 */

import type {
  Millis,
  SloAlertState,
  SloBurnAlertWindow,
  SloBurnWindowEvaluation,
  SloEvaluation,
  SloObjectiveDefinition,
  SloObjectiveDraft,
  SloStateRecord,
  SloTransition,
} from "./types";
import { SLO_ALERT_STATES } from "./types";
import { computeErrorBudget, evaluateMultiWindow, projectExhaustionMs } from "./burnrate";
import { DEFAULT_BURN_ALERTS, DEFAULT_SLO_WINDOW_MS } from "./config";

/** Validation result that carries a reason instead of throwing. */
export type SloValidation<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: string };

/** Port for objective definitions. */
export interface SloObjectiveStore {
  insertObjective(objective: SloObjectiveDefinition): void;
  getObjective(id: string): SloObjectiveDefinition | null;
  getObjectiveByName(name: string): SloObjectiveDefinition | null;
  listObjectives(): readonly SloObjectiveDefinition[];
}

/** Port for persisted alert state. */
export interface SloStateStore {
  getState(objectiveId: string): SloStateRecord | null;
  upsertState(state: SloStateRecord): void;
}

/** In-memory objective and state stores. */
export function createSloStores(): { objectives: SloObjectiveStore; states: SloStateStore } {
  const objectives = new Map<string, SloObjectiveDefinition>();
  const states = new Map<string, SloStateRecord>();
  return {
    objectives: {
      insertObjective(objective) {
        objectives.set(objective.id, objective);
      },
      getObjective(id) {
        return objectives.get(id) ?? null;
      },
      getObjectiveByName(name) {
        return [...objectives.values()].find((objective) => objective.name === name) ?? null;
      },
      listObjectives() {
        return [...objectives.values()];
      },
    },
    states: {
      getState(objectiveId) {
        return states.get(objectiveId) ?? null;
      },
      upsertState(state) {
        states.set(state.objectiveId, state);
      },
    },
  };
}

/** Counts returned by an objective's data source for one window. */
export interface WindowCounts {
  readonly totalEvents: number;
  readonly badEvents: number;
  readonly bucketCount: number;
}

/** Supplies event counts for an objective over a time window. */
export type SloDataSource = (
  objective: SloObjectiveDefinition,
  from: Millis,
  to: Millis,
) => WindowCounts;

/** Dependencies for the SLO engine. */
export interface SloEngineDeps {
  readonly now: () => Millis;
  readonly newObjectiveId: () => string;
  readonly objectiveStore: SloObjectiveStore;
  readonly stateStore: SloStateStore;
  readonly dataSource: SloDataSource;
  readonly onTransition?: (transition: SloTransition) => void;
  readonly config: {
    readonly armingMs: number;
    readonly breachMs: number;
    readonly recoveryMs: number;
    readonly ackTtlMs: number;
    readonly recoveryFactor: number;
    readonly tickMs: number;
  };
}

const EMPTY_COUNTS: WindowCounts = { totalEvents: 0, badEvents: 0, bucketCount: 0 };

/** Fill defaults and drop invalid burn windows. */
export function normalizeBurnAlerts(
  raw: readonly SloBurnAlertWindow[] | undefined,
): readonly SloBurnAlertWindow[] {
  const source = raw !== undefined && raw.length > 0 ? raw : DEFAULT_BURN_ALERTS;
  const valid = source.filter(
    (window) =>
      Number.isFinite(window.windowMs) &&
      window.windowMs > 0 &&
      Number.isFinite(window.factor) &&
      window.factor > 0,
  );
  return valid.slice(0, 4);
}

/** Validate an objective draft. */
export function validateObjectiveDraft(
  draft: SloObjectiveDraft,
  existingNames: readonly string[] = [],
): SloValidation<SloObjectiveDefinition> {
  const name = draft.name.trim();
  if (name.length === 0 || name.length > 120) {
    return { ok: false, error: "objective name must be 1-120 chars" };
  }
  if (!(["latency_ms", "threshold", "error_ratio"] as readonly string[]).includes(draft.kind)) {
    return { ok: false, error: `unknown objective kind "${draft.kind}"` };
  }
  if (draft.metric.name.trim().length === 0) {
    return { ok: false, error: "objective metric selector needs a metric name" };
  }
  const target = draft.target ?? 0.99;
  if (!Number.isFinite(target) || target < 0.01 || target > 1) {
    return { ok: false, error: "objective target must be in [0.01, 1]" };
  }
  const burnAlerts = normalizeBurnAlerts(draft.burnAlerts);
  if (burnAlerts.length === 0) {
    return { ok: false, error: "objective needs at least one burn-alert window" };
  }
  if (draft.kind === "error_ratio" && draft.totalMetric === undefined) {
    return { ok: false, error: "error_ratio objectives need a totalMetric denominator" };
  }
  if (existingNames.includes(name)) {
    return { ok: false, error: `objective name already exists: ${name}` };
  }
  const now = 0;
  return {
    ok: true,
    value: {
      id: "",
      name,
      kind: draft.kind,
      metric:
        draft.metric.labels === undefined
          ? { name: draft.metric.name.trim() }
          : { name: draft.metric.name.trim(), labels: draft.metric.labels },
      totalMetric: draft.totalMetric === undefined || draft.totalMetric === null ? null : { ...draft.totalMetric },
      threshold: draft.threshold ?? (draft.kind === "latency_ms" ? 500 : 0),
      comparison: draft.comparison ?? "gte",
      target,
      windowMs: draft.windowMs ?? DEFAULT_SLO_WINDOW_MS,
      burnAlerts,
      enabled: draft.enabled ?? true,
      createdAt: now,
      updatedAt: now,
    },
  };
}

/**
 * Advance one objective's alert state. Pure: the current record is read, a
 * verdict is applied and a new record plus any state change is returned.
 */
export function advanceAlertState(
  current: SloStateRecord,
  verdict: { multiWindowBreach: boolean; recovered: boolean },
  evaluation: SloEvaluation,
  config: {
    readonly armingMs: number;
    readonly breachMs: number;
    readonly recoveryMs: number;
    readonly ackTtlMs: number;
    readonly tickMs: number;
  },
  now: Millis,
): { state: SloStateRecord; transition: { from: SloAlertState; to: SloAlertState } | null } {
  const from = current.state;
  const ticksNeeded = Math.max(
    2,
    Math.ceil(config.recoveryMs / Math.max(1, config.tickMs)),
  );

  let to: SloAlertState = from;
  const breachTicks = current.breachTicks;
  let recoveryTicks = current.recoveryTicks;
  let mutedState = current.mutedState;
  let acknowledgedBy = current.acknowledgedBy;
  let acknowledgedAt = current.acknowledgedAt;
  let since = current.since;

  switch (from) {
    case "healthy":
      recoveryTicks = 0;
      if (verdict.multiWindowBreach) {
        to = "arming";
        since = now;
      }
      break;
    case "arming":
      if (!verdict.multiWindowBreach) {
        to = "healthy";
        since = now;
        recoveryTicks = 0;
      } else if (now - since >= config.armingMs) {
        to = "breaching";
        since = now;
      }
      break;
    case "breaching":
      if (verdict.recovered) {
        recoveryTicks += 1;
        if (recoveryTicks >= ticksNeeded) {
          to = "healthy";
          since = now;
          recoveryTicks = 0;
        }
      } else {
        recoveryTicks = 0;
        if (now - since >= config.breachMs || evaluation.errorBudgetExhausted) {
          to = "breached";
          since = now;
        }
      }
      break;
    case "breached":
      if (verdict.recovered) {
        recoveryTicks += 1;
        if (recoveryTicks >= ticksNeeded) {
          to = "healthy";
          since = now;
          recoveryTicks = 0;
        }
      } else {
        recoveryTicks = 0;
      }
      break;
    case "acknowledged": {
      const ackExpired = acknowledgedAt !== null && now - acknowledgedAt >= config.ackTtlMs;
      if (verdict.recovered && recoveryTicks + 1 >= ticksNeeded) {
        to = "healthy";
        since = now;
        recoveryTicks = 0;
        mutedState = null;
        acknowledgedBy = null;
        acknowledgedAt = null;
      } else if (ackExpired) {
        to = mutedState ?? "breaching";
        since = now;
        mutedState = null;
        acknowledgedBy = null;
        acknowledgedAt = null;
      } else if (verdict.recovered) {
        recoveryTicks += 1;
      } else {
        recoveryTicks = 0;
      }
      break;
    }
    default: {
      const exhaustive: never = from;
      void exhaustive;
    }
  }

  const state: SloStateRecord = {
    ...current,
    state: to,
    since,
    lastEvalAt: evaluation.at,
    lastEval: evaluation,
    breachTicks,
    recoveryTicks,
    mutedState,
    acknowledgedBy,
    acknowledgedAt,
  };
  return { state, transition: to !== from ? { from, to } : null };
}

/** A healthy initial state record for a new objective. */
export function initialSloState(objectiveId: string, now: Millis): SloStateRecord {
  return {
    objectiveId,
    state: "healthy",
    since: now,
    lastEvalAt: null,
    lastEval: null,
    breachTicks: 0,
    recoveryTicks: 0,
    mutedState: null,
    acknowledgedBy: null,
    acknowledgedAt: null,
  };
}

/** SLO engine over injected stores, clock and data source. */
export class SloEngine {
  private lastEvalAt: Millis | null = null;
  private evaluatedCount = 0;

  constructor(private readonly deps: SloEngineDeps) {}

  /** Define and persist an objective in state healthy. */
  define(draft: SloObjectiveDraft): SloValidation<SloObjectiveDefinition> {
    const names = this.deps.objectiveStore.listObjectives().map((objective) => objective.name);
    const validated = validateObjectiveDraft(draft, names);
    if (!validated.ok) return validated;
    const now = this.deps.now();
    const objective: SloObjectiveDefinition = {
      ...validated.value,
      id: this.deps.newObjectiveId(),
      createdAt: now,
      updatedAt: now,
    };
    this.deps.objectiveStore.insertObjective(objective);
    this.deps.stateStore.upsertState(initialSloState(objective.id, now));
    return { ok: true, value: objective };
  }

  /** Look up one objective by id. */
  get(objectiveId: string): SloObjectiveDefinition | null {
    return this.deps.objectiveStore.getObjective(objectiveId);
  }

  /** All objective definitions. */
  list(): readonly SloObjectiveDefinition[] {
    return this.deps.objectiveStore.listObjectives();
  }

  /** Current alert state of one objective. */
  stateOf(objectiveId: string): SloStateRecord | null {
    return this.deps.stateStore.getState(objectiveId);
  }

  /** Acknowledge a firing objective, muting escalation for the ack TTL. */
  acknowledge(objectiveId: string, by: string): SloValidation<SloStateRecord> {
    const objective = this.deps.objectiveStore.getObjective(objectiveId);
    if (objective === null) return { ok: false, error: "objective not found" };
    const state = this.deps.stateStore.getState(objectiveId);
    if (state === null) return { ok: false, error: "objective state not found" };
    if (state.state !== "breaching" && state.state !== "breached") {
      return { ok: false, error: `objective ${objective.name} is ${state.state} — nothing to acknowledge` };
    }
    const now = this.deps.now();
    const updated: SloStateRecord = {
      ...state,
      state: "acknowledged",
      since: now,
      mutedState: state.state,
      acknowledgedBy: by.trim().slice(0, 120) || "unknown",
      acknowledgedAt: now,
    };
    this.deps.stateStore.upsertState(updated);
    this.emit(objectiveId, state.state, "acknowledged", state.lastEval, now);
    return { ok: true, value: updated };
  }

  /**
   * Evaluate every enabled objective once and advance its state machine.
   * Returns the transitions fired during this pass.
   */
  evaluate(now: Millis): readonly { objectiveId: string; from: SloAlertState; to: SloAlertState }[] {
    const transitions: { objectiveId: string; from: SloAlertState; to: SloAlertState }[] = [];
    for (const objective of this.deps.objectiveStore.listObjectives()) {
      if (!objective.enabled) continue;
      const evaluation = this.evaluateObjective(objective, now);
      if (evaluation === null) continue;
      const current = this.deps.stateStore.getState(objective.id) ?? initialSloState(objective.id, now);
      const verdict = evaluateMultiWindow(
        objective.target,
        evaluation.burnWindows.map((window) => ({
          windowMs: window.windowMs,
          factor: window.factor,
          totalEvents: window.totalEvents,
          badEvents: window.badEvents,
        })),
        this.deps.config.recoveryFactor,
        evaluation.burnWindows.map((window) => window.bucketCount),
      );
      const advanced = advanceAlertState(current, verdict, evaluation, this.deps.config, now);
      this.deps.stateStore.upsertState(advanced.state);
      if (advanced.transition !== null) {
        this.emit(
          objective.id,
          advanced.transition.from,
          advanced.transition.to,
          evaluation,
          now,
        );
        transitions.push({ objectiveId: objective.id, ...advanced.transition });
      }
      this.evaluatedCount += 1;
    }
    this.lastEvalAt = now;
    return transitions;
  }

  /** Compute budget and per-window burn rates for one objective. */
  evaluateObjective(objective: SloObjectiveDefinition, now: Millis): SloEvaluation | null {
    const burnEvaluations: SloBurnWindowEvaluation[] = [];
    let sawData = false;

    for (const burnWindow of objective.burnAlerts) {
      const raw = this.deps.dataSource(objective, now - burnWindow.windowMs, now);
      sawData = sawData || raw.bucketCount > 0;
      const badFraction = raw.totalEvents > 0 ? raw.badEvents / raw.totalEvents : 0;
      const allowedFraction = 1 - objective.target;
      const burnRate = allowedFraction > 0 && raw.totalEvents > 0 ? badFraction / allowedFraction : 0;
      burnEvaluations.push({
        windowMs: burnWindow.windowMs,
        factor: burnWindow.factor,
        totalEvents: raw.totalEvents,
        badEvents: raw.badEvents,
        badFraction,
        burnRate,
        breached: raw.totalEvents > 0 && burnRate >= burnWindow.factor,
        bucketCount: raw.bucketCount,
      });
    }

    if (!sawData) return null;

    const budgetWindow = this.deps.dataSource(objective, now - objective.windowMs, now);
    const budget = computeErrorBudget({
      target: objective.target,
      totalEvents: budgetWindow.totalEvents,
      badEvents: budgetWindow.badEvents,
    });
    return {
      objectiveId: objective.id,
      at: now,
      totalEvents: budgetWindow.totalEvents,
      badEvents: budgetWindow.badEvents,
      budgetTotal: budget.budgetTotal,
      budgetUsed: budget.budgetUsed,
      budgetRemainingFraction: budget.remainingFraction,
      budgetConsumedFraction: budget.consumedFraction,
      burnWindows: burnEvaluations,
      errorBudgetExhausted: budget.exhausted,
    };
  }

  /** Time-to-exhaustion projection from the most recent evaluation. */
  exhaustionProjection(objectiveId: string): number | null {
    const state = this.deps.stateStore.getState(objectiveId);
    if (state === null || state.lastEval === null) return null;
    const fastest = [...state.lastEval.burnWindows].sort((a, b) => b.burnRate - a.burnRate)[0];
    if (fastest === undefined) return null;
    const objective = this.deps.objectiveStore.getObjective(objectiveId);
    if (objective === null) return null;
    return projectExhaustionMs(
      state.lastEval.budgetRemainingFraction,
      state.lastEval.budgetTotal,
      fastest.burnRate,
      objective.windowMs,
    );
  }

  /** Engine diagnostics. */
  stats(): {
    objectives: number;
    enabled: number;
    byState: Record<SloAlertState, number>;
    lastEvalAt: Millis | null;
    evaluatedCount: number;
  } {
    const byState: Record<SloAlertState, number> = {
      healthy: 0,
      arming: 0,
      acknowledged: 0,
      breaching: 0,
      breached: 0,
    };
    const objectives = this.deps.objectiveStore.listObjectives();
    for (const state of SLO_ALERT_STATES) byState[state] = 0;
    for (const objective of objectives) {
      const state = this.deps.stateStore.getState(objective.id);
      byState[state?.state ?? "healthy"] += 1;
    }
    return {
      objectives: objectives.length,
      enabled: objectives.filter((objective) => objective.enabled).length,
      byState,
      lastEvalAt: this.lastEvalAt,
      evaluatedCount: this.evaluatedCount,
    };
  }

  /** Emit a transition without letting a broken consumer break the engine. */
  private emit(
    objectiveId: string,
    fromState: SloAlertState,
    toState: SloAlertState,
    evaluation: SloEvaluation | null,
    at: Millis,
  ): void {
    if (this.deps.onTransition === undefined) return;
    try {
      this.deps.onTransition({
        objectiveId,
        fromState,
        toState,
        evaluation: evaluation ?? {
          objectiveId,
          at,
          totalEvents: 0,
          badEvents: 0,
          budgetTotal: 0,
          budgetUsed: 0,
          budgetRemainingFraction: 1,
          budgetConsumedFraction: 0,
          burnWindows: [],
          errorBudgetExhausted: false,
        },
        at,
      });
    } catch {
      // Consumer failure never blocks the state machine.
    }
  }
}

export { EMPTY_COUNTS };
