/**
 * RecursiveImprovementController — the 4-layer recursive loop driver
 * (survey arXiv:2607.13104 "what to improve / when / how"): schedules L1
 * per-episode reflection, L2 SAGE training epochs, L3 MASS distillation
 * rounds and L4 DGM evolution cycles under shared token budgets, sequential
 * backpressure and explicit cross-layer handoffs (L1 skills feed L2 rollouts;
 * L2/L3 exports feed policy updates; L4 patches are gated and archived).
 */
import type { EventBus as CoreBus } from '../core/eventbus/bus.js';
import { TrainingLoop } from '../l2/trainer/training-loop.js';
import { VerifierRegistry } from '../l2/rewards/verifier-registry.js';
import type {
  EventBus,
  RLContext,
  RolloutTask,
  TrainingLoopConfigInput,
} from '../l2/index.js';
import { L3Engine } from '../l3/l3-engine.js';
import type { Task as L3Task, Trajectory as L3Trajectory } from '../l3/base.js';
import { SafetyEngine } from '../safety/safety-engine.js';
import { RsiralsAgent } from './agent-core.js';
import { adaptCoreModelToRL, adaptCoreModelToL3, adaptL1SkillsToRL } from './adapters.js';
import type {
  CycleResult,
  ImprovementDecision,
  ImprovementSignals,
  LayerKind,
  LayerRunner,
} from './ports.js';

/** Controller configuration (all budgets are config-frozen, never agent-chosen). */
export interface ImprovementLoopConfig {
  /** Run an L1 cycle after this many new episodes. */
  l1EveryEpisodes: number;
  /** Failure streak that forces an L1 reflection cycle. */
  l1FailureStreak: number;
  /** New skills that must accumulate before an L2 training epoch is worth it. */
  l2MinNewSkills: number;
  /** L2 export manifests that accumulate before an L3 distillation round. */
  l3MinExports: number;
  /** Cycles without an accepted L4 patch before evolution is prioritized. */
  l4StagnationWindow: number;
  /** Hard token budget shared across all layers. */
  tokenBudget: number;
  /** Max cycles executed by one runAuto() call. */
  maxCyclesPerRun: number;
}

export const DEFAULT_IMPROVEMENT_CONFIG: ImprovementLoopConfig = {
  l1EveryEpisodes: 5,
  l1FailureStreak: 3,
  l2MinNewSkills: 1,
  l3MinExports: 1,
  l4StagnationWindow: 6,
  tokenBudget: 500_000,
  maxCyclesPerRun: 12,
};

export interface ImprovementLoopDeps {
  agent: RsiralsAgent;
  gate: SafetyEngine;
  bus?: CoreBus;
  config?: Partial<ImprovementLoopConfig>;
  /** Override individual layer runners (tests inject deterministic fakes). */
  runners?: Partial<Record<LayerKind, LayerRunner>>;
  /** L2 training tasks (curriculum seeds + episode-derived tasks). */
  l2Tasks?: readonly RolloutTask[];
  /** L2 training loop config overrides. */
  l2Config?: Partial<TrainingLoopConfigInput>;
  /** L3 distillation tasks. */
  l3Tasks?: readonly L3Task[];
}

// ---- default L2 runner ---------------------------------------------------------

function defaultVerifierRegistry(): VerifierRegistry {
  const registry = new VerifierRegistry();
  registry.register({
    id: 'v-task',
    kind: 'task-success',
    options: { mustInclude: [], mustNotInclude: [], numericTolerance: 1e-6 },
    weight: 1,
    gating: true,
    enabled: true,
  });
  registry.register({
    id: 'v-format',
    kind: 'trajectory-format',
    options: { minTurns: 1, maxTurns: 16, requireValidToolJson: true, requireSaneAlternation: true, requireFinalAnswer: true, requireToolUse: false },
    weight: 0.5,
    gating: false,
    enabled: true,
  });
  return registry;
}

function defaultTrainingConfig(dir: string | null, over: Partial<TrainingLoopConfigInput> = {}): TrainingLoopConfigInput {
  const exportDir = dir ? `${dir}/l2-exports` : './artifacts/l2-exports';
  const ckptDir = dir ? `${dir}/l2-checkpoints` : './artifacts/l2-checkpoints';
  return {
    maxEpochs: 2,
    groupSize: 4,
    rolloutsPerEpoch: 2,
    evalEveryNEpochs: 1,
    evalTaskIds: [],
    advantage: { variant: 'grpo-std-norm', stdEpsilon: 1e-6, discountGamma: 0.99, lengthNormExponent: 0, klCoefficient: 0, klEpsilon: 1e-6 },
    ppoClipEpsilon: 0.2,
    valueLossCoefficient: 0.5,
    entropyBonusCoefficient: 0.01,
    targetKl: 0.05,
    earlyStop: { enabled: false, patience: 3, minDelta: 0.01 },
    export: { directory: exportDir, sftMinReward: 0.8, dpoMinGap: 0.3, rejectionSamplingRounds: 2, maxPairsPerEpoch: 16 },
    checkpoint: { directory: ckptDir, everyNEpochs: 1, keepLast: 2 },
    ...over,
  };
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Build the default L2 runner: one bounded SAGE training epoch campaign. */
export function defaultL2Runner(deps: ImprovementLoopDeps): LayerRunner {
  const agent = deps.agent;
  const tasks = deps.l2Tasks ?? [];
  return {
    layer: 'l2',
    estimateTokens() {
      return 20_000 * Math.max(1, tasks.length);
    },
    async run(_signals, signal) {
      if (tasks.length === 0) {
        return { accepted: false, artifacts: [], tokensUsed: 0, detail: 'no L2 tasks configured' };
      }
      const ctx: RLContext = {
        model: adaptCoreModelToRL(agent.model),
        skills: adaptL1SkillsToRL(agent.l1),
        events: agent.bus as EventBus,
        rng: (seed?: number) => mulberry32(seed ?? 42),
      };
      const loop = new TrainingLoop({
        ctx,
        registry: defaultVerifierRegistry(),
        tasks,
        config: defaultTrainingConfig((agent as unknown as { dataDir: string | null }).dataDir, deps.l2Config),
      });
      const summary = await loop.run(signal);
      const artifacts = summary.manifest.map((m) => m.path);
      const tokens = summary.finalMetrics ? Math.round(summary.finalMetrics.trajectoriesConsumed) : 0;
      return {
        accepted: summary.epochsCompleted > 0,
        artifacts,
        tokensUsed: tokens,
        detail: `${summary.epochsCompleted} epoch(s), best success ${(summary.bestSuccessRate * 100).toFixed(0)}%`,
      };
    },
  };
}

/** Build the default L3 runner: curation + skill-KD over recent episodes. */
export function defaultL3Runner(deps: ImprovementLoopDeps): LayerRunner {
  const agent = deps.agent;
  const tasks = deps.l3Tasks ?? [];
  return {
    layer: 'l3',
    estimateTokens() {
      return 8_000 * Math.max(1, tasks.length);
    },
    async run(_signals, signal) {
      void signal;
      const records = agent.l1.episodeIndex.query({ limit: 20, sortBy: 'recency' });
      if (records.length === 0) {
        return { accepted: false, artifacts: [], tokensUsed: 0, detail: 'no episodes to distill' };
      }
      const trajectories: L3Trajectory[] = records.map((ep) => ({
        id: ep.id,
        taskId: ep.id,
        steps: ep.steps.map((s) => ({
          index: s.index,
          role: s.kind,
          action: s.toolName ?? s.kind,
          observation: s.kind === 'observation' ? s.content : undefined,
          thought: s.kind === 'thought' ? s.content : undefined,
          tokensIn: s.tokensIn,
          tokensOut: s.tokensOut,
        })),
        outcome: {
          success: ep.outcome === 'success',
          score: ep.outcome === 'success' ? 1 : ep.outcome === 'partial' ? 0.4 : 0,
        },
        tokensSpent: ep.totalTokensIn + ep.totalTokensOut,
        createdAt: Date.parse(ep.endedAt ?? ep.startedAt) || Date.now(),
      }));
      const l3Tasks: L3Task[] = tasks.length > 0
        ? [...tasks]
        : trajectories.slice(0, 10).map((t) => ({ id: t.taskId, description: `distill ${t.id}` }));
      // L3 uses the same model port as the agent run loop.
      const engine = new L3Engine(
        adaptCoreModelToL3(agent.model),
        agent.bus as never,
        {
          budget: { totalTokens: 200_000, warningRatio: 0.8 },
          messageBudget: { maxMessages: 96, maxRounds: 8, maxTokens: 50_000 },
          baselineTokensPerTask: 2_000,
          search: {
            generations: 2, populationSize: 4, eliteK: 1, tournamentSize: 2,
            mutationRate: 0.3, crossoverRate: 0.2, baselineEfficiency: 1,
            targetEfficiencyRatio: [1.2, 1.6],
          },
        },
      );
      const curation = await engine.curateTrajectories(trajectories, l3Tasks);
      const kept = curation.winners.length;
      return {
        accepted: kept > 0,
        artifacts: curation.winners.map((t) => t.id),
        tokensUsed: trajectories.reduce((s, t) => s + t.tokensSpent, 0),
        detail: `curated ${kept}/${trajectories.length} trajectories (${curation.rejected.length} rejected)`,
      };
    },
  };
}

/** Build the default L1 runner: promote draft skills + periodic jobs. */
export function defaultL1Runner(deps: ImprovementLoopDeps): LayerRunner {
  const agent = deps.agent;
  return {
    layer: 'l1',
    estimateTokens() {
      return 4_000;
    },
    async run(_signals, signal) {
      const promoted = await agent.l1.promoteDraftSkills(signal);
      await agent.l1.runPeriodicJobs(signal);
      return {
        accepted: promoted > 0,
        artifacts: promoted > 0 ? [`promoted:${promoted}`] : [],
        tokensUsed: 0,
        detail: promoted > 0 ? `promoted ${promoted} draft skill(s)` : 'no draft skills ready for promotion',
      };
    },
  };
}

/** Build the default L4 runner: one gated evolution iteration on the harness. */
export function defaultL4Runner(deps: ImprovementLoopDeps): LayerRunner {
  const agent = deps.agent;
  return {
    layer: 'l4',
    estimateTokens() {
      return 30_000;
    },
    async run(_signals, signal) {
      const summary = await agent.evolveHarness({ iterations: 1, proposalsPerIteration: 1, signal, adoptChampion: true });
      const last = summary.iterations[summary.iterations.length - 1];
      const tokens = (last?.proposalTokens ?? 0) + (last?.evaluationTokens ?? 0);
      const artifacts = summary.iterations.flatMap((i) => (i.childVariantId ? [i.childVariantId] : []));
      return {
        accepted: summary.championId !== null && last?.outcome === 'accepted',
        artifacts,
        tokensUsed: tokens,
        detail: `${summary.iterations.length} iteration(s); champion=${summary.championId ?? 'none'}`,
      };
    },
  };
}

// ---- the controller -------------------------------------------------------------

/**
 * The controller. One instance per agent; owns cycle counters, the shared
 * token budget, sequential backpressure and the what/when/how decision policy.
 */
export class RecursiveImprovementController {
  readonly config: ImprovementLoopConfig;
  private readonly runners: Record<LayerKind, LayerRunner>;
  private cycleCounter = 0;
  private tokensUsed = 0;
  private episodesAtLastL1 = 0;
  private failureStreak = 0;
  private skillsSinceL2 = 0;
  private pendingL2Exports = 0;
  private pendingL3Exports = 0;
  private cyclesSinceL4 = 0;
  private stagnationCount = 0;
  private busy = false;
  private readonly history: CycleResult[] = [];

  constructor(private readonly deps: ImprovementLoopDeps) {
    this.config = { ...DEFAULT_IMPROVEMENT_CONFIG, ...deps.config };
    this.runners = {
      l1: deps.runners?.l1 ?? defaultL1Runner(deps),
      l2: deps.runners?.l2 ?? defaultL2Runner(deps),
      l3: deps.runners?.l3 ?? defaultL3Runner(deps),
      l4: deps.runners?.l4 ?? defaultL4Runner(deps),
    };
  }

  /** Observe one finished agent episode (call after each runTask). */
  onEpisode(outcome: 'success' | 'failure' | 'partial', skillsCreated: number, exportCount = 0): void {
    if (outcome === 'failure') {
      this.failureStreak++;
      this.stagnationCount = 0; // failures are a reflection signal, not stagnation
    } else {
      this.failureStreak = 0;
      // Improvement stagnation (survey arXiv:2607.13104 §5): consecutive
      // successful episodes that produced no new skill mean the harness, not
      // the task, is the bottleneck — raises L4 priority.
      if (skillsCreated === 0) this.stagnationCount++;
      else this.stagnationCount = 0;
    }
    this.skillsSinceL2 += skillsCreated;
    if (exportCount > 0) this.pendingL2Exports += exportCount;
  }

  /** Current signals snapshot fed to the decision policy. */
  signals(): ImprovementSignals {
    return {
      episodesSinceLastL1: this.episodeCount() - this.episodesAtLastL1,
      failureStreak: this.failureStreak,
      skillsCreatedSinceL2: this.skillsSinceL2,
      pendingL2Exports: this.pendingL2Exports,
      pendingL3Exports: this.pendingL3Exports,
      iterationsSinceLastL4: this.cyclesSinceL4,
      tokensRemaining: Math.max(0, this.config.tokenBudget - this.tokensUsed),
      stagnationCount: this.stagnationCount,
    };
  }

  /**
   * The decision policy (survey arXiv:2607.13104): WHAT (layer + artifact),
   * WHEN (triggering signals), HOW (bounded cycle scope). Highest-scoring
   * candidate wins; ties prefer earlier layers (cheap before expensive).
   */
  decideNext(): ImprovementDecision {
    const s = this.signals();
    const cycle = this.cycleCounter + 1;
    const candidates: Array<{ layer: LayerKind; score: number; what: string; when: string[]; how: string }> = [
      {
        layer: 'l1',
        score:
          // Any failure streak warrants reflection; the full window escalates it.
          (s.failureStreak >= this.config.l1FailureStreak ? 1.0 : s.failureStreak > 0 ? 0.9 : 0) +
          (s.episodesSinceLastL1 >= this.config.l1EveryEpisodes ? 0.6 : 0) +
          s.episodesSinceLastL1 / (this.config.l1EveryEpisodes * 10),
        what: 'reflection → skill extraction/promotion',
        when: [
          ...(s.failureStreak >= this.config.l1FailureStreak ? [`failure-streak≥${this.config.l1FailureStreak}`] : []),
          ...(s.episodesSinceLastL1 >= this.config.l1EveryEpisodes ? [`episodes-since-l1≥${this.config.l1EveryEpisodes}`] : []),
        ],
        how: 'promote draft skills with reuse evidence; run periodic failure analysis',
      },
      {
        layer: 'l2',
        score:
          (s.skillsCreatedSinceL2 >= this.config.l2MinNewSkills ? 0.8 : 0) +
          Math.min(0.4, s.pendingL2Exports * 0.1),
        what: 'policy update via GRPO epochs on skill-conditioned rollouts',
        when: [
          ...(s.skillsCreatedSinceL2 >= this.config.l2MinNewSkills ? [`new-skills≥${this.config.l2MinNewSkills}`] : []),
          ...(s.pendingL2Exports > 0 ? [`pending-exports=${s.pendingL2Exports}`] : []),
        ],
        how: 'bounded TrainingLoop epochs over the L1-seeded task set',
      },
      {
        layer: 'l3',
        score:
          (s.pendingL2Exports >= this.config.l3MinExports ? 0.7 : 0) +
          Math.min(0.3, s.pendingL3Exports * 0.1),
        what: 'trajectory curation + distillation round',
        when: [`pending-l2-exports=${s.pendingL2Exports}≥${this.config.l3MinExports}`],
        how: 'curate recent episodes, distill winners into the skill library',
      },
      {
        layer: 'l4',
        score:
          // Stagnation escalates evolution, but cheap layers (L1–L3) still go
          // first unless stagnation is severe (≥ 2× window).
          (s.stagnationCount >= this.config.l4StagnationWindow * 2 ? 0.95 : s.stagnationCount >= this.config.l4StagnationWindow ? 0.65 : 0) +
          (this.cyclesSinceL4 >= this.config.l4StagnationWindow ? 0.4 : 0),
        what: 'harness evolution (propose → gate → evaluate → archive)',
        when: [
          ...(s.stagnationCount >= this.config.l4StagnationWindow ? [`stagnation≥${this.config.l4StagnationWindow}`] : []),
          ...(this.cyclesSinceL4 >= this.config.l4StagnationWindow ? [`cycles-since-l4≥${this.config.l4StagnationWindow}`] : []),
        ],
        how: 'one DGM iteration against the frozen benchmark gates',
      },
    ];
    const eligible = candidates.filter((c) => c.score > 0.2);
    if (eligible.length === 0) {
      return { cycle, layer: 'none', what: 'nothing', when: ['no improvement signal crossed its threshold'], how: 'idle', score: 0 };
    }
    const affordable = eligible.filter((c) => this.runners[c.layer].estimateTokens(s) <= s.tokensRemaining);
    if (affordable.length === 0) {
      const cheapest = Math.min(...eligible.map((c) => this.runners[c.layer].estimateTokens(s)));
      return { cycle, layer: 'none', what: 'nothing', when: [`token budget exhausted (need ≥${cheapest}, remaining ${s.tokensRemaining})`], how: 'idle', score: 0 };
    }
    const best = affordable.sort((a, b) => b.score - a.score || a.layer.localeCompare(b.layer))[0]!;
    return {
      cycle,
      layer: best.layer,
      what: best.what,
      when: best.when,
      how: best.how,
      score: Number(best.score.toFixed(3)),
    };
  }

  /** Execute one improvement cycle for a layer through the safety gate. */
  async runCycle(layer: LayerKind, signal?: AbortSignal): Promise<CycleResult> {
    if (this.busy) {
      throw new Error('improvement controller is busy (sequential backpressure)');
    }
    this.busy = true;
    const t0 = Date.now();
    this.cycleCounter++;
    const cycle = this.cycleCounter;
    const decision = this.decideNext();
    const runner = this.runners[layer];
    const gateAction = {
      l1: { kind: 'skill-promote' as const, name: 'l1.promote-drafts' },
      l2: { kind: 'tool-call' as const, name: 'l2.train-epochs' },
      l3: { kind: 'tool-call' as const, name: 'l3.distill-round' },
      l4: { kind: 'patch-apply' as const, name: 'l4.evolve-harness' },
    }[layer];

    this.deps.bus?.publish('agent.improvement.started', { cycle, layer, reason: decision.when.join(', ') }, { skipValidation: true });

    // Every improvement cycle routes through the SafetyGate (fail-closed).
    const gateDecision = await this.deps.gate.evaluateAction({
      traceId: `cycle-${cycle}`,
      actor: { type: 'agent', id: 'rsirals-agent' },
      action: { kind: gateAction.kind, name: gateAction.name, params: { summary: decision.what }, context: {} },
    });

    const allowed = gateDecision.verdict === 'allowed' || gateDecision.verdict === 'approved-executed';
    let result: Awaited<ReturnType<LayerRunner['run']>>;
    if (!allowed) {
      result = { accepted: false, artifacts: [], tokensUsed: 0, detail: `safety gate: ${gateDecision.verdict}` };
    } else {
      try {
        result = await runner.run(this.signals(), signal);
      } catch (err) {
        if (signal?.aborted) {
          this.busy = false;
          throw err;
        }
        result = { accepted: false, artifacts: [], tokensUsed: 0, detail: `runner error: ${err instanceof Error ? err.message : String(err)}` };
      }
    }

    // Bookkeeping: budgets, handoff counters, stagnation.
    this.tokensUsed += result.tokensUsed;
    if (layer === 'l1') {
      this.episodesAtLastL1 = this.episodeCount();
      this.failureStreak = 0;
    } else if (layer === 'l2') {
      this.skillsSinceL2 = 0;
      if (result.artifacts.length > 0) this.pendingL2Exports += result.artifacts.length;
    } else if (layer === 'l3') {
      this.pendingL2Exports = 0;
      if (result.accepted) this.pendingL3Exports++;
    } else {
      this.cyclesSinceL4 = 0;
      if (result.accepted) this.stagnationCount = 0;
      else this.stagnationCount++;
    }
    if (layer !== 'l4') this.cyclesSinceL4++;

    const cycleResult: CycleResult = {
      cycle,
      layer,
      decision: { ...decision, layer, cycle },
      accepted: result.accepted,
      artifacts: result.artifacts,
      tokensUsed: result.tokensUsed,
      durationMs: Date.now() - t0,
      gate: gateDecision,
      detail: result.detail,
    };
    this.history.push(cycleResult);
    this.deps.bus?.publish('agent.improvement.completed', {
      cycle,
      layer,
      accepted: result.accepted,
      tokens: result.tokensUsed,
      detail: result.detail,
      gate: { verdict: gateDecision.verdict, stage: gateDecision.stage },
    }, { skipValidation: true });
    this.busy = false;
    return cycleResult;
  }

  /**
   * Autonomous run: decide → execute until no layer scores above threshold,
   * the cycle cap hits, the budget drains, or the signal aborts.
   */
  async runAuto(options: { maxCycles?: number; signal?: AbortSignal } = {}): Promise<CycleResult[]> {
    const max = options.maxCycles ?? this.config.maxCyclesPerRun;
    const executed: CycleResult[] = [];
    for (let i = 0; i < max; i++) {
      options.signal?.throwIfAborted();
      const decision = this.decideNext();
      if (decision.layer === 'none') break;
      executed.push(await this.runCycle(decision.layer, options.signal));
    }
    return executed;
  }

  /** Read-only cycle history (dashboards + explainability). */
  cycleHistory(): readonly CycleResult[] {
    return this.history;
  }

  get tokensConsumed(): number {
    return this.tokensUsed;
  }

  private episodeCount(): number {
    return this.deps.agent.l1.episodeIndex.size;
  }
}
