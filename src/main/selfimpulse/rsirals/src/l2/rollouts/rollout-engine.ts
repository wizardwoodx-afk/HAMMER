/**
 * RolloutEngine — executes N candidate trajectories per task (GRPO group
 * sampling), SAGE sequential chained-task rollouts (q¹ → q² with skill reuse),
 * and skill-conditioned rollouts, under budgets with async scheduling,
 * timeouts, abort and partial salvage. Paper: SAGE (arXiv:2512.17102) §rollout;
 * GRPO group sampling (DeepSeekMath, arXiv:2402.03300).
 */
import type {
  RLContext,
  RolloutGroup,
  RolloutRequest,
  RolloutResult,
  RolloutStats,
  RolloutTask,
  RolloutToolCall,
  RolloutTrajectory,
  RolloutTurn,
  ChainedTaskPair,
} from '../types.js';
import { RolloutError } from '../errors.js';
import { TokenAccountant, WallClockBudget } from './token-accounting.js';
import { AsyncScheduler, collectOrdered, linkAbortSignals, type ScheduledTask } from './async-scheduler.js';
import {
  applyConditioning,
  extractSkillsUsed,
  intersectConditionedSkills,
  estimateTokens,
} from './skill-conditioning.js';

export interface RolloutEngineOptions {
  /** Injected skill ids are reported to the L1 library on reuse. */
  reportSkillUsage?: boolean;
  /** Max turns per trajectory before forced termination. */
  maxTurns?: number;
  /** Tool executor for the agent loop (optional: text-only rollouts). */
  toolExecutor?: RolloutToolExecutorPort;
}

/** Narrowed structural alias to avoid importing infra types. */
export interface RolloutToolExecutorPort {
  execute(call: RolloutToolCall, signal?: AbortSignal): Promise<{ content: string; isError: boolean }>;
}

interface TrajectoryPlan {
  readonly id: string;
  readonly taskId: string;
  readonly chainId?: string;
  readonly chainPosition?: 1 | 2;
  readonly candidateIndex: number;
  readonly task: RolloutTask;
  readonly baseTurns: readonly RolloutTurn[];
  readonly seed?: number;
  /** For q² in a chain: skill distilled from q¹ to condition on. */
  readonly inheritedSkills?: { id: string; name: string; body?: string; description?: string };
}

let trajectoryCounter = 0;
function nextTrajectoryId(requestId: string, index: number): string {
  trajectoryCounter += 1;
  return `${requestId}-traj-${index}-${trajectoryCounter}`;
}

/**
 * Central rollout engine. Pure orchestration: sampling lives in the ModelClient
 * port; deterministic behavior comes from seeded candidate offsets.
 */
export class RolloutEngine {
  private readonly ctx: RLContext;
  private readonly opts: RolloutEngineOptions;

  constructor(ctx: RLContext, opts: RolloutEngineOptions = {}) {
    this.ctx = ctx;
    this.opts = { maxTurns: 24, reportSkillUsage: true, ...opts };
  }

  /** Main entry: run a full rollout campaign. */
  async execute(request: RolloutRequest, signal?: AbortSignal): Promise<RolloutResult> {
    const startedAt = Date.now();
    const accountant = new TokenAccountant(request.budget);
    const clock = new WallClockBudget(request.budget?.maxWallClockMs);
    const campaignSignal = linkAbortSignals(signal);

    const plans = this.planTrajectories(request).slice(0, request.budget?.maxTrajectories ?? Number.POSITIVE_INFINITY);
    const scheduled = plans.map((plan) =>
      this.scheduleTrajectory(plan, request, accountant, clock, campaignSignal),
    );

    const scheduler = new AsyncScheduler(request.maxConcurrency);
    const outcome = await scheduler.run(scheduled, campaignSignal);

    const trajectories = collectOrdered(scheduled, outcome).filter(
      (d): d is RolloutTrajectory => d !== undefined,
    );

    const aborted = outcome.aborted || accountant.aborted;
    const abortReason = accountant.abortReason ?? outcome.abortReason;

    const groups = buildGroups(trajectories, request);
    const chains = buildChains(groups, request.chains ?? []);

    await this.reportSkillUsage(groups, request);

    const stats: RolloutStats = {
      trajectoriesRequested: plans.length,
      trajectoriesCompleted: trajectories.filter((t) => t.status === 'completed').length,
      trajectoriesSalvaged: trajectories.filter((t) => t.status === 'salvaged').length,
      trajectoriesFailed: trajectories.filter((t) =>
        ['model-error', 'aborted', 'budget-exceeded'].includes(t.status),
      ).length,
      timeouts: trajectories.filter((t) => t.status === 'timeout').length,
      wallClockMs: Date.now() - startedAt,
    };

    return {
      requestId: request.requestId,
      groups,
      chains,
      accounting: accountant.snapshot(),
      aborted,
      abortReason,
      stats,
    };
  }

  // -- planning -------------------------------------------------------------

  /**
   * Expands a request into concrete trajectory plans. For chained tasks each
   * pair yields G plans for q¹ and G plans for q², where q² candidates are
   * conditioned on the best skill distilled from the paired q¹ candidate.
   */
  private planTrajectories(request: RolloutRequest): TrajectoryPlan[] {
    const plans: TrajectoryPlan[] = [];
    if (request.chains !== undefined && request.chains.length > 0) {
      for (const chain of request.chains) {
        for (let g = 0; g < request.groupSize; g += 1) {
          plans.push(this.makePlan(request, chain.first, g, chain.chainId, 1));
        }
        for (let g = 0; g < request.groupSize; g += 1) {
          plans.push(
            this.makePlan(request, chain.second, g, chain.chainId, 2, {
              id: `chain-skill:${chain.chainId}`,
              name: `skill-from-${chain.first.id}`,
              description: `Skill distilled from solving ${chain.first.id}; expected reusable for ${chain.second.id}.`,
              body: chain.requiresSkillReuse
                ? `Reusable procedure from ${chain.first.id} applicable to ${chain.second.id}.`
                : '',
            }),
          );
        }
      }
      return plans;
    }
    for (const task of request.tasks) {
      for (let g = 0; g < request.groupSize; g += 1) {
        plans.push(this.makePlan(request, task, g));
      }
    }
    return plans;
  }

  private makePlan(
    request: RolloutRequest,
    task: RolloutTask,
    candidateIndex: number,
    chainId?: string,
    chainPosition?: 1 | 2,
    inheritedSkills?: TrajectoryPlan['inheritedSkills'],
  ): TrajectoryPlan {
    const baseTurns: RolloutTurn[] = [
      { role: 'system', content: defaultSystemPrompt(), tokenCount: estimateTokens(defaultSystemPrompt()) },
      { role: 'user', content: task.prompt, tokenCount: estimateTokens(task.prompt) },
    ];
    const conditioningTurns =
      request.conditioning !== undefined
        ? applyConditioning(baseTurns, request.conditioning)
        : baseTurns;
    const inherited =
      inheritedSkills !== undefined && (inheritedSkills.body ?? '').length > 0
        ? [inheritedSkills] as unknown as import('../../core/index.js').Skill[]
        : [];
    const turns =
      inherited.length > 0
        ? applyConditioning(conditioningTurns, { skills: inherited, mode: 'system-prompt' })
        : conditioningTurns;
    const seed =
      request.sampling.seed !== undefined ? request.sampling.seed + candidateIndex : undefined;
    return {
      id: `${request.requestId}:${task.id}:c${candidateIndex}${chainId ? `:${chainId}:p${chainPosition}` : ''}`,
      taskId: task.id,
      chainId,
      chainPosition,
      candidateIndex,
      task,
      baseTurns: turns,
      seed,
      inheritedSkills,
    };
  }

  // -- execution ------------------------------------------------------------

  private scheduleTrajectory(
    plan: TrajectoryPlan,
    request: RolloutRequest,
    accountant: TokenAccountant,
    clock: WallClockBudget,
    campaignSignal: AbortSignal,
  ): ScheduledTask<RolloutTrajectory> {
    return {
      id: plan.id,
      timeoutMs: request.sampling.timeoutMs,
      run: async (signal: AbortSignal) => {
        if (clock.expired) {
          return failureDraft(plan, 'aborted', 'wall-clock budget exhausted before start');
        }
        const startupEstimate = estimateTokens(plan.task.prompt) + 512;
        if (accountant.wouldExceedTokenBudget(startupEstimate)) {
          // Latch the campaign abort and charge the estimate so accounting
          // reflects the drop (remaining budget goes negative).
          accountant.abort(`token budget would be exceeded: need ~${startupEstimate}`, startupEstimate);
          return failureDraft(plan, 'budget-exceeded', 'token budget would be exceeded');
        }
        return finalizeDraft(await this.runTrajectory(plan, request, accountant, linkAbortSignals(campaignSignal, signal)));
      },
      salvage: (err, elapsedMs) => {
        // Partial salvage: nothing ran yet → undefined keeps failure semantics.
        const message = err instanceof Error ? err.message : String(err);
        if (message.includes('wall-clock') || message.includes('aborted')) return undefined;
        return finalizeDraft({
          ...emptyDraft(plan),
          status: 'salvaged',
          errorMessage: `salvaged before completion: ${message}`,
          wallClockMs: elapsedMs,
        });
      },
    };
  }

  /** The agent loop: alternate model calls with tool executions. */
  private async runTrajectory(
    plan: TrajectoryPlan,
    request: RolloutRequest,
    accountant: TokenAccountant,
    signal: AbortSignal,
  ): Promise<RunningDraft> {
    const startedAt = Date.now();
    const draft = emptyDraft(plan);
    const turns: RolloutTurn[] = [...plan.baseTurns];

    const maxTurns = this.opts.maxTurns ?? 24;
    for (let step = 0; step < maxTurns; step += 1) {
      if (signal.aborted) {
        draft.status = 'aborted';
        draft.errorMessage = 'aborted mid-trajectory';
        break;
      }
      if (clockExpired(request, startedAt)) {
        draft.status = 'timeout';
        draft.errorMessage = 'per-trajectory timeout';
        break;
      }

      let response: { content: string; toolCalls?: readonly RolloutToolCall[]; logprobs?: readonly number[]; promptTokens: number; completionTokens: number };
      try {
        response = await this.ctx.model.complete(
          turns,
          {
            temperature: jitteredTemperature(request.sampling.temperature, plan.candidateIndex),
            topP: request.sampling.topP,
            maxTokens: request.sampling.maxTokensPerTurn,
            seed: plan.seed,
          },
          signal,
        );
      } catch (err) {
        draft.status = signal.aborted ? 'aborted' : 'model-error';
        draft.errorMessage = err instanceof Error ? err.message : String(err);
        break;
      }

      const assistantTurn: RolloutTurn = {
        role: 'assistant',
        content: response.content,
        toolCalls: response.toolCalls,
        tokenLogprobs: response.logprobs,
        tokenCount: response.completionTokens,
      };
      turns.push(assistantTurn);
      draft.promptTokens += response.promptTokens;
      draft.completionTokens += response.completionTokens;
      try {
        accountant.record(response.promptTokens, response.completionTokens);
      } catch (err) {
        // Hard budget crossed mid-trajectory: stop this trajectory, keep the
        // partial turns, and let the latched accountant abort the campaign.
        draft.status = 'budget-exceeded';
        draft.errorMessage = err instanceof Error ? err.message : String(err);
        break;
      }
      draft.skillsUsed = extractSkillsUsed(turns);

      if (response.toolCalls !== undefined && response.toolCalls.length > 0 && this.opts.toolExecutor) {
        for (const call of response.toolCalls) {
          const result = await this.opts.toolExecutor.execute(call, signal);
          turns.push({
            role: 'tool',
            content: result.content,
            toolCallId: call.id,
            tokenCount: estimateTokens(result.content),
          });
        }
        // A tool-action turn with no reasoning text is the agent's final
        // action: execute it, feed the result back, and complete. Turns with
        // accompanying content keep the loop running (multi-step chains).
        if (response.content.length === 0) {
          draft.status = 'completed';
          draft.finalAnswerText = lastAssistantText(turns) ?? '';
          break;
        }
        continue; // tool results fed back; agent continues
      }

      // No tool calls → treat as terminal answer.
      draft.status = 'completed';
      draft.finalAnswerText = response.content;
      break;
    }

    draft.turns = turns;
    draft.wallClockMs = Date.now() - startedAt;
    if (draft.status === 'running') {
      draft.status = 'salvaged';
      draft.errorMessage = `hit max turns (${maxTurns}) without terminal answer`;
    }
    return draft;
  }

  private async reportSkillUsage(groups: readonly RolloutGroup[], request: RolloutRequest): Promise<void> {
    if (!this.opts.reportSkillUsage || request.conditioning === undefined) return;
    const available = new Set(request.conditioning.skills.map((s) => s.id));
    for (const group of groups) {
      for (const traj of group.candidates) {
        const reused = intersectConditionedSkills(request.conditioning, traj.skillsUsed);
        for (const skillId of reused) {
          if (!available.has(skillId)) continue;
          try {
            await this.ctx.skills.recordUsage(skillId, traj.trajectoryId, true);
          } catch {
            // usage reporting is best-effort; never fail a campaign for it
          }
        }
      }
    }
  }
}

// -- helpers ------------------------------------------------------------------

interface RunningDraft {
  trajectoryId: string;
  taskId: string;
  chainId?: string;
  chainPosition?: 1 | 2;
  candidateIndex: number;
  status: 'running' | RolloutTrajectory['status'];
  turns: RolloutTurn[];
  skillsUsed: string[];
  promptTokens: number;
  completionTokens: number;
  wallClockMs: number;
  errorMessage?: string;
  finalAnswerText?: string;
}

function emptyDraft(plan: TrajectoryPlan): RunningDraft {
  return {
    trajectoryId: nextTrajectoryId(plan.id, plan.candidateIndex),
    taskId: plan.taskId,
    chainId: plan.chainId,
    chainPosition: plan.chainPosition,
    candidateIndex: plan.candidateIndex,
    status: 'running',
    turns: [],
    skillsUsed: [],
    promptTokens: 0,
    completionTokens: 0,
    wallClockMs: 0,
  };
}

function failureDraft(plan: TrajectoryPlan, status: RolloutTrajectory['status'], message: string): RolloutTrajectory {
  const base = emptyDraft(plan) as RunningDraft & { finalAnswerText?: string };
  base.status = status;
  base.errorMessage = message;
  return finalizeDraft(base);
}

type TrajectoryDraftAlias = RunningDraft;

function finalizeDraft(draft: RunningDraft | TrajectoryDraftAlias): RolloutTrajectory {
  const finalAnswer =
    draft.finalAnswerText ??
    lastAssistantText(draft.turns) ??
    '';
  return {
    trajectoryId: draft.trajectoryId,
    requestId: '',
    taskId: draft.taskId,
    chainPosition: draft.chainPosition,
    chainId: draft.chainId,
    candidateIndex: draft.candidateIndex,
    status: draft.status === 'running' ? ('salvaged' as const) : draft.status,
    turns: draft.turns,
    finalAnswer,
    skillsUsed: draft.skillsUsed,
    promptTokens: draft.promptTokens,
    completionTokens: draft.completionTokens,
    totalTokens: draft.promptTokens + draft.completionTokens,
    wallClockMs: draft.wallClockMs,
    finishedAt: Date.now(),
    errorMessage: draft.errorMessage,
  };
}

function lastAssistantText(turns: readonly RolloutTurn[]): string | undefined {
  for (let i = turns.length - 1; i >= 0; i -= 1) {
    const t = turns[i];
    if (t.role === 'assistant' && (t.toolCalls === undefined || t.toolCalls.length === 0) && t.content.length > 0) {
      return t.content;
    }
  }
  return undefined;
}

function clockExpired(request: RolloutRequest, startedAt: number): boolean {
  return Date.now() - startedAt > request.sampling.timeoutMs;
}

/** Small deterministic temperature jitter across candidates for diversity. */
function jitteredTemperature(base: number, candidateIndex: number): number {
  if (base <= 0) return base;
  const jitter = ((candidateIndex % 5) - 2) * 0.02 * base;
  return Math.max(0, Math.min(2, base + jitter));
}

function defaultSystemPrompt(): string {
  return (
    'You are a careful coding/task-solving agent. Use the provided tools when needed. ' +
    'When you finish, state the final answer clearly in your last message. ' +
    'If a skill section is present, prefer applying the referenced skills.'
  );
}

function buildGroups(trajectories: readonly RolloutTrajectory[], request: RolloutRequest): RolloutGroup[] {
  const byTask = new Map<string, RolloutTrajectory[]>();
  for (const t of trajectories) {
    const list = byTask.get(t.taskId) ?? [];
    list.push(t);
    byTask.set(t.taskId, list);
  }
  const groups: RolloutGroup[] = [];
  for (const [taskId, cands] of byTask) {
    cands.sort((a, b) => a.candidateIndex - b.candidateIndex);
    groups.push({
      taskId,
      requestId: request.requestId,
      candidates: cands,
      chainId: cands[0]?.chainId,
      conditioning: request.conditioning,
    });
  }
  return groups;
}

function buildChains(groups: readonly RolloutGroup[], chains: readonly ChainedTaskPair[]): RolloutGroup[][] {
  const byChain = new Map<string, RolloutGroup[]>();
  for (const g of groups) {
    if (g.chainId === undefined) continue;
    const list = byChain.get(g.chainId) ?? [];
    list.push(g);
    byChain.set(g.chainId, list);
  }
  return chains
    .map((c) => {
      const list = byChain.get(c.chainId);
      if (list === undefined) return undefined;
      return list.sort((a, b) => {
        const pa = a.candidates[0]?.chainPosition ?? 1;
        const pb = b.candidates[0]?.chainPosition ?? 1;
        return pa - pb;
      });
    })
    .filter((c): c is RolloutGroup[] => c !== undefined);
}

export { RolloutError };
