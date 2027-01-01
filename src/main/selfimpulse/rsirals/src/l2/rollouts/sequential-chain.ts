/**
 * Sequential (chained-task) rollout helpers per SAGE (arXiv:2512.17102):
 * builds q¹→q² chains, distills the skill from the winning q¹ candidate and
 * re-conditions q² rollouts on it, so Eq.1's reuse bonus is measurable.
 */
import type {
  ChainedTaskPair,
  RLContext,
  RolloutGroup,
  RolloutResult,
  RolloutSamplingConfig,
  SkillConditioning,
  RolloutTrajectory,
} from '../types.js';
import { RolloutEngine, type RolloutEngineOptions } from './rollout-engine.js';
import { extractSkillsUsed } from './skill-conditioning.js';

export interface SequentialChainOptions extends RolloutEngineOptions {
  /** Retrieval depth when distilling which skill to carry from q¹. */
  distillTopK?: number;
  /** Score threshold for a q¹ skill to be carried into q² conditioning. */
  distillMinScore?: number;
}

/**
 * ChainRunner executes the two-phase SAGE rollout:
 *  Phase 1: G candidates on q¹.
 *  Phase 2: distill skill from best q¹ trajectory (success required), then
 *           G candidates on q² conditioned on that skill.
 * The reward shaper later grants the Eq.1 bonus only when q² both reuses and
 * succeeds.
 */
export class SequentialChainRunner {
  private readonly engine: RolloutEngine;
  private readonly ctx: RLContext;
  private readonly opts: SequentialChainOptions;

  constructor(ctx: RLContext, opts: SequentialChainOptions = {}) {
    this.ctx = ctx;
    this.opts = { distillTopK: 3, distillMinScore: 0.5, ...opts };
    this.engine = new RolloutEngine(ctx, opts);
  }

  async runChains(
    chains: readonly ChainedTaskPair[],
    groupSize: number,
    sampling: RolloutSamplingConfig,
    opts: { maxConcurrency: number; requestId: string; policyVersionId?: string },
    signal?: AbortSignal,
  ): Promise<RolloutResult> {
    const allGroups: RolloutGroup[] = [];
    const chainGroups: RolloutGroup[][] = [];

    for (const chain of chains) {
      // Phase 1 — q¹ group.
      const phase1 = await this.engine.execute(
        {
          requestId: `${opts.requestId}:${chain.chainId}:p1`,
          groupSize,
          tasks: [chain.first],
          sampling,
          maxConcurrency: opts.maxConcurrency,
          policyVersionId: opts.policyVersionId,
        },
        signal,
      );
      const g1 = phase1.groups[0];
      if (g1 === undefined) continue;
      allGroups.push(g1);

      // Distill skill from the best successful q¹ candidate.
      const distilled = await this.distillSkill(g1, chain);
      const conditioning: SkillConditioning | undefined =
        distilled === undefined
          ? undefined
          : { skills: [distilled] as unknown as import('../../core/index.js').Skill[], mode: 'system-prompt', retrievalId: `chain:${chain.chainId}` };

      // Phase 2 — q² group, skill-conditioned when distillation succeeded.
      const phase2 = await this.engine.execute(
        {
          requestId: `${opts.requestId}:${chain.chainId}:p2`,
          groupSize,
          tasks: [chain.second],
          chains: undefined,
          sampling,
          maxConcurrency: opts.maxConcurrency,
          policyVersionId: opts.policyVersionId,
          conditioning,
        },
        signal,
      );
      const g2 = phase2.groups[0];
      if (g2 === undefined) continue;
      allGroups.push(g2);
      chainGroups.push([g1, g2]);
    }

    return {
      requestId: opts.requestId,
      groups: allGroups,
      chains: chainGroups,
      accounting: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
      aborted: false,
      stats: {
        trajectoriesRequested: chains.length * groupSize * 2,
        trajectoriesCompleted: countStatus(allGroups, 'completed'),
        trajectoriesSalvaged: countStatus(allGroups, 'salvaged'),
        trajectoriesFailed:
          countStatus(allGroups, 'model-error') + countStatus(allGroups, 'aborted'),
        timeouts: countStatus(allGroups, 'timeout'),
        wallClockMs: 0,
      },
    };
  }

  /**
   * Extracts the skill to carry from q¹: the winning trajectory's own tool
   * invocations are the strongest signal; otherwise an L1 retrieval against
   * q²'s prompt supplies candidate skills.
   */
  private async distillSkill(
    group: RolloutGroup,
    chain: ChainedTaskPair,
  ): Promise<{ id: string; name: string; body?: string; description?: string } | undefined> {
    const winner = bestCandidate(group.candidates);
    if (winner !== undefined) {
      const used = extractSkillsUsed(winner.turns);
      if (used.length > 0) {
        return {
          id: used[0],
          name: used[0],
          description: `Skill actually used while solving ${chain.first.id}`,
        };
      }
    }
    // Fallback: retrieve a skill for q²'s prompt from the L1 library.
    return this.retrieveForSecond(chain);
  }

  private async retrieveForSecond(
    chain: ChainedTaskPair,
  ): Promise<{ id: string; name: string; body?: string; description?: string } | undefined> {
    // The retrieval port is async: awaiting it is what makes the fallback real.
    try {
      const entries = await this.ctx.skills.retrieve(chain.second.prompt, this.opts.distillTopK ?? 3);
      return entries
        .filter((e) => (e.skill.utility ?? 0) >= (this.opts.distillMinScore ?? 0.5))
        .map((e) => ({
          id: e.skill.id,
          name: e.skill.name,
          body: e.skill.body,
          description: e.skill.description,
        }))[0];
    } catch {
      return undefined;
    }
  }
}

export function bestCandidate(candidates: readonly RolloutTrajectory[]): RolloutTrajectory | undefined {
  const completed = candidates.filter((c) => c.status === 'completed');
  if (completed.length === 0) return undefined;
  return completed.reduce((best, c) =>
    c.totalTokens < best.totalTokens ? c : best,
  );
}

function countStatus(groups: readonly RolloutGroup[], status: RolloutTrajectory['status']): number {
  return groups.reduce(
    (acc, g) => acc + g.candidates.filter((c) => c.status === status).length,
    0,
  );
}
