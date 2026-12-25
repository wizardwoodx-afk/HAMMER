/**
 * TrainingLoop — orchestrates SAGE RL epochs: rollout → verify/reward-shape →
 * group-relative advantage → policy update artifact production (PPO-clip stats
 * for on-policy export mode; prompt/adapter deltas + DPO/SFT JSONL exports for
 * hosted-LLM mode) → eval hooks → checkpointing. SAGE (arXiv:2512.17102),
 * GRPO (arXiv:2402.03300), PPO (arXiv:1707.06347).
 */
import type {
  EpochMetrics,
  ExportConfig,
  ExportManifestEntry,
  GroupAdvantage,
  PolicyUpdate,
  RLContext,
  RolloutRequest,
  RolloutResult,
  RolloutTask,
  RewardBreakdown,
  SFTExample,
  TrainingLoopConfig,
} from '../types.js';
import { TrainingLoopError } from '../errors.js';
import { TrainingLoopConfigSchema, type TrainingLoopConfigInput } from '../schemas.js';
import { RolloutEngine } from '../rollouts/rollout-engine.js';
import { RewardShaper, type ShapedTrajectory, type TaskReferenceInfo } from '../rewards/reward-shaper.js';
import { VerifierRegistry } from '../rewards/verifier-registry.js';
import { RewardSanityChecker } from '../rewards/sanity.js';
import { AdvantageEstimator, rewardsFromBreakdowns } from '../advantage/grpo.js';
import { buildTokenTriples, aggregatePPOStats, computePPOObjective, DEFAULT_PPO_CONFIG, type PPOClipConfig } from './ppo-clip.js';
import { buildPairsFromGroup, DEFAULT_PAIR_CONFIG } from './export/rejection-sampler.js';
import { assembleDpoExport, assembleSftExport, JsonlExportWriter } from './export/jsonl-export.js';
import { CheckpointStore, type CheckpointPayload } from './checkpoint.js';
import { EarlyStopController, EvalHookRegistry } from './early-stopping.js';
import { TrainerMetricsCollector } from './metrics.js';
import { CurriculumScheduler } from '../curriculum/scheduler.js';
import { klDrift } from '../advantage/kl.js';
import { PrioritizedReplayBuffer } from '../replay/prioritized-buffer.js';
import { ReplayError } from '../errors.js';

export interface TrainingLoopDeps {
  readonly ctx: RLContext;
  readonly registry: VerifierRegistry;
  readonly tasks: readonly RolloutTask[];
  readonly config: TrainingLoopConfigInput;
  readonly curriculum?: CurriculumScheduler;
  readonly replay?: PrioritizedReplayBuffer;
  readonly ppo?: PPOClipConfig;
  /** Optional eval runner: returns eval success rate for the epoch. */
  evalRunner?: (tasks: readonly RolloutTask[], epoch: number, signal?: AbortSignal) => Promise<number>;
}

export interface EpochResult {
  readonly epoch: number;
  readonly policyUpdate: PolicyUpdate;
  readonly metrics: EpochMetrics;
  readonly rollouts: RolloutResult;
  readonly stopped: boolean;
  readonly stopReason?: string;
  readonly manifest: readonly ExportManifestEntry[];
  readonly evalHookOutcomes: readonly { id: string; error?: string }[];
  /** True when the PPO-clip approximate KL exceeded 1.5×target (unstable epoch). */
  readonly klFlagged: boolean;
}

export interface TrainingRunSummary {
  readonly epochsCompleted: number;
  readonly finalMetrics: EpochMetrics | undefined;
  readonly bestEpoch: number;
  readonly bestSuccessRate: number;
  readonly stoppedEarly: boolean;
  readonly stopReason?: string;
  readonly manifest: readonly ExportManifestEntry[];
}

let updateCounter = 0;
function nextUpdateId(): string {
  updateCounter += 1;
  return `update-${updateCounter}`;
}

/**
 * The SAGE RL training loop. Runs over a task set supplied directly or via the
 * curriculum scheduler; every epoch emits a full PolicyUpdate artifact set.
 */
export class TrainingLoop {
  readonly config: TrainingLoopConfig;
  private readonly deps: TrainingLoopDeps;
  private readonly engine: RolloutEngine;
  private readonly shaper: RewardShaper;
  private readonly advantage: AdvantageEstimator;
  private readonly metrics = new TrainerMetricsCollector();
  private readonly checkpoints: CheckpointStore;
  private readonly earlyStop: EarlyStopController;
  readonly evalHooks = new EvalHookRegistry();
  private epoch = 0;
  private readonly exportConfig: ExportConfig;

  constructor(deps: TrainingLoopDeps) {
    const parsed = TrainingLoopConfigSchema.safeParse(deps.config);
    if (!parsed.success) {
      throw new TrainingLoopError(`invalid training config: ${parsed.error.message}`);
    }
    this.config = parsed.data as TrainingLoopConfig;
    this.deps = deps;
    this.exportConfig = this.config.export;
    this.engine = new RolloutEngine(deps.ctx);
    this.shaper = new RewardShaper(deps.registry, {}, new RewardSanityChecker());
    this.advantage = new AdvantageEstimator(deps.config.advantage as never);
    this.checkpoints = new CheckpointStore(this.config.checkpoint);
    this.earlyStop = new EarlyStopController(this.config.earlyStop);
  }

  /** Runs the full training loop until maxEpochs / early stop / abort. */
  async run(signal?: AbortSignal): Promise<TrainingRunSummary> {
    while (this.epoch < this.config.maxEpochs) {
      const result = await this.runEpoch(signal);
      if (result.stopped) {
        return this.summarize(result.stopReason, true);
      }
      if (signal?.aborted) {
        return this.summarize('aborted by caller', true);
      }
    }
    return this.summarize(undefined, false);
  }

  /** Runs exactly one epoch. Exposed for step-wise driving and tests. */
  async runEpoch(signal?: AbortSignal): Promise<EpochResult> {
    this.epoch += 1;
    const epochNo = this.epoch;
    const events = this.deps.ctx.events;

    // 1. Task selection: curriculum scheduler when present, else round-robin.
    const tasks = this.selectTasks();

    // 2. Rollouts (GRPO group sampling; budgeted, abortable).
    const request: RolloutRequest = {
      requestId: `epoch-${epochNo}`,
      groupSize: this.config.groupSize,
      tasks,
      sampling: {
        temperature: 0.8,
        topP: 0.95,
        maxTokensPerTurn: 2048,
        timeoutMs: 60_000,
        // Deterministic per-epoch base seed → distinct candidate seeds
        // (base + g) for reproducible GRPO group sampling.
        seed: epochNo,
      },
      maxConcurrency: 8,
      policyVersionId: `epoch-${epochNo}`,
    };
    const rollouts = await this.engine.execute(request, signal);

    // 3. Reward shaping + sanity check (throws on critical hacking flags).
    const taskById = new Map(tasks.map((t) => [t.id, t]));
    const referenceFor = (taskId: string): TaskReferenceInfo | undefined => {
      const t = taskById.get(taskId);
      if (t === undefined) return undefined;
      return {
        taskId,
        answer: t.reference?.answer,
        exactAnswer: t.reference?.answer,
        numericAnswer: t.reference !== undefined && t.reference.answer !== undefined && /^-?\d+(?:\.\d+)?$/.test(t.reference.answer)
          ? Number(t.reference.answer)
          : undefined,
      };
    };
    const breakdowns: RewardBreakdown[] = [];
    for (const group of rollouts.groups) {
      const shaped: ShapedTrajectory[] = await this.shaper.shapeGroup(group, signal, referenceFor(group.taskId));
      breakdowns.push(...shaped.map((s) => s.breakdown));
    }
    this.shaper.sanity.check(breakdowns);

    // 4. Group-relative advantages.
    const rewards = rewardsFromBreakdowns(breakdowns);
    const groupAdvantages: GroupAdvantage[] = rollouts.groups
      .filter((g) => g.candidates.length >= 2)
      .map((g) => this.advantage.estimate({ group: g, rewards }));

    // 5. Policy update artifacts (returns the epoch's export manifest).
    const { update, manifest: epochManifest } = await this.producePolicyUpdate(epochNo, groupAdvantages, breakdowns, rollouts, signal);

    // 6. Metrics + optional eval hooks.
    const klPairs = await this.collectKlPairs(rollouts, signal);
    const metrics = this.metrics.computeEpochMetrics({
      epoch: epochNo,
      trajectories: rollouts.groups.flatMap((g) => g.candidates),
      breakdowns,
      groupAdvantages,
      logprobPairs: klPairs,
      dpoPairsExported: update.dpoPairs.length,
      sftExamplesExported: update.sftExamples.length,
      manifest: epochManifest,
    });

    let stopped = false;
    let stopReason: string | undefined;
    let evalHookOutcomes: { id: string; error?: string }[] = [];
    if (EarlyStopController.isEvalEpoch(epochNo, this.config.evalEveryNEpochs)) {
      const evalResult = await this.runEval(epochNo, tasks, signal);
      evalHookOutcomes = await this.evalHooks.runAll(evalResult);
      const state = this.earlyStop.recordEval(evalResult);
      stopped = state.stopped;
      stopReason = state.stopReason;
    }

    // 7. Checkpointing.
    if (epochNo % this.config.checkpoint.everyNEpochs === 0 || stopped) {
      await this.saveCheckpoint(epochNo, update, metrics);
    }

    events.publish('l2:epoch-complete', { epoch: epochNo, metrics });
    return {
      epoch: epochNo,
      policyUpdate: update,
      metrics,
      rollouts,
      stopped,
      stopReason,
      manifest: this.metrics.getManifest(),
      evalHookOutcomes,
      klFlagged:
        klDrift(klPairs) > 1.5 * this.config.targetKl ||
        aggregatePPOStats(update.ppoStats ?? [], this.config.targetKl).shouldStop,
    };
  }

  /** Resume from the latest checkpoint (or `epoch` if given). */
  async resume(signal?: AbortSignal): Promise<TrainingRunSummary> {
    const latest = await this.checkpoints.latestEpoch();
    if (latest === undefined) {
      throw new TrainingLoopError('no checkpoint available to resume from');
    }
    const ckpt = await this.checkpoints.load(latest);
    this.epoch = ckpt.epoch;
    // Restore metric/reward-curve continuity so post-resume summaries and
    // early-stopping decisions see the full training history.
    this.metrics.restoreHistory(ckpt.metricsHistory);
    return this.run(signal);
  }

  /**
   * Sampled-vs-reference logprob pairs for KL drift monitoring (k3 estimator,
   * arXiv:2402.03300 GRPO reference penalty). Best-effort: trajectories
   * without sampled logprobs are skipped.
   */
  private async collectKlPairs(
    rollouts: RolloutResult,
    signal?: AbortSignal,
  ): Promise<{ sampledLogprobs: readonly number[]; referenceLogprobs?: readonly number[] }[]> {
    const model = this.deps.ctx.model;
    if (model.scoreLogprobs === undefined) return [];
    const pairs: { sampledLogprobs: readonly number[]; referenceLogprobs?: readonly number[] }[] = [];
    for (const traj of rollouts.groups.flatMap((g) => g.candidates)) {
      const sampled = traj.turns.flatMap((t) => (t.tokenLogprobs ?? []));
      if (sampled.length === 0) continue;
      try {
        const reference = await model.scoreLogprobs(traj.turns, 0, signal);
        pairs.push({ sampledLogprobs: sampled, referenceLogprobs: reference.length > 0 ? reference : undefined });
      } catch {
        // Reference scoring is optional telemetry; skip on failure.
      }
    }
    return pairs;
  }

  // -- internals ---------------------------------------------------------------

  private selectTasks(): RolloutTask[] {
    const curriculum = this.deps.curriculum;
    if (curriculum !== undefined) {
      const picks: RolloutTask[] = [];
      const perEpoch = Math.max(1, this.config.rolloutsPerEpoch);
      for (let i = 0; i < perEpoch; i += 1) {
        const decision = curriculum.next(this.deps.tasks);
        const task = this.deps.tasks.find((t) => t.id === decision.taskId);
        if (task !== undefined) picks.push(task);
      }
      return picks;
    }
    const n = Math.min(this.config.rolloutsPerEpoch, this.deps.tasks.length);
    return this.deps.tasks.slice(0, n);
  }

  /**
   * Produces the PolicyUpdate: PPO-clip stats when logprobs are available;
   * DPO/SFT exports otherwise (hosted-LLM mode). Also derives a prompt delta
   * from the highest-advantage winning trajectory (fewshot addition).
   */
  private async producePolicyUpdate(
    epoch: number,
    groupAdvantages: readonly GroupAdvantage[],
    breakdowns: readonly RewardBreakdown[],
    rollouts: RolloutResult,
    signal?: AbortSignal,
  ): Promise<{ update: PolicyUpdate; manifest: ExportManifestEntry[] }> {
    const rewards = rewardsFromBreakdowns(breakdowns);
    const trajById = new Map(rollouts.groups.flatMap((g) => g.candidates).map((t) => [t.trajectoryId, t]));

    // PPO-clip on-policy stats (only where token logprobs exist).
    const ppoStats = [];
    for (const ga of groupAdvantages) {
      for (const entry of ga.entries) {
        const traj = trajById.get(entry.trajectoryId);
        if (traj === undefined) continue;
        const turnsWithLogprobs = traj.turns
          .map((t, turnIndex) => ({ t, turnIndex }))
          .filter((x) => x.t.tokenLogprobs !== undefined && x.t.tokenLogprobs.length > 0);
        if (turnsWithLogprobs.length === 0) continue;
        const refLogprobs = this.deps.ctx.model.scoreLogprobs
          ? await this.deps.ctx.model.scoreLogprobs(traj.turns, turnsWithLogprobs[0].turnIndex, signal)
          : [];
        const stats = turnsWithLogprobs.map(({ t, turnIndex }) => {
          const sampled = t.tokenLogprobs as readonly number[];
          const reference = refLogprobs.length > 0 ? refLogprobs : sampled;
          return {
            trajectoryId: traj.trajectoryId,
            turnIndex,
            tokens: buildTokenTriples(sampled, reference, sampled),
            oldLogprob: sampled.reduce((a, x) => a + x, 0),
          };
        });
        ppoStats.push(computePPOObjective({ turns: stats, advantage: entry, config: this.deps.ppo ?? DEFAULT_PPO_CONFIG }));
      }
    }

    // DPO pair construction (group-contrast on shaped rewards).
    const rawPairs = rollouts.groups.flatMap((g) =>
      buildPairsFromGroup(g, rewards, { ...DEFAULT_PAIR_CONFIG, minGap: this.exportConfig.dpoMinGap }, `epoch${epoch}`),
    );
    const dpoPairs = [...assembleDpoExport(rawPairs, this.exportConfig.maxPairsPerEpoch)];

    // SFT export of winning trajectories.
    const trajToTask = new Map(rollouts.groups.flatMap((g) => g.candidates).map((t) => [t.trajectoryId, t.taskId]));
    const sftCandidates = breakdowns
      .filter((b) => rewards.get(b.trajectoryId)! >= this.exportConfig.sftMinReward)
      .map((b) => {
        const traj = trajById.get(b.trajectoryId);
        return traj === undefined
          ? undefined
          : {
              trajectoryId: b.trajectoryId,
              taskId: trajToTask.get(b.trajectoryId) ?? 'unknown',
              turns: traj.turns,
              reward: b.totalReward,
              skillsUsed: traj.skillsUsed,
            };
      })
      .filter((s): s is NonNullable<typeof s> => s !== undefined);
    const sftExamples: SFTExample[] = [...assembleSftExport(sftCandidates, this.exportConfig.sftMinReward, this.exportConfig.maxPairsPerEpoch)];

    // Write JSONL artifacts.
    const writer = new JsonlExportWriter({ directory: this.exportConfig.directory, fileStem: `dpo-epoch-${epoch}` });
    const manifest: ExportManifestEntry[] = [];
    if (dpoPairs.length > 0) {
      const { payload, count } = writer.serializeDpo(dpoPairs);
      manifest.push(await writer.write('dpo-jsonl', payload, count));
    }
    if (sftExamples.length > 0) {
      const sftWriter = new JsonlExportWriter({ directory: this.exportConfig.directory, fileStem: `sft-epoch-${epoch}` });
      const { payload, count } = sftWriter.serializeSft(sftExamples);
      manifest.push(await sftWriter.write('sft-jsonl', payload, count));
    }

    // Prompt/adapter delta: promote the single best trajectory as a fewshot.
    const bestBreakdown = breakdowns.reduce<RewardBreakdown | undefined>(
      (best, b) => (best === undefined || b.totalReward > best.totalReward ? b : best),
      undefined,
    );
    const promptDelta =
      bestBreakdown !== undefined && bestBreakdown.totalReward >= this.exportConfig.sftMinReward
        ? {
            deltaId: `delta-epoch-${epoch}`,
            kind: 'fewshot-update' as const,
            fewshotAdditions: [
              {
                taskId: trajToTask.get(bestBreakdown.trajectoryId) ?? 'unknown',
                exemplar: summarizeTrajectory(trajById.get(bestBreakdown.trajectoryId)),
              },
            ],
            derivedFromEpoch: epoch,
          }
        : undefined;

    return {
      update: {
        updateId: nextUpdateId(),
        epoch,
        promptDelta,
        ppoStats,
        dpoPairs,
        sftExamples,
        groupAdvantages,
        metrics: this.emptyMetrics(epoch, dpoPairs.length, sftExamples.length, breakdowns.length),
        createdAt: Date.now(),
      },
      manifest,
    };
  }

  private async runEval(epoch: number, tasks: readonly RolloutTask[], signal?: AbortSignal) {
    const evalTasks = this.deps.ctx && this.config.evalTaskIds.length > 0
      ? this.deps.tasks.filter((t) => this.config.evalTaskIds.includes(t.id))
      : tasks;
    if (this.deps.evalRunner !== undefined) {
      const successRate = await this.deps.evalRunner(evalTasks, epoch, signal);
      return { epoch, successRate, meanReward: 0, evalTaskCount: evalTasks.length };
    }
    // Default eval: reuse training rollouts on eval tasks with the same engine.
    const rollouts = await this.engine.execute(
      {
        requestId: `eval-${epoch}`,
        groupSize: this.config.groupSize,
        tasks: evalTasks,
        sampling: { temperature: 0.2, topP: 0.9, maxTokensPerTurn: 2048, timeoutMs: 60_000 },
        maxConcurrency: 8,
        policyVersionId: `eval-epoch-${epoch}`,
      },
      signal,
    );
    const candidates = rollouts.groups.flatMap((g) => g.candidates);
    const successRate = candidates.length === 0 ? 0 : candidates.filter((c) => c.status === 'completed').length / candidates.length;
    return { epoch, successRate, meanReward: 0, evalTaskCount: evalTasks.length };
  }

  private async saveCheckpoint(epoch: number, update: PolicyUpdate, metrics: EpochMetrics): Promise<void> {
    const payload: CheckpointPayload = {
      epoch,
      lastPolicyUpdate: update,
      metricsHistory: [...this.metrics.getEpochHistory()],
      curriculumState: this.deps.curriculum?.exportState() ?? {},
      replayState: this.deps.replay?.exportState() ?? {},
      rngSeed: undefined,
      manifestRefs: this.metrics.getManifest().map((m) => m.path),
    };
    try {
      await this.checkpoints.save(payload);
    } catch (err) {
      throw new ReplayError(`checkpoint save failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private emptyMetrics(epoch: number, dpo: number, sft: number, consumed: number): EpochMetrics {
    return {
      epoch,
      meanReward: 0,
      stdReward: 0,
      successRate: 0,
      skillReuseRate: 0,
      meanSkillBonus: 0,
      meanAdvantage: 0,
      klDrift: 0,
      meanTotalTokens: 0,
      hackingFlagCount: 0,
      dpoPairsExported: dpo,
      sftExamplesExported: sft,
      trajectoriesConsumed: consumed,
      rewardCurve: [],
    };
  }

  private summarize(stopReason: string | undefined, stoppedEarly: boolean): TrainingRunSummary {
    const history = this.metrics.getEpochHistory();
    const best = this.metrics.bestEpoch();
    return {
      epochsCompleted: history.length,
      finalMetrics: history[history.length - 1],
      bestEpoch: best?.epoch ?? -1,
      bestSuccessRate: best?.successRate ?? 0,
      stoppedEarly,
      stopReason,
      manifest: this.metrics.getManifest(),
    };
  }

  /** Exposed for tests/inspection. */
  getMetrics(): readonly EpochMetrics[] {
    return this.metrics.getEpochHistory();
  }

  currentEpoch(): number {
    return this.epoch;
  }
}

/** Compact exemplar text for fewshot deltas. */
function summarizeTrajectory(
  traj: { taskId: string; finalAnswer: string; turns: readonly { role: string; content: string; toolCalls?: readonly { id: string; name: string; argumentsJson: string }[] }[] } | undefined,
): string {
  if (traj === undefined) return '';
  const toolSummary = traj.turns
    .filter((t) => t.role === 'assistant' && t.toolCalls !== undefined)
    .map((t) => `→ ${(t.toolCalls as readonly { name: string }[]).map((c) => c.name).join(', ')}`)
    .join(' ');
  return `Task ${traj.taskId}. Steps: ${toolSummary || 'direct'}. Answer: ${traj.finalAnswer.slice(0, 400)}`;
}

export { };
