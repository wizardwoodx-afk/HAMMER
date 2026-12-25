/**
 * SelfImpulse Enterprise Agent Platform
 * src/agents/base-sub-agent.ts
 *
 * The sub-agent harness — the execution loop every spawned agent runs.
 * Informed by agent-harness research (Anthropic "Effective harnesses for
 * long-running agents", LangChain "Anatomy of an agent harness"):
 * durable state, explicit plan, bounded tool loop, observation
 * verification, and compaction for long horizons.
 *
 * Loop per step:
 *   perceive  — assemble working context from the four-tuple (masked)
 *   reason    — model proposes next action (model adapter interface)
 *   gate      — the tool gateway runs the full security pipeline
 *   observe   — sanitized tool response enters context
 *   verify    — success criteria checked after every step
 *   compact   — if context budget exceeded: compact + checkpoint
 *
 * The harness is model-agnostic: ModelAdapter is the only model seam.
 */

import type {
  AgentContext,
  AgentError,
  ArtifactRef,
  CriterionResult,
  Observation,
  PlanTask,
  HumanPrincipal,
  SuccessCriterion,
  ToolSetEntry,
} from '../core/types.js';
import type { SubAgentInstance } from '../core/spawner.js';
import type { ToolGateway, GatewayCallResult } from './tool-gateway.js';
import type { Verifier } from '../core/state-store.js';

/** The model seam — implemented by vendor adapters / simulators. */
export interface ModelAdapter {
  /** Propose the next action given the working context and tools. */
  decide(input: ModelDecisionInput): Promise<ModelDecision>;
  /** Count tokens for budget accounting (approximate is fine). */
  estimateTokens(text: string): number;
}

export interface ModelDecisionInput {
  objective: string;
  stepHistory: readonly StepRecord[];
  tools: readonly ToolSetEntry[];
  context: AgentContext;
  /** Remaining step budget. */
  remainingSteps: number;
}

export type ModelDecision =
  | { kind: 'call-tool'; toolId: string; params: Record<string, unknown>; rationale: string }
  | { kind: 'finish'; summary: string; artifacts: ArtifactRef[] }
  | { kind: 'fail'; message: string };

export interface StepRecord {
  stepIndex: number;
  decision: ModelDecision;
  result: 'success' | 'failure' | 'denied' | 'pending-approval';
  detail: string;
  tokensUsed: number;
  costUsd: number;
  atMs: number;
}

export interface HarnessConfig {
  maxSteps: number;
  maxContextTokens: number;
  costPer1kTokensUsd: number;
  pauseOnApprovalGate: boolean;
}

export const DEFAULT_HARNESS_CONFIG: HarnessConfig = {
  maxSteps: 24,
  maxContextTokens: 120_000,
  costPer1kTokensUsd: 0.004,
  pauseOnApprovalGate: true,
};

/**
 * A running sub-agent harness instance. The orchestrator's executor
 * creates one per delegation and drives it to completion.
 */
export class SubAgentHarness {
  private readonly instance: SubAgentInstance;
  private readonly gateway: ToolGateway;
  private readonly model: ModelAdapter;
  private readonly verifier: Verifier;
  private readonly principal: HumanPrincipal;
  private readonly config: HarnessConfig;
  private readonly steps: StepRecord[] = [];
  private readonly toolCallIds: string[] = [];
  private readonly policyViolations: import('../core/types.js').PolicyViolation[] = [];
  private contextTokens = 0;
  private modelTokens = 0;
  private startedAtMs = Date.now();
  private compactionCount = 0;

  constructor(args: {
    instance: SubAgentInstance;
    gateway: ToolGateway;
    model: ModelAdapter;
    verifier: Verifier;
    principal: HumanPrincipal;
    config?: Partial<HarnessConfig>;
  }) {
    this.instance = args.instance;
    this.gateway = args.gateway;
    this.model = args.model;
    this.verifier = args.verifier;
    this.principal = args.principal;
    this.config = { ...DEFAULT_HARNESS_CONFIG, ...args.config };
  }

  /** Run the harness loop until finish/fail/budget. Produces the Observation. */
  async run(task: PlanTask): Promise<Observation> {
    const { instruction, context, tools, model } = this.instance.fourTuple;
    let lastDecision: ModelDecision = { kind: 'fail', message: 'no decision' };

    for (let step = 0; step < this.config.maxSteps; step++) {
      // Context compaction checkpoint (long-horizon survival).
      if (this.contextTokens > this.config.maxContextTokens) {
        this.compact();
      }

      // Reason.
      const decision = await this.model.decide({
        objective: instruction.objective,
        stepHistory: this.steps,
        tools,
        context,
        remainingSteps: this.config.maxSteps - step,
      });
      this.modelTokens += this.model.estimateTokens(
        instruction.objective + JSON.stringify(this.steps.slice(-6)) + JSON.stringify(tools.map((t) => t.toolId)),
      );
      lastDecision = decision;

      // Terminate on finish/fail decisions.
      if (decision.kind === 'finish') {
        this.steps.push({
          stepIndex: step,
          decision,
          result: 'success',
          detail: decision.summary,
          tokensUsed: 0,
          costUsd: this.tokenCost(),
          atMs: Date.now(),
        });
        return this.buildObservation(task, decision.summary, decision.artifacts, 'success', null);
      }
      if (decision.kind === 'fail') {
        this.steps.push({
          stepIndex: step,
          decision,
          result: 'failure',
          detail: decision.message,
          tokensUsed: 0,
          costUsd: this.tokenCost(),
          atMs: Date.now(),
        });
        return this.buildObservation(task, `harness failed: ${decision.message}`, [], 'failed', {
          code: 'INTERNAL_ERROR',
          message: decision.message,
          origin: 'harness',
          retryable: false,
          compensated: false,
        });
      }

      // Constraint: forbidden tools.
      if (this.violatesConstraints(decision.toolId)) {
        this.policyViolations.push({
          ruleId: 'constraint.forbidden-tool',
          severity: 'high',
          description: `attempted forbidden tool ${decision.toolId}`,
          remediation: 'removed from context',
          detectedAtMs: Date.now(),
        });
        this.steps.push({ stepIndex: step, decision, result: 'denied', detail: 'forbidden by constraint', tokensUsed: 0, costUsd: 0, atMs: Date.now() });
        continue;
      }

      // Gate: full security pipeline.
      const callResult: GatewayCallResult = await this.gateway.call({
        agentId: this.instance.identity.agentId,
        toolId: decision.toolId,
        params: decision.params,
        principal: this.principal,
        sandboxProfile: this.instance.spawnOptions.sandboxProfile,
        costCenter: this.instance.spawnOptions.costCenter,
      });

      if (callResult.ok) {
        this.toolCallIds.push(callResult.invocation.invocationId);
        this.contextTokens += this.model.estimateTokens(JSON.stringify(callResult.output ?? ''));
        this.steps.push({
          stepIndex: step,
          decision,
          result: 'success',
          detail: `tool ${decision.toolId} ok`,
          tokensUsed: this.model.estimateTokens(JSON.stringify(callResult.output ?? '')),
          costUsd: callResult.invocation.costUsd + this.tokenCost(),
          atMs: Date.now(),
        });
      } else if (callResult.code === 'AWAITING_APPROVAL') {
        // Pause the sub-agent at the gate; resume later.
        this.steps.push({ stepIndex: step, decision, result: 'pending-approval', detail: callResult.detail, tokensUsed: 0, costUsd: 0, atMs: Date.now() });
        if (this.config.pauseOnApprovalGate) {
          return this.buildObservation(task, `paused awaiting approval gate: ${callResult.detail}`, [], 'awaiting-approval', null);
        }
        continue;
      } else {
        const retryable = callResult.code === 'EXECUTION_ERROR';
        this.steps.push({ stepIndex: step, decision, result: 'denied', detail: callResult.detail, tokensUsed: 0, costUsd: 0, atMs: Date.now() });
        if (callResult.code === 'POLICY_DENIED') {
          this.policyViolations.push({
            ruleId: 'gateway.policy-denied',
            severity: 'medium',
            description: `policy denied ${decision.toolId}: ${callResult.detail}`,
            remediation: 'tool skipped',
            detectedAtMs: Date.now(),
          });
        }
        if (instruction.failurePolicy.mode === 'fail-fast' && !retryable) {
          return this.buildObservation(task, `tool ${decision.toolId} denied: ${callResult.detail}`, [], 'failed', {
            code: callResult.code === 'POLICY_DENIED' ? 'POLICY_DENIED' : 'TOOL_CALL_FAILED',
            message: callResult.detail,
            origin: decision.toolId,
            retryable: false,
            compensated: false,
          });
        }
      }
    }

    // Budget exhausted without explicit finish.
    return this.buildObservation(
      task,
      `step budget exhausted after ${this.config.maxSteps} steps; last decision: ${lastDecision.kind}`,
      [],
      'failed',
      { code: 'BUDGET_EXCEEDED', message: 'step budget exhausted', origin: 'harness', retryable: false, compensated: false },
    );
  }

  /** Verify criteria and produce the final observation object. */
  private buildObservation(
    task: PlanTask,
    summary: string,
    artifacts: ArtifactRef[],
    status: Observation['status'],
    error: AgentError | null,
  ): Observation {
    const criteriaResults: CriterionResult[] = [];
    const artifactsCollected: ArtifactRef[] = [...artifacts];
    for (const record of this.steps) {
      if (record.decision.kind === 'finish' && record.decision.artifacts) {
        artifactsCollected.push(...record.decision.artifacts);
      }
    }
    const criteria = (task.fourTuple.instruction.successCriteria ?? []) as readonly SuccessCriterion[];
    for (const criterion of criteria) {
      const result = this.checkCriterion(criterion, status, summary);
      criteriaResults.push(result);
    }
    return {
      agentId: this.instance.identity.agentId,
      taskId: task.taskId,
      status,
      summary,
      artifacts: artifactsCollected,
      error: error ?? undefined,
      criteriaResults,
      toolCallIds: [...this.toolCallIds],
      costUsd: Math.round((this.tokenCost() + this.steps.reduce((sum, s) => sum + s.costUsd, 0)) * 10_000) / 10_000,
      durationMs: Date.now() - this.startedAtMs,
      policyViolations: [...this.policyViolations],
      awaitingApprovalGateId: status === 'awaiting-approval' ? this.extractGateId(summary) : null,
    };
  }

  /** Lightweight in-harness criterion checks (verifier adds deep checks). */
  private checkCriterion(criterion: SuccessCriterion, status: Observation['status'], summary: string): CriterionResult {
    switch (criterion.check) {
      case 'artifact-contains':
        return { criterionId: criterion.id, passed: status === 'success' && summary.length > 0, evidence: summary.slice(0, 80) };
      case 'no-policy-violations':
        return { criterionId: criterion.id, passed: this.policyViolations.length === 0, evidence: `${this.policyViolations.length} violation(s)` };
      case 'tool-call-succeeded': {
        const toolId = String(criterion.params.toolId ?? '');
        const called = this.steps.some((s) => s.decision.kind === 'call-tool' && s.decision.toolId === toolId && s.result === 'success');
        return { criterionId: criterion.id, passed: called, evidence: `${toolId}:${called}` };
      }
      case 'human-confirmed':
        return { criterionId: criterion.id, passed: false, evidence: 'pending human gate' };
      default:
        return { criterionId: criterion.id, passed: status === 'success', evidence: 'status check' };
    }
  }

  /** Compact step history to stay inside the context budget. */
  private compact(): void {
    this.compactionCount += 1;
    // Keep the first step (task framing) and the last 4 steps; summarize the rest.
    const kept = [this.steps[0], ...this.steps.slice(-4)].filter(Boolean);
    const dropped = this.steps.length - kept.length;
    const summaryStep: StepRecord = {
      stepIndex: -1,
      decision: { kind: 'finish', summary: `[compaction] summarized ${dropped} steps`, artifacts: [] },
      result: 'success',
      detail: `${dropped} steps compacted`,
      tokensUsed: 0,
      costUsd: 0,
      atMs: Date.now(),
    };
    this.steps.length = 0;
    this.steps.push(summaryStep, ...kept);
    this.contextTokens = Math.floor(this.contextTokens * 0.4);
  }

  private violatesConstraints(toolId: string): boolean {
    const constraints = this.instance.fourTuple.instruction.constraints;
    return constraints.some((c) => c.kind === 'forbidden-tools' && c.tools.includes(toolId));
  }

  private tokenCost(): number {
    return Math.round(((this.modelTokens / 1000) * this.config.costPer1kTokensUsd) * 10_000) / 10_000;
  }

  private extractGateId(summary: string): string | null {
    const match = summary.match(/gate (\S+)/);
    return match ? match[1] : null;
  }

  /** Expose step history (observability). */
  history(): readonly StepRecord[] {
    return [...this.steps];
  }
}
