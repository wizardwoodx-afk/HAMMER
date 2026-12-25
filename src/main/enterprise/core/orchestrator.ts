/**
 * SelfImpulse Enterprise Agent Platform
 * src/core/orchestrator.ts
 *
 * THE MAIN AGENT. One per tenant workflow: the root NHI that spawns all
 * sub-agents, integrates their observations, and finishes with a result.
 *
 * Action space (AOrchestra, arXiv:2602.03786):
 *   a ∈ { Delegate(Φ), Finish(y) }
 *
 * Loop (long-horizon safe, harness-research informed):
 *   1. plan / replan  — decompose the objective into steps (deterministic
 *      rules first, agentic reasoning only where rules can't decide)
 *   2. select ready steps (dependencies satisfied)
 *   3. Delegate(Φ) each step via the spawner (parallel or sequential)
 *   4. integrate observations into durable state (survives restarts)
 *   5. verify success criteria; retries/compensation on failure
 *   6. Finish(y) when the plan completes or budget/deadlines force a stop
 *
 * The orchestrator NEVER calls enterprise tools itself. All tool access
 * happens inside sub-agents, under their own fenced tool sets, OBO tokens,
 * sandbox profiles and HITL gates. This single rule is what makes the
 * audit story clean: one spawn tree, one delegation chain per leaf.
 */

import type {
  AgentConstraint,
  AgentIdentity,
  ArtifactRef,
  CriterionResult,
  FinalResult,
  FourTuple,
  HumanPrincipal,
  ModelDescriptor,
  Observation,
  OrchestratorAction,
  OrchestratorState,
  PlanStep,
  PlanTask,
  ResidencyRegion,
  SpawnOptions,
  ToolSetEntry,
} from './types.js';
import { SubAgentSpawner, type SpawnContext, type SubAgentInstance } from './spawner.js';
import { TaskDecomposer, type Decomposition } from './task-decomposer.js';
import { DurableStateStore, Verifier, type CheckContext } from './state-store.js';
import { AuditLog } from '../security/audit/audit-log.js';

export interface OrchestratorConfig {
  tenantId: string;
  residencyRegion: ResidencyRegion;
  /** Default model for sub-agents unless the tuple overrides. */
  defaultModel: ModelDescriptor;
  /** Default tool catalog to draw from. */
  toolCatalog: readonly ToolSetEntry[];
  /** Global budget in USD. */
  budgetUsd: number;
  /** Global deadline in ms. */
  deadlineMs: number;
  /** Max delegations for one run. */
  maxDelegations: number;
  /** Parallel by default? */
  parallel: boolean;
  maxConcurrency: number;
  /** Cost center for FinOps allocation. */
  costCenter: string;
  sandboxProfile: SpawnOptions['sandboxProfile'];
}

export const DEFAULT_ORCHESTRATOR_CONFIG = {
  budgetUsd: 25.0,
  deadlineMs: 30 * 60 * 1000,
  maxDelegations: 40,
  parallel: true,
  maxConcurrency: 4,
  costCenter: 'agents:default',
  sandboxProfile: 'container-basic' as SpawnOptions['sandboxProfile'],
};

export interface RunHandle {
  threadId: string;
  state: OrchestratorState;
  /** Promise resolving when the run finishes. */
  done: Promise<FinalResult>;
}

/** Hook interface: the platform host implements execution of sub-agents
 *  (calling the model, running the harness loop). The orchestrator owns
 *  decomposition, delegation, integration, verification and termination. */
export interface SubAgentExecutor {
  execute(
    task: PlanTask,
    instance: SubAgentInstance,
    ctx: { principal: HumanPrincipal; orchestratorThreadId: string },
  ): Promise<Observation>;
}

/**
 * The main agent orchestrator.
 */
export class Orchestrator {
  private readonly config: OrchestratorConfig;
  private readonly identity: AgentIdentity;
  private readonly spawner: SubAgentSpawner;
  private readonly decomposer: TaskDecomposer;
  private readonly stateStore: DurableStateStore;
  private readonly verifier: Verifier;
  private readonly audit: AuditLog;
  private readonly executor: SubAgentExecutor;
  private readonly principal: HumanPrincipal;
  private state: OrchestratorState;
  private delegationCount = 0;
  private running = false;

  constructor(args: {
    config: OrchestratorConfig;
    identity: AgentIdentity;
    spawner: SubAgentSpawner;
    decomposer: TaskDecomposer;
    stateStore: DurableStateStore;
    verifier: Verifier;
    audit: AuditLog;
    executor: SubAgentExecutor;
    principal: HumanPrincipal;
  }) {
    this.config = args.config;
    this.identity = args.identity;
    this.spawner = args.spawner;
    this.decomposer = args.decomposer;
    this.stateStore = args.stateStore;
    this.verifier = args.verifier;
    this.audit = args.audit;
    this.executor = args.executor;
    this.principal = args.principal;
    this.state = {
      threadId: 'thread_' + Date.now().toString(36),
      rootObjective: '',
      plan: { planId: 'plan_0', goal: '', steps: [], createdAtMs: Date.now(), revision: 0 },
      tasks: [],
      history: [],
      costUsd: 0,
      startedAtMs: Date.now(),
      tenantId: args.config.tenantId,
      residencyRegion: args.config.residencyRegion,
    };
  }

  /** Kick off a run for a root objective. */
  async run(objective: string, hints?: { tools?: readonly ToolSetEntry[]; model?: ModelDescriptor }): Promise<FinalResult> {
    if (this.running) throw new Error('Orchestrator already running');
    this.running = true;
    const startedMs = Date.now();
    this.state.rootObjective = objective;

    // 1. Decompose.
    const decomposition = this.decomposer.decompose(objective, hints?.tools ?? this.config.toolCatalog);
    this.state = {
      ...this.state,
      plan: { planId: 'plan_' + this.state.plan.revision + 1, goal: objective, steps: decomposition.steps, createdAtMs: startedMs, revision: this.state.plan.revision + 1 },
      tasks: decomposition.steps.map((step) => ({
        taskId: 'task_' + step.stepId,
        stepId: step.stepId,
        fourTuple: this.buildFourTuple(step, decomposition, hints?.model ?? this.config.defaultModel, hints?.tools ?? this.config.toolCatalog),
        spawnOptions: {
          parallel: this.config.parallel,
          maxConcurrency: this.config.maxConcurrency,
          sandboxProfile: step.control === 'deterministic' ? this.config.sandboxProfile : 'container-network',
          requireApprovalFor: 'high',
          costCenter: this.config.costCenter,
        },
        status: 'queued',
        observation: null,
        retryOfTaskId: null,
        retryCount: 0,
      })),
    };
    this.stateStore.save(this.state);

    this.audit.append({
      tenantId: this.config.tenantId,
      initiatingSubjectId: this.principal.subjectId,
      agentId: this.identity.agentId,
      category: 'spawn',
      action: 'orchestrator.plan',
      details: { objective, steps: decomposition.steps.map((s) => ({ id: s.stepId, control: s.control })) },
      policyDecisionId: null,
      outcome: 'success',
    });

    // 2. Execute the plan loop: Delegate ready steps until done or blocked.
    for (;;) {
      if (this.budgetExhausted() || this.deadlineHit(startedMs) || this.delegationCount >= this.config.maxDelegations) {
        return this.finish();
      }
      const next = this.readyTasks();
      if (next.length === 0) {
        // nothing ready: either all done or deadlocked
        if (this.allStepsSettled()) return this.finish();
        // deadlock: circular deps or all remaining failed — replan once
        if (await this.replan()) continue;
        return this.finish();
      }
      const batch = this.config.parallel ? next.slice(0, this.config.maxConcurrency) : [next[0]];
      const observations = await Promise.all(batch.map((task) => this.delegate(task)));
      for (const observation of observations) {
        this.integrate(observation);
      }
      this.stateStore.save(this.state);
    }
  }

  /** Delegate(Φ): spawn + execute + verify + retire one sub-agent. */
  private async delegate(task: PlanTask): Promise<Observation> {
    const spawnCtx: SpawnContext = {
      principal: this.principal,
      parentChainId: null,
      parentAgentId: this.identity.agentId,
      traceId: this.state.threadId,
      parentSpanId: null,
    };
    const spawned = this.spawner.spawn(task.fourTuple, task.spawnOptions, spawnCtx);
    if (!spawned.ok) {
      const observation: Observation = {
        agentId: 'n/a',
        taskId: task.taskId,
        status: 'failed',
        summary: `delegation refused: ${spawned.code}`,
        artifacts: [],
        error: { code: 'POLICY_DENIED', message: spawned.detail, origin: 'spawner', retryable: false, compensated: false },
        criteriaResults: [],
        toolCallIds: [],
        costUsd: 0,
        durationMs: 0,
        policyViolations: [],
        awaitingApprovalGateId: null,
      };
      task.status = 'failed';
      task.observation = observation;
      return observation;
    }
    this.delegationCount += 1;
    task.status = 'running';

    const observation = await this.executor.execute(task, spawned.instance, {
      principal: this.principal,
      orchestratorThreadId: this.state.threadId,
    });

    // Verify the criteria before accepting the observation.
    const checkCtx: CheckContext = {
      artifacts: observation.artifacts,
      toolCallSucceeded: (toolId: string) => observation.toolCallIds.includes(toolId),
      humanConfirmed: observation.criteriaResults.some((c) => c.passed && c.humanConfirmedBy !== undefined),
      policyViolations: observation.policyViolations.length,
    };
    const verified = this.verifier.verify(task.fourTuple.instruction.successCriteria, checkCtx);
    const finalObservation: Observation = {
      ...observation,
      criteriaResults: [...observation.criteriaResults, ...verified.newlyVerified],
      status: verified.allPassed && observation.status === 'success' ? 'success' : observation.status === 'success' ? 'partial' : observation.status,
    };

    this.spawner.retire(spawned.instance.identity.agentId, finalObservation);
    task.observation = finalObservation;
    task.status = finalObservation.status === 'success' ? 'done' : 'failed';
    this.state.costUsd += finalObservation.costUsd;

    this.audit.append({
      tenantId: this.config.tenantId,
      initiatingSubjectId: this.principal.subjectId,
      agentId: spawned.instance.identity.agentId,
      category: 'spawn',
      action: 'orchestrator.observation',
      details: {
        taskId: task.taskId,
        status: finalObservation.status,
        summary: finalObservation.summary,
        criteriaPassed: finalObservation.criteriaResults.filter((c) => c.passed).length,
        costUsd: finalObservation.costUsd,
      },
      policyDecisionId: null,
      outcome: finalObservation.status === 'success' ? 'success' : 'failure',
    });

    return finalObservation;
  }

  /** Integrate an observation into durable state (state update s_{t+1}). */
  private integrate(observation: Observation): void {
    this.state = { ...this.state, history: [...this.state.history, observation] };
    // Mark dependent steps as skippable when a dependency failed.
    if (observation.status === 'failed') {
      const failedStep = this.state.tasks.find((t) => t.taskId === observation.taskId);
      if (failedStep) {
        for (const step of this.state.plan.steps) {
          if (step.dependsOn.includes(failedStep.stepId) && step.status === 'pending') {
            step.status = 'skipped';
          }
        }
      }
    }
  }

  /** Tasks whose dependencies are satisfied, in plan order. */
  private readyTasks(): readonly PlanTask[] {
    const stepById = new Map(this.state.plan.steps.map((s) => [s.stepId, s]));
    const done = new Set(
      this.state.plan.steps.filter((s) => s.status === 'done').map((s) => s.stepId),
    );
    return this.state.tasks.filter((task) => {
      if (task.status !== 'queued') return false;
      const step = stepById.get(task.stepId);
      if (!step) return false;
      return step.dependsOn.every((dep) => done.has(dep));
    });
  }

  private allStepsSettled(): boolean {
    return this.state.plan.steps.every((s) => s.status === 'done' || s.status === 'failed' || s.status === 'skipped');
  }

  /** One replan attempt when deadlocked: retry failed steps once. */
  private async replan(): Promise<boolean> {
    const failed = this.state.tasks.filter((t) => t.status === 'failed' && t.retryCount < 1);
    if (failed.length === 0) return false;
    for (const task of failed) {
      const step = this.state.plan.steps.find((s) => s.stepId === task.stepId);
      if (step) step.status = 'pending';
      task.status = 'queued';
      task.retryOfTaskId = task.taskId;
      task.retryCount += 1;
    }
    this.state.plan.revision += 1;
    this.stateStore.save(this.state);
    return true;
  }

  /** Build the four-tuple for a plan step (context curated per step). */
  private buildFourTuple(
    step: PlanStep,
    decomposition: Decomposition,
    model: ModelDescriptor,
    tools: readonly ToolSetEntry[],
  ): FourTuple {
    return {
      instruction: {
        objective: step.description,
        successCriteria: decomposition.criteriaByStep[step.stepId] ?? [],
        constraints: [
          { kind: 'max-tool-calls', limit: 12 },
          { kind: 'max-cost-usd', limit: 2.0 },
          { kind: 'deadline-ms', limit: 5 * 60 * 1000 },
        ],
        failurePolicy: {
          mode: step.control === 'deterministic' ? 'fail-fast' : 'retry-with-backoff',
          maxRetries: 2,
          backoffBaseMs: 500,
          compensatingActions: [],
          escalateTo: 'hitl-gate',
        },
      },
      context: {
        threadId: this.state.threadId,
        tenantId: this.config.tenantId,
        documents: [],
        forwardedObservations: this.state.history.slice(-3),
        environmentRefs: {},
        residencyRegion: this.config.residencyRegion,
        enforceMasking: true,
      },
      tools: tools.filter((t) => decomposition.toolsByStep[step.stepId]?.includes(t.toolId) ?? false),
      model,
    };
  }

  private budgetExhausted(): boolean {
    return this.state.costUsd >= this.config.budgetUsd;
  }

  private deadlineHit(startedMs: number): boolean {
    return Date.now() - startedMs >= this.config.deadlineMs;
  }

  /** Finish(y): assemble the final result from verified history. */
  private finish(): FinalResult {
    const artifacts: ArtifactRef[] = [];
    const criteria: CriterionResult[] = [];
    for (const observation of this.state.history) {
      artifacts.push(...observation.artifacts);
      criteria.push(...observation.criteriaResults);
    }
    const result: FinalResult = {
      answer: this.summarize(),
      artifacts,
      criteriaResults: criteria,
      totalCostUsd: Math.round(this.state.costUsd * 10_000) / 10_000,
      totalDurationMs: Date.now() - this.state.startedAtMs,
    };
    this.stateStore.save(this.state);
    this.audit.append({
      tenantId: this.config.tenantId,
      initiatingSubjectId: this.principal.subjectId,
      agentId: this.identity.agentId,
      category: 'spawn',
      action: 'orchestrator.finish',
      details: {
        status: this.allStepsSettled() ? 'complete' : 'stopped-early',
        artifacts: artifacts.length,
        criteriaPassed: criteria.filter((c) => c.passed).length,
        costUsd: result.totalCostUsd,
      },
      policyDecisionId: null,
      outcome: 'success',
    });
    this.running = false;
    return result;
  }

  /** Compose a token-cheap summary of the run for the human. */
  private summarize(): string {
    const done = this.state.history.filter((o) => o.status === 'success');
    const failed = this.state.history.filter((o) => o.status !== 'success');
    const lines: string[] = [`Objective: ${this.state.rootObjective}`];
    lines.push(`Completed ${done.length}/${this.state.history.length} delegated tasks, cost $${this.state.costUsd.toFixed(4)}.`);
    for (const observation of done.slice(0, 5)) {
      lines.push(`- ${observation.summary}`);
    }
    if (failed.length > 0) {
      lines.push(`${failed.length} task(s) did not complete:`);
      for (const observation of failed.slice(0, 3)) {
        lines.push(`- ${observation.summary}${observation.error ? ' (' + observation.error.code + ')' : ''}`);
      }
    }
    return lines.join('\n');
  }

  /** Inspect current state (monitoring). */
  currentState(): Readonly<OrchestratorState> {
    return this.state;
  }

  /** Expose the next action the orchestrator WOULD take (policy preview /
   *  dry-run mode for governance tooling). */
  previewNextAction(): OrchestratorAction {
    const next = this.readyTasks();
    if (next.length === 0) {
      return { kind: 'Finish', result: { answer: this.summarize(), artifacts: [], criteriaResults: [], totalCostUsd: this.state.costUsd, totalDurationMs: Date.now() - this.state.startedAtMs } };
    }
    return { kind: 'Delegate', fourTuple: next[0].fourTuple, spawnOptions: next[0].spawnOptions };
  }
}
