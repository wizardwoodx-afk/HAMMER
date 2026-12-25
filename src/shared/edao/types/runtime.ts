/**
 * shared/types/runtime.ts — The service contract layer.
 *
 * Every module implements one of these interfaces; the container wires the
 * implementations together with constructor injection. Modules NEVER import
 * each other's internals — only these interfaces. If a signature here
 * cannot work for your module, STOP and report; do not diverge.
 */

import type { PrefixedId } from './ids';
import type {
  AgentEvent, AgentEventName, BusHealth, DeadLetterRecord, DeliveryPolicy,
  EventPriority, EventSubscription, Iso8601,
} from './event';
import type {
  AgentInstance, AgentSpec, AgentTemplate, CompileResult, LlmProviderKind,
  TemplateOverride, TemplateRegistryEntry,
} from './agent';
import type { DecompositionPlan, DecompositionResult, Task, TaskState } from './task';
import type {
  RecursionPolicy, SpawnDecision, SpawnEdge, SpawnGrant, SpawnMission, SpawnRequest,
} from './spawn';
import type {
  Checkpoint, LifecycleEventRecord, LifecycleMetrics, LifecyclePolicy,
  LifecycleState, ReaperSweepResult, Tombstone,
} from './lifecycle';
import type {
  BudgetGrant, BudgetLedgerEntry, BudgetOverview, BudgetCeilings, ChargeResult,
} from './budget';
import type {
  SandboxPolicy, ToolApprovalTicket, ToolCallRequest, ToolResult, ToolSpec,
} from './tool';
import type { LlmRequest, LlmResponse, ProviderStatus, RunOutcome, RunRequest } from './llm';
import type { TriggerFire, TriggerKind, TriggerMatch, TriggerRender, TriggerRule, TriggerStats, FirePolicy } from './trigger';

// ---------------------------------------------------------------------------
// Clock
// ---------------------------------------------------------------------------

/** The platform clock (sim clock in tests/demos, wall in prod). */
export interface SwarmClock {
  now(): Iso8601;
  rawMs(): number;
  dayNumber(): number;
  advanceMinutes(minutes: number): void;
  advanceMs(ms: number): void;
  minutesSince(iso: Iso8601): number;
  msSince(iso: Iso8601): number;
  clockTime(): string;
  /** Fire registered timers whose deadline passed (cron + reaper + drains). */
  tick(): readonly AgentEvent[];
}

// ---------------------------------------------------------------------------
// Event bus
// ---------------------------------------------------------------------------

/** Publishes and delivers events; journals for replay. */
export interface EventBusService {
  publish<P>(name: AgentEventName, payload: P, options?: PublishOptions): AgentEvent<P>;
  subscribe(pattern: AgentEventName | string, subscriber: string, handler: (event: AgentEvent) => void, options?: SubscribeOptions): () => void;
  replay(fromSeq: number, pattern: string, limit: number): readonly AgentEvent[];
  recent(limit: number, pattern?: string): readonly AgentEvent[];
  health(): BusHealth;
  subscriptions(): readonly EventSubscription[];
  deadLetters(limit: number): readonly DeadLetterRecord[];
  inspectDeadLetter(deadLetterId: PrefixedId, requeue: boolean, operatorId: string): DeadLetterRecord | null;
  journalSnapshot(): readonly AgentEvent[];
  restoreJournal(events: readonly AgentEvent[]): void;
  clear(): void;
}

/** Options for {@link EventBusService.publish}. */
export interface PublishOptions {
  readonly actor?: AgentEvent['actor'];
  readonly correlationId?: PrefixedId | null;
  readonly causedBy?: readonly PrefixedId[];
  readonly priority?: EventPriority;
  readonly tenantId?: string;
}

/** Options for {@link EventBusService.subscribe}. */
export interface SubscribeOptions {
  readonly tenantId?: string | null;
  readonly maxInFlight?: number;
  readonly delivery?: Partial<DeliveryPolicy>;
}

// ---------------------------------------------------------------------------
// Templates (capability 1)
// ---------------------------------------------------------------------------

/** Registers, versions, validates and compiles agent templates. */
export interface TemplateRegistryService {
  register(template: Omit<AgentTemplate, 'templateId' | 'createdAt'>): AgentTemplate;
  registerVersion(slug: string, template: Omit<AgentTemplate, 'templateId' | 'createdAt' | 'slug'>): AgentTemplate;
  bySlug(slug: string, version?: number): AgentTemplate | null;
  byId(templateId: PrefixedId): AgentTemplate | null;
  list(): readonly TemplateRegistryEntry[];
  search(query: string, tags?: readonly string[]): readonly TemplateRegistryEntry[];
  deprecate(slug: string, note: string): boolean;
  compile(slug: string, overrides?: readonly TemplateOverride[], promptVars?: Readonly<Record<string, string>>): CompileResult;
  noteInstantiation(slug: string): void;
}

// ---------------------------------------------------------------------------
// Tasks + decomposition (capability 2 substrate)
// ---------------------------------------------------------------------------

/** Task intake, state machine and decomposition orchestration. */
export interface TaskService {
  submit(input: TaskSubmitInput): Task;
  get(taskId: PrefixedId): Task | null;
  list(state?: TaskState, limit?: number): readonly Task[];
  decompose(taskId: PrefixedId): DecompositionResult;
  staffPlan(taskId: PrefixedId, planId: PrefixedId): readonly PrefixedId[];
  cancel(taskId: PrefixedId, reason: string): Task | null;
}

/** Input for task submission. */
export interface TaskSubmitInput {
  readonly title: string;
  readonly brief: string;
  readonly priority?: 'P0' | 'P1' | 'P2' | 'P3';
  readonly submittedBy?: string;
  readonly tenantId?: string;
  readonly constraints?: Partial<Task['constraints']>;
}

// ---------------------------------------------------------------------------
// Spawner (capabilities 2 + 4)
// ---------------------------------------------------------------------------

/** Turns spawn requests into live agents via the recursion guard. */
export interface SpawnerService {
  decide(request: SpawnRequest): SpawnDecision;
  realize(grant: SpawnGrant): AgentInstance;
  spawn(request: SpawnRequest): SpawnDecision & { readonly instance: AgentInstance | null };
  createRoot(spec: AgentSpec, mission: SpawnMission, createdBy: string): AgentInstance;
  edges(): readonly SpawnEdge[];
  childrenOf(agentId: PrefixedId): readonly PrefixedId[];
  ancestorsOf(agentId: PrefixedId): readonly PrefixedId[];
  subtreeOf(rootId: PrefixedId): readonly PrefixedId[];
  rootOf(agentId: PrefixedId): PrefixedId | null;
  policy(): RecursionPolicy;
  setPolicy(policy: RecursionPolicy, operatorId: string): void;
  stats(): SpawnerStats;
}

/** Spawner bookkeeping. */
export interface SpawnerStats {
  readonly totalRequests: number;
  readonly granted: number;
  readonly denied: number;
  readonly activeAgents: number;
  readonly roots: number;
  readonly maxDepthObserved: number;
  readonly denialsByReason: Readonly<Record<string, number>>;
}

// ---------------------------------------------------------------------------
// Triggers (capability 3)
// ---------------------------------------------------------------------------

/** Rule registry + matching + firing pipeline. */
export interface TriggerService {
  register(rule: Omit<TriggerRuleInput, 'triggerId' | 'createdAt' | 'stats'>): TriggerRule;
  update(triggerId: PrefixedId, patch: TriggerRulePatch): TriggerRule | null;
  remove(triggerId: PrefixedId): boolean;
  list(): readonly TriggerRule[];
  fires(limit: number, triggerId?: PrefixedId): readonly TriggerFire[];
  ingressWebhook(endpointSlug: string, payload: Readonly<Record<string, unknown>>, secret: string | null): { accepted: boolean; matchedTriggers: readonly PrefixedId[]; reason: string | null };
  onClockTick(): readonly TriggerFire[];
  onEvent(event: AgentEvent): readonly TriggerFire[];
  stats(): readonly (TriggerRule & { readonly stats: TriggerStats })[];
}

/** Input for trigger registration. */
export interface TriggerRuleInput {
  readonly name: string;
  readonly description: string;
  readonly enabled: boolean;
  readonly kind: TriggerKind;
  readonly match: TriggerMatch;
  readonly condition: string;
  readonly render: TriggerRender;
  readonly firePolicy: FirePolicy;
  readonly tenantId: string;
  readonly createdBy: string;
}

/** Patchable fields for trigger updates. */
export interface TriggerRulePatch {
  readonly enabled?: boolean;
  readonly condition?: string;
  readonly firePolicy?: Partial<FirePolicy>;
  readonly render?: Partial<TriggerRender>;
}

// ---------------------------------------------------------------------------
// Lifecycle (capability 5)
// ---------------------------------------------------------------------------

/** Owns the agent lifecycle state machine, reaper and tombstones. */
export interface LifecycleService {
  canTransition(from: LifecycleState, to: LifecycleState): boolean;
  transition(agentId: PrefixedId, to: LifecycleState, reason: string, by: LifecycleEventRecord['by']): AgentInstance | null;
  touch(agentId: PrefixedId): void;
  hibernate(agentId: PrefixedId, reason: string): Checkpoint | null;
  awaken(agentId: PrefixedId): AgentInstance | null;
  checkpointOf(agentId: PrefixedId): Checkpoint | null;
  sweep(): ReaperSweepResult;
  drain(agentId: PrefixedId, graceMs: number, reason: string): AgentInstance | null;
  instances(state?: LifecycleState): readonly AgentInstance[];
  instance(agentId: PrefixedId): AgentInstance | null;
  history(agentId: PrefixedId): readonly LifecycleEventRecord[];
  tombstones(limit: number): readonly Tombstone[];
  policies(): readonly LifecyclePolicy[];
  metrics(): LifecycleMetrics;
  registerPolicy(policy: LifecyclePolicy): void;
  adopt(instance: AgentInstance): void;
  collectGarbage(): number;
}

// ---------------------------------------------------------------------------
// Budgets
// ---------------------------------------------------------------------------

/** Grants, charges, inheritance and release. */
export interface BudgetService {
  issueRoot(agentId: PrefixedId, tokenBudget: number, costBudget: number): BudgetGrant;
  issueChild(childAgentId: PrefixedId, parentAgentId: PrefixedId, share: number): BudgetGrant | null;
  charge(agentId: PrefixedId, kind: 'token_in' | 'token_out' | 'cost', amount: number, reason: string, refId?: PrefixedId | null): ChargeResult;
  release(agentId: PrefixedId, reason: string): void;
  grantOf(agentId: PrefixedId): BudgetGrant | null;
  ledger(limit: number, agentId?: PrefixedId): readonly BudgetLedgerEntry[];
  overview(): BudgetOverview;
  ceilings(): BudgetCeilings;
  setCeilings(ceilings: BudgetCeilings, operatorId: string): void;
}

// ---------------------------------------------------------------------------
// Tool gateway
// ---------------------------------------------------------------------------

/** Registry, validation, sandboxing, approvals. */
export interface ToolGatewayService {
  register(spec: ToolSpec): void;
  list(): readonly ToolSpec[];
  call(request: ToolCallRequest): Promise<ToolResult> | ToolResult;
  results(agentId: PrefixedId, runId?: PrefixedId, limit?: number): readonly ToolResult[];
  requestApproval(call: ToolCallRequest): ToolApprovalTicket;
  decideApproval(ticketId: PrefixedId, decision: 'approved' | 'rejected', operatorId: string): ToolApprovalTicket | null;
  pendingApprovals(): readonly ToolApprovalTicket[];
  sandboxPolicy(): SandboxPolicy;
  setSandboxPolicy(policy: SandboxPolicy, operatorId: string): void;
}

// ---------------------------------------------------------------------------
// Kernel (agent runs)
// ---------------------------------------------------------------------------

/** The agent run loop: prompt → provider → tools → events. */
export interface KernelService {
  run(agentId: PrefixedId, request: RunRequest): RunOutcome;
  providers(): readonly ProviderStatus[];
  active(): { readonly kind: LlmProviderKind; readonly model: string };
  refreshProviders(): readonly ProviderStatus[];
}

// ---------------------------------------------------------------------------
// Orchestrator
// ---------------------------------------------------------------------------

/** Priority queues, workers and leases. */
export interface OrchestratorService {
  enqueue(agentId: PrefixedId, request: RunRequest, priority?: 'P0' | 'P1' | 'P2' | 'P3'): { readonly queued: boolean; readonly aheadOf: number; readonly reason: string | null };
  dequeue(max: number): readonly QueuedWork[];
  pump(maxWorkers: number): number;
  queueDepth(): Readonly<Record<'P0' | 'P1' | 'P2' | 'P3', number>>;
  workers(): readonly WorkerStatus[];
  stats(): OrchestratorStats;
  pauseQueue(operatorId: string): void;
  resumeQueue(operatorId: string): void;
}

/** One queued run. */
export interface QueuedWork {
  readonly agentId: PrefixedId;
  readonly request: RunRequest;
  readonly priority: 'P0' | 'P1' | 'P2' | 'P3';
  readonly enqueuedAt: Iso8601;
}

/** One worker's state. */
export interface WorkerStatus {
  readonly workerId: string;
  readonly state: 'idle' | 'running' | 'crashed';
  readonly currentAgentId: PrefixedId | null;
  readonly completedRuns: number;
  readonly failedRuns: number;
}

/** Orchestrator aggregates. */
export interface OrchestratorStats {
  readonly enqueued: number;
  readonly dequeued: number;
  readonly completed: number;
  readonly failed: number;
  readonly droppedOnFull: number;
  readonly averageRunMs: number;
  readonly paused: boolean;
}

// ---------------------------------------------------------------------------
// Persistence
// ---------------------------------------------------------------------------

/** Versioned snapshotting of the whole platform state. */
export interface PersistenceService {
  snapshot(): PersistenceSnapshot;
  restore(snapshot: PersistenceSnapshot): boolean;
  save(): boolean;
  load(): boolean;
  meta(): PersistenceMeta | null;
}

/** The snapshot document. */
export interface PersistenceSnapshot {
  readonly kind: 'edao-snapshot';
  readonly schemaVersion: number;
  readonly savedAt: Iso8601;
  readonly meta: PersistenceMeta;
  readonly journal: readonly AgentEvent[];
  readonly payload: Readonly<Record<string, unknown>>;
}

/** Snapshot bookkeeping. */
export interface PersistenceMeta {
  readonly snapshotId: PrefixedId;
  readonly savedAt: Iso8601;
  readonly events: number;
  readonly agents: number;
  readonly tasks: number;
}

// ---------------------------------------------------------------------------
// Metrics + simulation
// ---------------------------------------------------------------------------

/** Named counters and gauges for dashboards and threshold triggers. */
export interface MetricsService {
  increment(key: string, by?: number, tags?: Readonly<Record<string, string>>): void;
  gauge(key: string, value: number, tags?: Readonly<Record<string, string>>): void;
  value(key: string): number;
  series(prefix: string, limit?: number): readonly MetricPoint[];
  all(): readonly MetricPoint[];
}

/** One metric sample. */
export interface MetricPoint {
  readonly key: string;
  readonly value: number;
  readonly at: Iso8601;
  readonly tags: Readonly<Record<string, string>>;
}

/** Deterministic scenario playback over the whole platform. */
export interface SimulationService {
  reset(seed: number, scenarioId?: string): void;
  step(): AgentEvent | null;
  runAll(maxSteps: number): number;
  scenario(): { readonly id: string; readonly title: string; readonly description: string } | null;
  scenarios(): readonly { readonly id: string; readonly title: string; readonly description: string }[];
}

// ---------------------------------------------------------------------------
// The container
// ---------------------------------------------------------------------------

/** Everything wired together — the root object the API/UI/CLI drive. */
export interface EdaoRuntime {
  readonly clock: SwarmClock;
  readonly bus: EventBusService;
  readonly templates: TemplateRegistryService;
  readonly tasks: TaskService;
  readonly spawner: SpawnerService;
  readonly triggers: TriggerService;
  readonly lifecycle: LifecycleService;
  readonly budgets: BudgetService;
  readonly tools: ToolGatewayService;
  readonly kernel: KernelService;
  readonly orchestrator: OrchestratorService;
  readonly persistence: PersistenceService;
  readonly metrics: MetricsService;
  readonly simulation: SimulationService;
  readonly info: PlatformInfo;
}

/** Static platform identity. */
export interface PlatformInfo {
  readonly name: string;
  readonly version: string;
  readonly tenantId: string;
  readonly startedAt: Iso8601;
  readonly seed: number;
}
