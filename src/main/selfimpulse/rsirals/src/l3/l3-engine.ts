// L3Engine: MASS orchestration hub — wires SubAgentTeam, workflow search,
// curation, distillation, and SKILL-KD behind budget guardrails with hard
// token stops; all activity flows through the typed EventBus.

import { checkAbort, newId } from './base.js';
import { toRsiralsError } from './errors.js';
import type { Task, Trajectory } from './base.js';
import type { EventBus } from './eventbus.js';
import type { ModelClient, SkillLibrary, EpisodeStore, RolloutEngine, Verifier } from './ports.js';
import type { BudgetConfig, TokenSource } from './budget.js';
import { BudgetGuard } from './budget.js';
import { SubAgentTeam } from './teams/sub-agent-team.js';
import { JsonlEpisodeStore } from './teams/rollout-recorder.js';
import { WorkflowSearch } from './search/workflow-search.js';
import type { WorkflowSearchResult } from './search/workflow-search.js';
import { TeamRolloutToTrajectory } from './engine-adapters.js';
import { TrajectoryCurator } from './curation/trajectory-curator.js';
import { DistillationPipeline } from './distill/pipeline.js';
import type { DistillationPipelineOptions } from './distill/pipeline.js';
import { DistillJobRunner } from './distill/job-runner.js';
import type { JobState } from './distill/job-runner.js';
import { SkillKdWriter } from './skill-kd/writer.js';
import type { SkillKdWriteResult } from './skill-kd/writer.js';
import type { TeamMessageBudget, CurationResult, SearchConfig, TeamTopology } from './types.js';

export interface L3EngineConfig {
  readonly budget: BudgetConfig;
  readonly messageBudget: TeamMessageBudget;
  readonly baselineTokensPerTask: number;
  readonly search: SearchConfig;
  readonly distillation?: Partial<DistillationPipelineOptions>;
  readonly episodeStorePath?: string;
}

export interface RunTeamOptions {
  readonly taskId: string;
  readonly taskDescription: string;
  readonly expected?: string;
}

export class L3Engine {
  readonly engineId: string;
  private readonly budget: BudgetGuard;
  private readonly episodes: EpisodeStore;
  private team: SubAgentTeam;

  constructor(
    private readonly model: ModelClient,
    private readonly bus: EventBus,
    private readonly config: L3EngineConfig,
    episodes?: EpisodeStore,
  ) {
    this.engineId = newId('l3engine');
    this.budget = new BudgetGuard(config.budget, (event, used, limit, reason) => {
      if (event === 'warning') bus.emit('l3/budget.warning', { used, limit });
      else bus.emit('l3/budget.stop', { used, limit, reason });
    });
    this.episodes = episodes ?? new JsonlEpisodeStore({ path: config.episodeStorePath });
    this.team = new SubAgentTeam(
      defaultTeamTopology(config),
      model,
      bus,
      { budget: config.messageBudget },
      undefined,
      this.episodes,
    );
  }

  /** Direct team rollout on a task with the current champion workflow. */
  async runTeamTask(input: RunTeamOptions, signal?: AbortSignal): Promise<Trajectory> {
    checkAbort(signal);
    this.assertBudget();
    const rollout = await this.team.run(input, signal);
    this.budget.charge(rollout.tokensSpent, `team:${input.taskId}`);
    return TeamRolloutToTrajectory(rollout, input.taskDescription);
  }

  /** MASS workflow search over the task batch; installs the champion workflow. */
  async searchWorkflows(tasks: readonly Task[], signal?: AbortSignal): Promise<WorkflowSearchResult> {
    checkAbort(signal);
    this.assertBudget();
    const search = new WorkflowSearch(this.model, this.bus, {
      config: this.config.search,
      budget: this.config.messageBudget,
      baselineTokensPerTask: this.config.baselineTokensPerTask,
      tasks,
    });
    const result = await search.run(signal);
    // Charge measured champion tokens to the engine budget (per-generation
    // evaluations dominate cost; we book the champion's measured spend as the
    // conservative floor for the search itself).
    this.budget.charge(result.champion.evaluation.tokensPerTask * tasks.length, 'workflow-search');
    const champion = result.champion.genome;
    this.team.setTopology({
      kind: champion.topology,
      roles: champion.roles,
      edges: champion.edges,
      answerRoles: champion.answerRoles,
      templates: champion.templates.map((t) => ({ ...t })),
    });
    return result;
  }

  /** Curation over a trajectory corpus. */
  async curateTrajectories(trajectories: readonly Trajectory[], tasks: readonly Task[], verifier?: Verifier): Promise<CurationResult> {
    this.assertBudget();
    const curator = new TrajectoryCurator(this.bus);
    return curator.curate(trajectories, tasks, verifier);
  }

  /** Full distillation job (iterate N times with acceptance gating). */
  async runDistillation(
    tasks: readonly Task[],
    rollouts: RolloutEngine,
    verifier?: Verifier,
    iterations = 1,
    outputDir = './artifacts/l3',
    signal?: AbortSignal,
  ): Promise<JobState> {
    checkAbort(signal);
    this.assertBudget();
    const pipeline = new DistillationPipeline(this.model, rollouts, verifier, this.bus, {
      outputDir,
      job: { minImprovement: 0.02, maxRetriesPerStage: 2, sftMinCount: 1, dpoMinCount: 0 },
      ...this.config.distillation,
    });
    const runner = new DistillJobRunner(pipeline, this.bus, { iterations });
    return runner.runJob(tasks, signal);
  }

  /** SKILL-KD: distill winners into the L1 skill library through the port. */
  async distillSkills(
    winners: readonly Trajectory[],
    library: SkillLibrary,
    negativesByTask: ReadonlyMap<string, readonly Trajectory[]> = new Map(),
  ): Promise<SkillKdWriteResult> {
    this.assertBudget();
    const writer = new SkillKdWriter(library, this.bus, {
      minClusterSize: 1,
      maxSkills: 20,
      similarityThreshold: 0.55,
    });
    return writer.distillSkills(winners, negativesByTask);
  }

  /** Swap in an explicit team topology (harness evolution hook). */
  setTeamTopology(topology: Parameters<SubAgentTeam['setTopology']>[0]): void {
    this.team.setTopology(topology);
  }

  /** The currently installed champion topology. */
  get currentTopology(): TeamTopology {
    return this.team.currentTopology;
  }

  budgetSnapshot(): ReturnType<TokenSource['snapshot']> {
    return this.budget.snapshot();
  }

  usageBySource(): Readonly<Record<string, number>> {
    return this.budget.usageBySource();
  }

  episodeCount(): Promise<number> {
    return this.episodes.query({}).then((r) => r.length);
  }

  /** Hard stop: refuse to start new work once the token cap is reached. */
  private assertBudget(): void {
    if (this.budget.snapshot().exhausted) {
      throw toRsiralsError(new Error('L3 engine budget exhausted; hard stop engaged'));
    }
  }
}

function defaultTeamTopology(config: L3EngineConfig) {
  // Minimal safe default: single executor role answering directly.
  return {
    kind: 'custom' as const,
    roles: [
      { name: 'executor', systemPrompt: 'You are the executor. Solve the task and give the final answer.', maxOutputTokens: 512, canMessage: ['executor'] },
    ],
    edges: [],
    answerRoles: ['executor'],
    templates: [{ id: newId('tpl'), role: 'executor', template: 'Task: {task}\nConversation:\n{history}\nAs {role}, answer directly.' }],
  };
}
