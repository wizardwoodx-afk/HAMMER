/**
 * L1Engine — orchestrates the Reflect/Memory/Skill layer: on episode end it
 * records the episode, runs post-episode reflection, extracts/updates skills
 * (SAGE Usage → Generation → Update → Save + EDGE lifecycle), writes memory
 * (replay + long-term lessons), and emits typed events on the EventBus.
 * Also exposes pre-rollout guidance pack assembly and periodic jobs.
 */
import type { ModelClient, EmbeddingProvider, L1EventBus as EventBus } from './ports.js';
import { EngineAbortedError } from './errors.js';
import { nowIso, clamp } from './utils.js';
import type { EpisodeRecord, EpisodeStore } from './episodes/index.js';
import { EpisodeIndex } from './episodes/index.js';
import { EpisodeCompactor } from './episodes/lifecycle.js';
import {
  PostEpisodeReflector,
  FailureAnalyzer,
  CreditAssigner,
  ReflectionScheduler,
  type SchedulerConfig,
  type SchedulerEvents,
  type ReflectionStore,
} from './reflection/index.js';
import type { SkillProposal } from './reflection/skill-candidate.js';
import {
  SkillRegistry,
  SkillRetriever,
  SkillUsageTracker,
  SkillGenerator,
  SkillUpdater,
  SkillSaver,
  SkillComposer,
  EdgeEnforcer,
  MetaSkillManager,
  type UsageObservation,
  type EdgeConfig,
  type MetaSkillConfigInput,
  type SavePolicy,
  type RegistryOptions,
  type SkillStore,
} from './skill-library/index.js';
import {
  WorkingMemory,
  LongTermMemory,
  MemoryConsolidator,
  ExperienceReplayBuffer,
  GuidancePackBuilder,
  type LongTermMemoryStore,
  type ReplayStore,
  writeLessons,
} from './memory/index.js';
import type { GuidancePack } from './schemas/memory.js';

export interface L1EngineConfig {
  /** Persist episodes under this path (null = memory-only). */
  episodeStorePath?: string | null;
  skillStorePath?: string | null;
  reflectionStorePath?: string | null;
  memoryStorePath?: string | null;
  replayStorePath?: string | null;
  /** Use the model for reflection/generation/updating (false = offline mode). */
  offline?: boolean;
  scheduler?: SchedulerConfig;
  savePolicy?: SavePolicy;
  edge?: EdgeConfig;
  metaSkills?: MetaSkillConfigInput;
  registry?: RegistryOptions;
  /** Compact episodes automatically when the store grows past this count. */
  compactionThreshold?: number;
  /** Run memory consolidation every N pushes (0 = manual only). */
  consolidationEvery?: number;
}

export const DEFAULT_L1_CONFIG: Required<L1EngineConfig> = {
  episodeStorePath: null,
  skillStorePath: null,
  reflectionStorePath: null,
  memoryStorePath: null,
  replayStorePath: null,
  offline: false,
  scheduler: { schedules: [{ kind: 'every-episodes', count: 10 }, { kind: 'failure-streak', length: 3 }] },
  savePolicy: {},
  edge: {},
  metaSkills: { enabled: false },
  registry: {},
  compactionThreshold: 300,
  consolidationEvery: 25,
};

/** Result of processing one finished episode. */
export interface EpisodeProcessedResult {
  episodeId: string;
  reflectionId: string | null;
  verdict: string | null;
  lessons: string[];
  skillsCreated: number;
  skillsUpdated: number;
  skillsProposed: number;
  edgeActions: number;
  memoriesWritten: number;
  durationMs: number;
}

export interface L1EngineEvents {
  'l1.episode.recorded': { episodeId: string; outcome: string };
  'l1.reflection.completed': { episodeId: string; verdict: string; lessons: number };
  'l1.skills.created': { count: number; names: string[] };
  'l1.skills.updated': { count: number };
  'l1.edge.actions': { count: number; actions: string[] };
  'l1.memory.written': { count: number };
  'l1.error': { where: string; message: string };
}

/**
 * The L1 engine. Wires all subsystems together; each step is independently
 * failure-tolerant (a failing reflection doesn't block memory writes).
 */
export class L1Engine {
  private readonly cfg: Required<L1EngineConfig>;
  readonly episodeIndex: EpisodeIndex;
  readonly registry: SkillRegistry;
  readonly retriever: SkillRetriever;
  readonly usage: SkillUsageTracker;
  readonly generator: SkillGenerator;
  readonly updater: SkillUpdater;
  readonly saver: SkillSaver;
  readonly composer: SkillComposer;
  readonly edge: EdgeEnforcer;
  readonly meta: MetaSkillManager;
  readonly reflector: PostEpisodeReflector;
  readonly failureAnalyzer: FailureAnalyzer;
  readonly creditAssigner: CreditAssigner;
  readonly scheduler: ReflectionScheduler;
  readonly workingMemory: WorkingMemory;
  readonly ltm: LongTermMemory;
  readonly consolidator: MemoryConsolidator;
  readonly replay: ExperienceReplayBuffer;
  readonly guidance: GuidancePackBuilder;
  readonly compactor: EpisodeCompactor;

  private pushesSinceConsolidation = 0;
  private ended = false;
  /** Episode backing store (read access for composition roots/explainability). */
  readonly episodeStore: EpisodeStore;

  constructor(
    private readonly model: ModelClient | null,
    private readonly embeddings: EmbeddingProvider | null,
    stores: {
      episodes: EpisodeStore;
      skills: SkillStore;
      reflections: ReflectionStore;
      memory: LongTermMemoryStore;
      replay: ReplayStore;
    },
    private readonly bus?: EventBus,
    config: L1EngineConfig = {},
  ) {
    this.cfg = { ...DEFAULT_L1_CONFIG, ...config };
    this.episodeStore = stores.episodes;
    const embed = this.embeddings ?? undefined;
    const offline = this.cfg.offline || !model;

    this.episodeIndex = new EpisodeIndex(stores.episodes, embed ?? undefined);
    this.registry = new SkillRegistry(stores.skills, embed, this.cfg.registry);
    this.retriever = new SkillRetriever(this.registry, embed);
    this.usage = new SkillUsageTracker(this.registry);
    this.generator = new SkillGenerator(offline ? null : model, this.registry, {}, embed);
    this.updater = new SkillUpdater(offline ? null : model, this.registry);
    this.saver = new SkillSaver(this.registry, this.cfg.savePolicy);
    this.composer = new SkillComposer(this.registry);
    this.edge = new EdgeEnforcer(this.registry, this.cfg.edge);
    this.meta = new MetaSkillManager(this.registry, offline ? null : model, this.cfg.metaSkills);
    this.reflector = new PostEpisodeReflector(offline ? null : model, stores.reflections, { offline });
    this.failureAnalyzer = new FailureAnalyzer(offline ? null : model, { offline });
    this.creditAssigner = new CreditAssigner(offline ? null : model, { useModel: !offline });
    this.workingMemory = new WorkingMemory();
    this.ltm = new LongTermMemory(stores.memory, embed ?? undefined);
    this.consolidator = new MemoryConsolidator(stores.memory);
    this.replay = new ExperienceReplayBuffer(stores.replay, { bus: this.bus });
    this.guidance = new GuidancePackBuilder(this.retriever, this.registry, this.replay, this.ltm);
    this.compactor = new EpisodeCompactor(stores.episodes, offline ? null : model);

    const schedulerEvents: SchedulerEvents = {
      onTick: async () => {
        await this.runPeriodicJobs();
      },
      onEpisodeThreshold: async () => {
        await this.runPeriodicJobs();
      },
      onFailureStreak: async (streak) => {
        await this.runFailureAnalysis();
        void streak;
      },
    };
    this.scheduler = new ReflectionScheduler(this.cfg.scheduler, schedulerEvents);
  }

  /** Start periodic schedules and load the episode index. */
  async start(signal?: AbortSignal): Promise<void> {
    await this.episodeIndex.rebuild(signal);
    this.scheduler.start();
  }

  /** Stop schedules. */
  stop(): void {
    this.scheduler.stop();
    this.ended = true;
  }

  get schedulerStatus(): { running: boolean; episodeCount: number } {
    const s = this.scheduler.status();
    return { running: s.running, episodeCount: s.episodeCount };
  }

  // ---- main loop ------------------------------------------------------------

  /**
   * Process a finished episode: record → reflect → skills → memory → events.
   * Individual failures are contained and reported via the 'l1.error' event.
   */
  async processEpisode(episode: EpisodeRecord, signal?: AbortSignal): Promise<EpisodeProcessedResult> {
    if (this.ended) throw new EngineAbortedError('engine stopped');
    const t0 = Date.now();
    const result: EpisodeProcessedResult = {
      episodeId: episode.id,
      reflectionId: null,
      verdict: null,
      lessons: [],
      skillsCreated: 0,
      skillsUpdated: 0,
      skillsProposed: 0,
      edgeActions: 0,
      memoriesWritten: 0,
      durationMs: 0,
    };

    // 1. Persist + index the episode (JSONL/memory store append, then index).
    await this.episodeStore.append(episode, signal);
    this.episodeIndex.index(episode);
    this.bus?.emit('l1.episode.recorded', { episodeId: episode.id, outcome: episode.outcome });
    this.scheduler.onEpisodeCompleted(episode.outcome);

    // 2. Reflect (self-critique + candidate batch).
    let proposals: SkillProposal[] = [];
    try {
      const reflection = await this.reflector.reflect(
        episode,
        episode.outcome === 'failure' ? 'failure' : 'episode_end',
        signal,
      );
      result.reflectionId = reflection.record.id;
      result.verdict = reflection.record.verdict;
      result.lessons = reflection.record.lessons;
      this.bus?.emit('l1.reflection.completed', {
        episodeId: episode.id,
        verdict: reflection.record.verdict,
        lessons: reflection.record.lessons.length,
      });

      // 3. Skill extraction: validate + dedupe candidates against library.
      const candidates = this.reflector.candidates(reflection.batch, episode);
      const existing = await this.registry.list(signal);
      const extractor = await this.extractorFor(signal);
      proposals = await extractor.extract(candidates, episode, existing, signal);
      result.skillsProposed = proposals.filter((p) => p.dedupe === 'new').length;
      for (const p of proposals) {
        if (p.dedupe === 'evidence_merged' && p.matchedSkillId) {
          this.saver.ledger.add({
            skillId: p.matchedSkillId,
            version: (await this.registry.find(p.matchedSkillId, signal))?.version ?? 1,
            episodeId: episode.id,
            outcome: episode.outcome,
            reward: episode.reward,
            recordedAt: nowIso(),
          });
        }
      }

      // 4. Save accepted proposals (SAGE Save policy).
      for (const p of proposals) {
        if (p.dedupe !== 'new') continue;
        const { entry, decision } = await this.saver.save(p, [episode], signal);
        if (entry && decision.accepted) result.skillsCreated++;
      }
    } catch (err) {
      if (signal?.aborted) throw err;
      this.reportError('reflect', err);
    }

    // 5. Update skills with evidence (SAGE Update) — light-touch: update
    //    skills retrieved during this run when the episode failed.
    if (episode.outcome === 'failure') {
      try {
        const skills = await this.retriever.retrieve(
          {
            text: episode.taskInput.slice(0, 500),
            taskType: episode.taskType,
            limit: 3,
            includeDeprecated: false,
            includeMeta: false,
            minSuccessRate: 0,
            semanticWeight: 0.7,
          },
          signal,
        );
        for (const m of skills) {
          const upd = await this.updater.update(
            { skillId: m.skillId, evidence: [episode], expectedVersion: m.version },
            signal,
          );
          if (upd.changed) result.skillsUpdated++;
        }
      } catch (err) {
        if (signal?.aborted) throw err;
        this.reportError('skill-update', err);
      }
    }

    // 6. Memory writes: replay + lessons.
    try {
      await this.replay.push(episode, signal);
      if (result.lessons.length > 0) {
        const written = await writeLessons(this.ltm, result.lessons, episode.taskType, [episode.id], signal);
        result.memoriesWritten += written.filter((w) => w.result === 'created').length;
        await this.replay.attachLessons(episode.id, result.lessons, signal);
      }
      if (episode.outcome === 'success' && episode.taskInput.length > 10) {
        await this.ltm.write(
          {
            kind: 'fact',
            content: `Task type '${episode.taskType}' solved successfully; approach: ${episode.taskOutput.slice(0, 200) || episode.steps.map((s) => s.toolName).filter(Boolean)[0] || 'multi-step'}`,
            taskType: episode.taskType,
            confidence: 0.5,
            sourceEpisodes: [episode.id],
          },
          signal,
        );
        result.memoriesWritten++;
      }
      this.bus?.emit('l1.memory.written', { count: result.memoriesWritten });
      this.pushesSinceConsolidation++;
      if (this.cfg.consolidationEvery > 0 && this.pushesSinceConsolidation >= this.cfg.consolidationEvery) {
        this.pushesSinceConsolidation = 0;
        await this.consolidator.consolidate(signal);
      }
    } catch (err) {
      if (signal?.aborted) throw err;
      this.reportError('memory', err);
    }

    // 7. EDGE lifecycle enforcement (bounded: only when threshold reached).
    try {
      if (this.cfg.compactionThreshold > 0 && this.episodeIndex.size >= this.cfg.compactionThreshold) {
        await this.compactor.run(signal, 16);
      }
      const report = await this.edge.sweep(signal);
      result.edgeActions = report.actions.length;
      if (report.actions.length > 0) {
        this.bus?.emit('l1.edge.actions', {
          count: report.actions.length,
          actions: report.actions.map((a) => `${a.action}:${a.name}`),
        });
      }
    } catch (err) {
      if (signal?.aborted) throw err;
      this.reportError('edge', err);
    }

    result.durationMs = Date.now() - t0;
    return result;
  }

  /**
   * Record a skill reuse observation (called by the agent after a rollout
   * that applied guidance from a retrieved skill). Feeds SAGE Usage.
   */
  async recordSkillUsage(observation: UsageObservation, signal?: AbortSignal): Promise<void> {
    try {
      await this.usage.record(observation, signal);
      // EDGE is data-driven: run a targeted evaluation on the used skill.
      const entry = await this.registry.find(observation.skillId, signal);
      if (entry) await this.edge.evaluate(entry, signal);
    } catch (err) {
      if (signal?.aborted) throw err;
      this.reportError('skill-usage', err);
    }
  }

  /** Assemble a guidance pack for a new rollout (pre-rollout hook). */
  async prepareGuidance(
    query: string,
    taskType?: string,
    signal?: AbortSignal,
  ): Promise<{ pack: GuidancePack; promptPrefix: string }> {
    const pack = await this.guidance.build(query, taskType, signal);
    const promptPrefix = this.guidance.render(pack);
    this.workingMemory.ingestRetrieved([
      { content: promptPrefix.slice(0, 2000), salience: 0.8, key: 'guidance-pack' },
    ]);
    return { pack, promptPrefix };
  }

  /**
   * Cluster recent failures into root causes (failure-analyzer pass);
   * surfaced to the scheduler and the L4 harness-evolution layer.
   */
  async runFailureAnalysis(taskType?: string, signal?: AbortSignal): Promise<Awaited<ReturnType<FailureAnalyzer['analyze']>>> {
    const failures = this.episodeIndex.recentFailures(30);
    const scoped = taskType ? failures.filter((f) => f.taskType === taskType) : failures;
    return this.failureAnalyzer.analyze(taskType ?? 'generic', scoped, signal);
  }

  /** Periodic jobs: failure analysis + meta-reflection + compaction. */
  async runPeriodicJobs(signal?: AbortSignal): Promise<void> {
    try {
      const analysis = await this.runFailureAnalysis(undefined, signal);
      const report = await this.usage.report(signal);
      await this.meta.reflect(
        report,
        analysis.clusters.map((c) => c.label),
        signal,
      );
      if (this.episodeIndex.size >= this.cfg.compactionThreshold) {
        await this.compactor.run(signal, 16);
      }
    } catch (err) {
      if (signal?.aborted) throw err;
      this.reportError('periodic', err);
    }
  }

  /** Promote draft skills that accumulated reuse evidence (scheduler hook). */
  async promoteDraftSkills(signal?: AbortSignal): Promise<number> {
    const all = await this.registry.list(signal);
    let promoted = 0;
    for (const e of all) {
      signal?.throwIfAborted();
      if (e.status !== 'draft' || e.usage.applications < 2) continue;
      const evidenceIds = e.versions[e.versions.length - 1]?.evidenceEpisodes ?? [];
      if (evidenceIds.length === 0) continue;
      const episodes: EpisodeRecord[] = [];
      for (const id of evidenceIds) {
        const rec = await this.episodeStore.find(id, signal);
        if (rec) episodes.push(rec);
      }
      if (episodes.length === 0) continue;
      const decision = await this.saver.promoteWithEvidence(e.id, episodes, signal);
      if (decision.accepted) promoted++;
    }
    return promoted;
  }

  /** Full observability snapshot. */
  async status(signal?: AbortSignal): Promise<L1Status> {
    const [episodeCount, skillCount, replayStats, memoryStats] = await Promise.all([
      Promise.resolve(this.episodeIndex.size),
      this.registry.count(signal),
      this.replay.stats(signal),
      this.ltm.stats(signal),
    ]);
    return {
      generatedAt: nowIso(),
      episodes: episodeCount,
      skills: skillCount,
      replay: replayStats,
      memory: memoryStats,
      scheduler: this.schedulerStatus,
      offline: this.cfg.offline || !this.modelRef,
    };
  }

  private get modelRef(): ModelClient | null {
    return this.cfg.offline ? null : this.model;
  }

  /** Lazily create the extractor (kept per-episode for session dedupe control). */
  private async extractorFor(signal?: AbortSignal): Promise<SkillExtractorShim> {
    const { SkillCandidateExtractor } = await import('./reflection/skill-candidate.js');
    const extractor = new SkillCandidateExtractor(this.embeddings ?? undefined);
    void signal;
    return extractor;
  }

  private reportError(where: string, err: unknown): void {
    const message = err instanceof Error ? err.message : String(err);
    this.bus?.emit('l1.error', { where, message });
  }
}

export interface L1Status {
  generatedAt: string;
  episodes: number;
  skills: number;
  replay: Awaited<ReturnType<ExperienceReplayBuffer['stats']>>;
  memory: Awaited<ReturnType<LongTermMemory['stats']>>;
  scheduler: { running: boolean; episodeCount: number };
  offline: boolean;
}

// Local structural aliases to avoid circular imports at module-eval time.
type SkillExtractorShim = import('./reflection/skill-candidate.js').SkillCandidateExtractor;

/** Clamp helper used by the engine's derived metrics. */
export const clampEngineMetric = (v: number): number => clamp(v, 0, 1);
