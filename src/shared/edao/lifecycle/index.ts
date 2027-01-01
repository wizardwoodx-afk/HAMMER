/**
 * lifecycle/index.ts — The lifecycle service (capability 5) + barrel.
 *
 * `LifecycleServiceImpl` owns every live `AgentInstance` the spawning
 * planes adopt: it walks them through the state machine
 * (`TransitionEngine`), answers touch/hibernate/awaken/drain calls,
 * runs the reaper's sweep plans, keeps the hibernation checkpoints and
 * the tombstones, and publishes the full lifecycle event vocabulary:
 *
 * - `agent.activated` / `agent.idle` / `agent.resumed` — the activity cycle
 * - `agent.hibernated` / `agent.awakened` / `agent.checkpoint_written` /
 *   `agent.restored` — hibernation
 * - `agent.draining_started` — graceful shutdown begins
 * - `agent.ttl_expired` — the reaper's lifetime signal, fired just before
 *   the terminal `agent.terminated`
 * - `agent.evicted` / `agent.failed` — the other two deaths
 * - `agent.tombstoned` / `agent.purged` — what survives the death
 *
 * Two clock timers keep time: the recurring `reaper:sweep` interval
 * timer (re-arms every sweep) and one `drain:<agentId>` one-shot per
 * draining agent whose `custom.drain_deadline` fire force-terminates
 * the drain. The service also subscribes to both custom events on the
 * bus so container-bridged tick delivery reaches the same handlers.
 *
 * Everything is deterministic: the injected `SwarmClock` is the only
 * time source, `nextSeq()` the only id source, and the injected seeded
 * `rng` stamps the reaper's owner tag so multi-instance sweeps stay
 * distinguishable in shared logs.
 */

import type {
  AgentCounters,
  AgentInstance,
  AgentSpec,
  Checkpoint,
  EventBusService,
  Iso8601,
  LifecycleEventRecord,
  LifecycleMetrics,
  LifecyclePolicy,
  LifecycleService,
  LifecycleState,
  PrefixedId,
  ReaperPolicy,
  ReaperSweepResult,
  SwarmClock,
  Tombstone,
} from '../types';
import { EdaoError } from '../types';
import type { ClockTimer } from '../core';
import { shortHash } from '../core';
import { TransitionEngine, actorFor, isLifecycleState, isNonTerminalState, isTerminalState } from './machine';
import { PolicyRegistry, policyKeyOf } from './policies';
import { CheckpointStore, hibernationStateOf } from './hibernation';
import { TombstoneStore, averageLivedMs } from './tombstones';
import type { ReaperSnapshot } from './reaper';
import {
  DEFAULT_REAPER_POLICY,
  computeSweepPlan,
  reaperSnapshotOf,
  validateReaperPolicy,
} from './reaper';

export {
  // machine
  LIFECYCLE_STATES,
  TERMINAL_STATES,
  NON_TERMINAL_STATES,
  LIFECYCLE_TRANSITIONS,
  LIFECYCLE_EDGE_COUNT,
  HISTORY_CAP,
  REFUSAL_CAP,
  TransitionEngine,
  isLifecycleState,
  isTerminalState,
  isNonTerminalState,
  isLegalTransition,
  legalTargets,
  canonicalReason,
  edgesFrom,
  edgesTo,
  canReach,
  shortestLegalPath,
  transitionEventName,
  TRANSITION_EVENT_NAMES,
  actorFor,
  describeRefusal,
  describeMachine,
} from './machine';
export type {
  TransitionRefusal,
  TransitionEventPayload,
  TransitionAttempt,
  TransitionOutcome,
  TransitionEngineDeps,
} from './machine';
export {
  // policies
  PRESET_POLICY_KEYS,
  DEFAULT_POLICY_KEY,
  LIFECYCLE_PRESET_POLICIES,
  MIN_DRAIN_GRACE_MS,
  MIN_TOMBSTONE_RETENTION_MS,
  PolicyRegistry,
  resolvePolicy,
  resolveOrDefault,
  policyKeyOf,
  validatePolicy,
  describePolicy,
  policyDurations,
  intersectPolicies,
} from './policies';
export type { PolicyError, PolicyValidation, PolicyRegistration, PolicyRegistryOptions } from './policies';
export {
  // extra preset family (presets-extra)
  EXTRA_POLICY_KEYS,
  extraPolicyKeys,
  EXTRA_LIFECYCLE_PRESETS,
  registerExtraLifecyclePolicies,
  extraPolicySummaries,
  renderExtraPolicyTable,
  reaperTimelineOf,
  describeReaperTimeline,
  recommendedSweepIntervalMs,
  reaperPolicyForExtras,
  MIN_RECOMMENDED_SWEEP_MS,
  MAX_RECOMMENDED_SWEEP_MS,
  EXTRA_POLICY_GUIDANCE,
  pickExtraPolicyFor,
  extraPolicyTableProblems,
  extraPolicyHandbook,
} from './presets-extra';
export type {
  ExtraPolicyRow,
  ReaperTimelineEntry,
  ExtraPolicyGuidance,
  ExtraPolicyProfile,
  ExtraPolicyPick,
  ExtraPolicyHandbookEntry,
} from './presets-extra';
export {
  // hibernation
  MAX_CHECKPOINTS_PER_AGENT,
  DEFAULT_CHECKPOINT_RETENTION_MS,
  CHECKPOINT_EVENT,
  CheckpointStore,
  hashOfState,
  stateMatchesHash,
  describeCheckpoint,
  describeAwakenOutcome,
  describeStateDiff,
  diffStates,
  mergeState,
  hibernationStateOf,
} from './hibernation';
export type { CheckpointWriteOptions, CheckpointWrittenPayload, AwakenOutcome, CheckpointStoreDeps, StateDiff } from './hibernation';
export {
  // tombstones
  TombstoneStore,
  describeTombstone,
  livedMsOf,
  averageLivedMs,
  groupByFinalState,
  groupByTemplate,
  groupByDeathDay,
  deathDayOf,
  longestLived,
  livedHistogram,
  fatalitySummary,
} from './tombstones';
export type {
  TombstoneInput,
  TombstoneFilters,
  TombstonePurgeReport,
  TombstoneStoreDeps,
  SwarmClockLike,
  LivedBucket,
} from './tombstones';
export {
  // reaper
  DEFAULT_REAPER_POLICY,
  validateReaperPolicy,
  PLANNED_ACTION_KINDS,
  reaperSnapshotOf,
  costScoreOf,
  classifyAgent,
  classifyFleet,
  fleetSummary,
  isTerminalAction,
  earliestDrainDeadlineMs,
  resolveSnapshotPolicy,
  evictionComparator,
  orderEvictionCandidates,
  computeSweepPlan,
  describeAction,
  describePlan,
  planCounts,
} from './reaper';
export type {
  ReaperSnapshot,
  SnapshotOptions,
  SweepContext,
  ReaperClassification,
  PlannedAction,
  PlannedActionKind,
  TombstoneView,
  SweepPlanInput,
  SweepPlan,
  SkippedCounts,
  CandidateCounts,
  ReaperPolicyError,
  ReaperPolicyValidation,
} from './reaper';

// ---------------------------------------------------------------------------
// Clock + dependency contracts
// ---------------------------------------------------------------------------

/**
 * A {@link SwarmClock} that can also register and clear timers — the
 * `SimSwarmClock` surface. Defined locally so the service contract does
 * not depend on the concrete simulation clock.
 */
export interface TimerCapableClock extends SwarmClock {
  setTimer(timer: Omit<ClockTimer, 'enabled'>): void;
  clearTimer(timerId: string): void;
}

/** The stable timer id of the recurring reaper sweep. */
export const REAPER_SWEEP_TIMER_ID = 'reaper:sweep';

/** Prefix of the per-agent drain deadline timers. */
export const DRAIN_TIMER_PREFIX = 'drain:';

/** Constructor dependencies of {@link LifecycleServiceImpl}. */
export interface LifecycleDeps {
  readonly clock: TimerCapableClock;
  readonly bus: EventBusService;
  /** Seeded RNG from the container (stamps the reaper's owner tag). */
  readonly rng: () => number;
  /** Reaper configuration; defaults to {@link DEFAULT_REAPER_POLICY}. */
  readonly reaperPolicy?: ReaperPolicy;
  /** Capacity probe consulted by every sweep's eviction planning. */
  readonly capacityConstrained?: () => boolean;
  /** Returns the children a dying agent leaves behind (orphan accounting). */
  readonly orphanBookkeeper?: (agentId: PrefixedId) => readonly PrefixedId[];
}

// ---------------------------------------------------------------------------
// Event payloads (public for tests + dashboards)
// ---------------------------------------------------------------------------

/** Payload of `agent.ttl_expired` (fired just before the terminal event). */
export interface TtlExpiredPayload {
  readonly agentId: PrefixedId;
  readonly displayName: string;
  readonly ageMs: number;
  readonly maxLifetimeMs: number;
  readonly policyKey: string;
  readonly at: Iso8601;
}

/** Payload of `agent.restored` (checkpoint verified at awakening). */
export interface RestoredPayload {
  readonly agentId: PrefixedId;
  readonly checkpointId: PrefixedId;
  readonly stateHash: string;
  readonly restoredAt: Iso8601;
  readonly keys: readonly string[];
}

/** Payload of `agent.purged` (one per newly purged tombstone). */
export interface PurgedPayload {
  readonly tombstoneId: PrefixedId;
  readonly agentId: PrefixedId;
  readonly purgedAt: Iso8601;
  readonly livedMs: number;
  readonly finalState: LifecycleState;
}

/** Payload of `custom.drain_deadline` timer fires. */
export interface DrainDeadlinePayload {
  readonly agentId: PrefixedId;
  readonly reason: string;
  readonly deadlineMs: number;
  readonly graceMs: number;
  readonly firedAt: Iso8601;
  readonly forced: boolean;
}

/** Payload of the recurring `custom.reaper_sweep` timer fires. */
export interface ReaperSweepPayload {
  readonly timerId: string;
  readonly sweptAt: Iso8601;
  readonly examined: number;
  readonly actions: number;
  readonly tombstonesPurged: number;
}

// ---------------------------------------------------------------------------
// Internal record
// ---------------------------------------------------------------------------

/** The mutable internal twin of an adopted `AgentInstance`. */
interface AgentRecord {
  readonly agentId: PrefixedId;
  readonly spec: AgentSpec;
  displayName: string;
  readonly createdAt: Iso8601;
  readonly ancestry: AgentInstance['ancestry'];
  budgetGrantId: PrefixedId | null;
  lifecycleState: LifecycleState;
  lastActiveAt: Iso8601;
  counters: AgentCounters;
  notes: string[];
}

/** Copy one record into an immutable public instance. */
function toInstance(record: AgentRecord): AgentInstance {
  return {
    agentId: record.agentId,
    spec: record.spec,
    displayName: record.displayName,
    createdAt: record.createdAt,
    ancestry: record.ancestry,
    budgetGrantId: record.budgetGrantId,
    lifecycleState: record.lifecycleState,
    lastActiveAt: record.lastActiveAt,
    counters: { ...record.counters },
    notes: [...record.notes],
  };
}

/**
 * Restore the typed counter record from an untyped checkpoint snapshot:
 * every known field taken from the snapshot when it is a finite
 * number, otherwise from the live fallback. Defensive by design — a
 * tampered snapshot can never inject a non-numeric counter.
 */
function restoreCounters(snapshot: Readonly<Record<string, number>>, fallback: AgentCounters): AgentCounters {
  const pick = (key: keyof AgentCounters): number => {
    const value = snapshot[key];
    return typeof value === 'number' && Number.isFinite(value) ? value : fallback[key];
  };
  return {
    runs: pick('runs'),
    steps: pick('steps'),
    toolCalls: pick('toolCalls'),
    tokensIn: pick('tokensIn'),
    tokensOut: pick('tokensOut'),
    costSpent: pick('costSpent'),
    childrenSpawned: pick('childrenSpawned'),
    checkpoints: pick('checkpoints'),
    errors: pick('errors'),
  };
}

/** Validate an untrusted drain-deadline payload at the bus boundary. */
function drainDeadlinePayloadOf(payload: unknown): { readonly agentId: PrefixedId; readonly reason: string } | null {
  if (payload === null || typeof payload !== 'object') return null;
  const raw = payload as Record<string, unknown>;
  if (typeof raw.agentId !== 'string' || raw.agentId.length === 0) return null;
  const reason = typeof raw.reason === 'string' && raw.reason.length > 0 ? raw.reason : 'drain';
  return { agentId: raw.agentId, reason };
}

// ---------------------------------------------------------------------------
// The service
// ---------------------------------------------------------------------------

/**
 * The lifecycle service: state machine host, reaper executor,
 * checkpoint and tombstone owner. Adopts instances the spawning planes
 * realize (idempotent by agent id), never creates them itself, and
 * publishes one bus event for every transition that matters.
 */
export class LifecycleServiceImpl implements LifecycleService {
  private readonly clock: TimerCapableClock;
  private readonly bus: EventBusService;
  private readonly rng: () => number;
  private readonly reaperConfig: ReaperPolicy;
  private readonly capacityConstrained: (() => boolean) | undefined;
  private readonly orphanBookkeeper: ((agentId: PrefixedId) => readonly PrefixedId[]) | undefined;
  private readonly reaperTag: string;

  private readonly engine: TransitionEngine;
  private readonly registry: PolicyRegistry;
  private readonly checkpointStore: CheckpointStore;
  private readonly tombstoneStore: TombstoneStore;

  /** agentId → adopted record. */
  private readonly records = new Map<PrefixedId, AgentRecord>();
  /** Adoption order (deterministic listing). */
  private readonly adoptionOrder: PrefixedId[] = [];
  /** Day-number (per the clock) each agent was born / died on. */
  private readonly bornDay = new Map<PrefixedId, number>();
  private readonly diedDay = new Map<PrefixedId, number>();
  /** Running drain deadlines (agentId → deadline + reason). */
  private readonly drainDeadlines = new Map<PrefixedId, { readonly deadlineMs: number; readonly reason: string }>();
  /** Bus subscription releases (drain deadline + reaper sweep bridges). */
  private readonly releases: (() => void)[] = [];

  /** Construct, validate the reaper policy, arm the sweep timer. */
  constructor(deps: LifecycleDeps) {
    this.clock = deps.clock;
    this.bus = deps.bus;
    this.rng = deps.rng;
    this.reaperConfig = deps.reaperPolicy ?? DEFAULT_REAPER_POLICY;
    this.capacityConstrained = deps.capacityConstrained;
    this.orphanBookkeeper = deps.orphanBookkeeper;

    const validation = validateReaperPolicy(this.reaperConfig);
    if (!validation.ok) {
      throw new EdaoError('EDAO_INVALID', `invalid reaper policy: ${validation.errors.map((e) => e.message).join('; ')}`, {
        errors: validation.errors.map((e) => e.field),
      });
    }

    this.reaperTag = `lifecycle-reaper-${shortHash(`reaper:${this.rng().toString(36)}`)}`;
    this.engine = new TransitionEngine({ clock: this.clock, bus: this.bus });
    this.registry = new PolicyRegistry();
    this.checkpointStore = new CheckpointStore({ clock: this.clock, bus: this.bus });
    this.tombstoneStore = new TombstoneStore({
      clock: this.clock,
      reporter: (report): void => {
        this.bus.publish<PurgedPayload>('agent.purged', {
          tombstoneId: report.tombstoneId,
          agentId: report.agentId,
          purgedAt: report.purgedAt,
          livedMs: report.livedMs,
          finalState: report.finalState,
        }, { actor: { kind: 'system' } });
      },
    });

    this.armSweepTimer();
    this.releases.push(this.bus.subscribe('custom.reaper_sweep', 'lifecycle-reaper', (): void => {
      // Container-bridged delivery of the sweep tick (the timer's own
      // payload closure already swept at fire time; a bridged manual
      // publish drives one sweep here).
      this.sweep();
    }));
    this.releases.push(this.bus.subscribe('custom.drain_deadline', 'lifecycle-drain', (event): void => {
      const parsed = drainDeadlinePayloadOf(event.payload);
      if (parsed === null) return;
      this.forceDrainDeadline(parsed.agentId, parsed.reason);
    }));
  }

  // -------------------------------------------------------------------------
  // Adoption + queries
  // -------------------------------------------------------------------------

  /** Adopt one instance (idempotent by agentId). The service never mints instances. */
  adopt(instance: AgentInstance): void {
    if (!isLifecycleState(instance.lifecycleState)) {
      throw new EdaoError('EDAO_INVALID', `cannot adopt ${instance.agentId}: '${instance.lifecycleState}' is not a lifecycle state`, {
        agentId: instance.agentId,
        lifecycleState: instance.lifecycleState,
      });
    }
    if (this.records.has(instance.agentId)) return;
    const record: AgentRecord = {
      agentId: instance.agentId,
      spec: instance.spec,
      displayName: instance.displayName,
      createdAt: instance.createdAt,
      ancestry: instance.ancestry,
      budgetGrantId: instance.budgetGrantId,
      lifecycleState: instance.lifecycleState,
      lastActiveAt: instance.lastActiveAt,
      counters: { ...instance.counters },
      notes: [...instance.notes],
    };
    this.records.set(instance.agentId, record);
    this.adoptionOrder.push(instance.agentId);
    this.bornDay.set(instance.agentId, this.clock.dayNumber());
  }

  /** One instance by id (copies; callers cannot mutate service state). */
  instance(agentId: PrefixedId): AgentInstance | null {
    const record = this.records.get(agentId);
    return record === undefined ? null : toInstance(record);
  }

  /** Every adopted instance in adoption order, optionally filtered by state. */
  instances(state?: LifecycleState): readonly AgentInstance[] {
    const all = this.adoptionOrder
      .map((agentId) => this.records.get(agentId))
      .filter((record): record is AgentRecord => record !== undefined);
    if (state === undefined) return all.map((record) => toInstance(record));
    return all.filter((record) => record.lifecycleState === state).map((record) => toInstance(record));
  }

  /** The audit trail of one agent (newest last, ring-capped at 500). */
  history(agentId: PrefixedId): readonly LifecycleEventRecord[] {
    return this.engine.historyOf(agentId);
  }

  /** The newest tombstones in death order. */
  tombstones(limit: number): readonly Tombstone[] {
    return this.tombstoneStore.recent(limit);
  }

  /** Every registered lifecycle policy, sorted by key. */
  policies(): readonly LifecyclePolicy[] {
    return this.registry.list();
  }

  /** Register a validated policy; duplicates and incoherent values throw. */
  registerPolicy(policy: LifecyclePolicy): void {
    const result = this.registry.register(policy);
    if (result.ok) return;
    if (result.code === 'duplicate') {
      throw new EdaoError('EDAO_CONFLICT', `lifecycle policy '${result.policyId}' is already registered`, {
        policyId: result.policyId,
      });
    }
    throw new EdaoError('EDAO_INVALID', `invalid lifecycle policy '${policy.policyId}': ${result.errors.map((e) => e.message).join('; ')}`, {
      policyId: policy.policyId,
      errors: result.errors.map((e) => `${e.field}:${e.code}`),
    });
  }

  // -------------------------------------------------------------------------
  // The machine
  // -------------------------------------------------------------------------

  /** Legal-edge predicate (pure table lookup). */
  canTransition(from: LifecycleState, to: LifecycleState): boolean {
    return this.engine.canTransition(from, to);
  }

  /**
   * Attempt one transition. Illegal edges and unknown agents return
   * null (the engine logs a structured refusal and publishes nothing);
   * terminal arrivals record the tombstone and fire `agent.tombstoned`.
   */
  transition(agentId: PrefixedId, to: LifecycleState, reason: string, by: LifecycleEventRecord['by']): AgentInstance | null {
    const record = this.records.get(agentId);
    if (record === undefined) return null;
    const applied = this.applyTransition(record, to, reason, by);
    return applied ? toInstance(record) : null;
  }

  /**
   * Touch: refresh the last-activity timestamp. An idle agent
   * auto-resumes to active (publishing `agent.resumed`); terminal
   * agents ignore the touch (their records are closed).
   */
  touch(agentId: PrefixedId): void {
    const record = this.records.get(agentId);
    if (record === undefined) {
      throw new EdaoError('EDAO_NOT_FOUND', `cannot touch unknown agent ${agentId}`, { agentId });
    }
    if (isTerminalState(record.lifecycleState)) return;
    record.lastActiveAt = this.clock.now();
    if (record.lifecycleState === 'idle') {
      this.applyTransition(record, 'active', 'activity', 'agent');
    }
  }

  // -------------------------------------------------------------------------
  // Hibernation
  // -------------------------------------------------------------------------

  /**
   * Hibernate an idle agent: write the checkpoint FIRST (publishing
   * `agent.checkpoint_written`), then transition to `hibernating`
   * (publishing `agent.hibernated`). Refuses agents that are not idle
   * and policies that are not awakenable (hibernating without the
   * possibility of waking is a one-way door the platform will not open).
   */
  hibernate(agentId: PrefixedId, reason: string): Checkpoint | null {
    const record = this.records.get(agentId);
    if (record === undefined) return null;
    return this.hibernateInternal(record, reason, 'operator');
  }

  /**
   * Awaken a hibernating agent: verify the newest checkpoint (a hash
   * mismatch refuses the restore and leaves the agent hibernating),
   * restore its state, publish `agent.restored`, then transition to
   * active (publishing `agent.awakened`).
   */
  awaken(agentId: PrefixedId): AgentInstance | null {
    const record = this.records.get(agentId);
    if (record === undefined) return null;
    if (record.lifecycleState !== 'hibernating') return null;
    const outcome = this.checkpointStore.awakenFrom(agentId);
    if (!outcome.ok) return null;
    record.counters = restoreCounters(outcome.counters, record.counters);
    record.lastActiveAt = this.clock.now();
    const restoredAt = this.clock.now();
    record.notes.push(`restored from checkpoint ${outcome.checkpoint.checkpointId} at ${restoredAt}`);
    this.bus.publish<RestoredPayload>('agent.restored', {
      agentId,
      checkpointId: outcome.checkpoint.checkpointId,
      stateHash: outcome.checkpoint.stateHash,
      restoredAt,
      keys: Object.keys(outcome.state).sort(),
    }, { actor: { kind: 'operator', operatorId: 'operator' } });
    const applied = this.applyTransition(record, 'active', 'awaken', 'operator');
    return applied ? toInstance(record) : null;
  }

  /** The newest checkpoint of one agent, or null when it never hibernated. */
  checkpointOf(agentId: PrefixedId): Checkpoint | null {
    return this.checkpointStore.latestOf(agentId);
  }

  // -------------------------------------------------------------------------
  // Drains
  // -------------------------------------------------------------------------

  /**
   * Start a graceful drain: transition to `draining` (publishing
   * `agent.draining_started`) and arm the one-shot `drain:<agentId>`
   * clock timer for the grace deadline. When the timer fires it
   * force-terminates the drain (publishing `agent.terminated`) — the
   * reaper also catches overdue drains as a belt-and-braces path.
   * Graces shorter than one second are rejected: that is a kill, not
   * a drain.
   */
  drain(agentId: PrefixedId, graceMs: number, reason: string): AgentInstance | null {
    if (!Number.isInteger(graceMs) || graceMs < 1_000) {
      throw new EdaoError('EDAO_INVALID', `drain grace must be an integer ≥ 1000ms (got ${graceMs})`, { graceMs });
    }
    const record = this.records.get(agentId);
    if (record === undefined) return null;
    if (record.lifecycleState === 'draining') return null; // the first drain stands
    if (isTerminalState(record.lifecycleState)) return null;
    const applied = this.applyTransition(record, 'draining', reason, 'operator');
    if (!applied) return null;
    const deadlineMs = this.clock.rawMs() + graceMs;
    this.drainDeadlines.set(agentId, { deadlineMs, reason });
    this.clock.setTimer({
      timerId: `${DRAIN_TIMER_PREFIX}${agentId}`,
      owner: 'lifecycle-drain',
      fireAtMs: deadlineMs,
      intervalMs: 0,
      eventName: 'custom.drain_deadline',
      payload: (): DrainDeadlinePayload => {
        const forced = this.forceDrainDeadline(agentId, reason);
        return {
          agentId,
          reason,
          deadlineMs,
          graceMs,
          firedAt: this.clock.now(),
          forced,
        };
      },
      tenantId: 'default',
    });
    return toInstance(record);
  }

  /** Force-terminate one overdue drain (idempotent; returns whether it fired). */
  private forceDrainDeadline(agentId: PrefixedId, reason: string): boolean {
    const record = this.records.get(agentId);
    if (record === undefined || record.lifecycleState !== 'draining') return false;
    return this.applyTransition(record, 'terminated', `drain_deadline:${reason}`, 'clock');
  }

  // -------------------------------------------------------------------------
  // The reaper
  // -------------------------------------------------------------------------

  /**
   * Run one reaper sweep: plan (pure) then apply. Idle transitions
   * publish `agent.idle`; TTL expiries publish `agent.ttl_expired`
   * followed by `agent.terminated`; overdue drains terminate; capacity
   * pressure evicts; idle agents past their hibernate threshold
   * checkpoint first and then hibernate; every terminal arrival records
   * the tombstone (`agent.tombstoned`) and overdue tombstones purge
   * (`agent.purged`). Fairness: at most `maxActionsPerSweep` actions
   * per sweep; the counters below count DISJOINT action kinds, so
   * `idled + hibernated + expired + evicted + terminated === actions.length`.
   */
  sweep(): ReaperSweepResult {
    const nowMs = this.clock.rawMs();
    const agents: ReaperSnapshot[] = [];
    for (const agentId of this.adoptionOrder) {
      const record = this.records.get(agentId);
      if (record === undefined || isTerminalState(record.lifecycleState)) continue;
      const snapshot = reaperSnapshotOf(toInstance(record), {
        drainDeadlineMs: this.drainDeadlines.get(agentId)?.deadlineMs ?? null,
      });
      if (snapshot !== null) agents.push(snapshot);
    }
    const plan = computeSweepPlan({
      context: {
        nowMs,
        policies: this.registry.list(),
        config: this.reaperConfig,
        capacityPressed: this.capacityConstrained?.() ?? false,
        depthOf: (agentId): number => this.records.get(agentId)?.ancestry.depth ?? 0,
      },
      agents,
      tombstones: this.tombstoneStore.list().map((tombstone) => ({
        tombstoneId: tombstone.tombstoneId,
        agentId: tombstone.agentId,
        diedAt: tombstone.diedAt,
        finalState: tombstone.finalState,
      })),
      tombstoneRetentionMs: this.registry.effectiveTombstoneRetentionMs(),
    });

    let idled = 0;
    let hibernated = 0;
    let expired = 0;
    let evicted = 0;
    let terminated = 0;
    const actions: PrefixedId[] = [];
    for (const action of plan.actions) {
      const record = this.records.get(action.agentId);
      if (record === undefined) continue;
      let applied = false;
      switch (action.kind) {
        case 'terminate_drained':
          applied = this.applyTransition(record, 'terminated', 'drain_deadline', 'reaper');
          if (applied) terminated += 1;
          break;
        case 'terminate_ttl': {
          this.bus.publish<TtlExpiredPayload>('agent.ttl_expired', {
            agentId: record.agentId,
            displayName: record.displayName,
            ageMs: nowMs - Date.parse(record.createdAt),
            maxLifetimeMs: this.registry.resolveOrDefault(record.spec.resolved.lifecyclePolicy).maxLifetimeMs,
            policyKey: action.policyKey,
            at: this.clock.now(),
          }, { actor: { kind: 'system' } });
          applied = this.applyTransition(record, 'terminated', 'ttl_expired', 'reaper');
          if (applied) expired += 1;
          break;
        }
        case 'idle':
          applied = this.applyTransition(record, 'idle', 'idle_timeout', 'reaper');
          if (applied) idled += 1;
          break;
        case 'evict':
          applied = this.applyTransition(record, 'evicted', 'capacity_eviction', 'reaper');
          if (applied) evicted += 1;
          break;
        case 'hibernate':
          applied = this.hibernateInternal(record, 'hibernate', 'reaper') !== null;
          if (applied) hibernated += 1;
          break;
      }
      if (applied) actions.push(action.agentId);
    }

    const tombstonesPurged = this.tombstoneStore.purgeOlderThan(plan.tombstoneCutoffMs);
    return {
      sweptAt: this.clock.now(),
      examined: plan.examined,
      idled,
      hibernated,
      expired,
      evicted,
      terminated,
      tombstonesPurged,
      actions,
    };
  }

  /** Arm (or re-arm) the recurring `reaper:sweep` timer. */
  private armSweepTimer(): void {
    this.clock.setTimer({
      timerId: REAPER_SWEEP_TIMER_ID,
      owner: this.reaperTag,
      fireAtMs: this.clock.rawMs() + this.reaperConfig.sweepIntervalMs,
      intervalMs: this.reaperConfig.sweepIntervalMs,
      eventName: 'custom.reaper_sweep',
      payload: (): ReaperSweepPayload => {
        const result = this.sweep();
        return {
          timerId: REAPER_SWEEP_TIMER_ID,
          sweptAt: result.sweptAt,
          examined: result.examined,
          actions: result.actions.length,
          tombstonesPurged: result.tombstonesPurged,
        };
      },
      tenantId: 'default',
    });
  }

  // -------------------------------------------------------------------------
  // Garbage collection + metrics
  // -------------------------------------------------------------------------

  /**
   * Collect expired hibernation checkpoints: every non-kept checkpoint
   * whose policy retention window has passed. Kept checkpoints (the
   * policy's `keepCheckpoint`) survive forever. Returns the number
   * purged.
   */
  collectGarbage(): number {
    return this.checkpointStore.collect(this.clock.rawMs());
  }

  /**
   * Aggregate lifecycle metrics: per-state counts over all eight legal
   * states, births and deaths on the clock's current day, the average
   * lived duration across every recorded death (purged tombstones
   * included), the hibernating population, the live tombstone count
   * and the oldest last-activity timestamp in the non-terminal pool.
   */
  metrics(): LifecycleMetrics {
    const byState: Record<LifecycleState, number> = {
      provisioning: 0,
      active: 0,
      idle: 0,
      hibernating: 0,
      draining: 0,
      terminated: 0,
      failed: 0,
      evicted: 0,
    };
    for (const record of this.records.values()) byState[record.lifecycleState] += 1;

    const today = this.clock.dayNumber();
    let bornToday = 0;
    for (const day of this.bornDay.values()) {
      if (day === today) bornToday += 1;
    }
    let diedToday = 0;
    for (const day of this.diedDay.values()) {
      if (day === today) diedToday += 1;
    }

    let oldestActiveMs: number | null = null;
    for (const record of this.records.values()) {
      if (!isNonTerminalState(record.lifecycleState)) continue;
      const activeMs = Date.parse(record.lastActiveAt);
      if (oldestActiveMs === null || activeMs < oldestActiveMs) oldestActiveMs = activeMs;
    }

    return {
      byState,
      bornToday,
      diedToday,
      averageLifetimeMs: averageLivedMs(this.tombstoneStore.list()),
      hibernatingCount: byState.hibernating,
      tombstoneCount: this.tombstoneStore.liveCount(),
      oldestActiveAt: oldestActiveMs === null ? null : new Date(oldestActiveMs).toISOString(),
    };
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  /** Apply one transition: machine first, then terminal side effects. */
  private applyTransition(record: AgentRecord, to: LifecycleState, reason: string, by: LifecycleEventRecord['by']): boolean {
    const outcome = this.engine.attempt({
      agentId: record.agentId,
      from: record.lifecycleState,
      to,
      reason,
      by,
      displayName: record.displayName,
      tenantId: 'default',
    });
    if (!outcome.ok) return false;
    record.lifecycleState = to;
    if (isTerminalState(to)) {
      this.diedDay.set(record.agentId, this.clock.dayNumber());
      this.drainDeadlines.delete(record.agentId);
      this.clock.clearTimer(`${DRAIN_TIMER_PREFIX}${record.agentId}`);
      this.recordTombstone(record, to, reason, by);
    }
    return true;
  }

  /** Record the tombstone for one terminal arrival and publish it. */
  private recordTombstone(record: AgentRecord, finalState: LifecycleState, reason: string, by: LifecycleEventRecord['by']): void {
    const orphanedChildren = this.orphanBookkeeper?.(record.agentId) ?? [];
    const tombstone = this.tombstoneStore.record({
      agentId: record.agentId,
      displayName: record.displayName,
      templateSlug: record.spec.templateSlug,
      rootId: record.ancestry.rootId,
      depth: record.ancestry.depth,
      finalState,
      reason,
      bornAt: record.createdAt,
      diedAt: this.clock.now(),
      counters: { ...record.counters },
      orphanedChildren,
    });
    this.bus.publish<Tombstone>('agent.tombstoned', tombstone, { actor: actorFor(by, record.agentId) });
  }

  /**
   * Shared hibernation path (API + reaper): policy lookup, checkpoint
   * write, counter bump, then the idle → hibernating transition. The
   * checkpoint is ALWAYS written before the transition so a crash mid-
   * hibernate leaves a restorable snapshot, never a hollow agent.
   */
  private hibernateInternal(record: AgentRecord, reason: string, by: LifecycleEventRecord['by']): Checkpoint | null {
    if (record.lifecycleState !== 'idle') return null;
    const policy = this.registry.resolveOrDefault(record.spec.resolved.lifecyclePolicy);
    if (!policy.awakenable) return null;
    const hibernatedAt = this.clock.now();
    const state = hibernationStateOf({
      displayName: record.displayName,
      templateSlug: record.spec.templateSlug,
      rootId: record.ancestry.rootId,
      depth: record.ancestry.depth,
      bornAt: record.createdAt,
      lastActiveAt: record.lastActiveAt,
      hibernatedAt,
      reason,
    });
    // Bump the checkpoint counter BEFORE the write so the snapshot
    // records "this is my Nth checkpoint" (awakening restores it).
    record.counters = { ...record.counters, checkpoints: record.counters.checkpoints + 1 };
    const checkpoint = this.checkpointStore.write(record.agentId, state, { ...record.counters }, {
      keep: policy.keepCheckpoint,
      retentionMs: policy.tombstoneRetentionMs,
    });
    const applied = this.applyTransition(record, 'hibernating', reason, by);
    if (!applied) return null;
    return checkpoint;
  }

  /** Release the bus subscriptions + sweep timer (tests + teardown). */
  dispose(): void {
    for (const release of this.releases) release();
    this.releases.length = 0;
    this.clock.clearTimer(REAPER_SWEEP_TIMER_ID);
  }
}

/** Build the lifecycle service over injected clock, bus, rng and probes. */
export function createLifecycleService(deps: LifecycleDeps): LifecycleService {
  return new LifecycleServiceImpl(deps);
}
