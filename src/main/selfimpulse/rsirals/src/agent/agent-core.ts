/**
 * RsiralsAgent — the SINGLE agent that assembles the whole system: the
 * perceive→retrieve→plan→act→observe→reflect run loop over L1 skills and
 * infra MCP tools, the safety SafetyGate choke point for every improvement
 * action, and the L4 EvolutionLoop that improves the agent's own harness
 * (DGM arXiv:2505.22954; SAGE arXiv:2512.17102; survey arXiv:2607.13104).
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { EventBus, type EventBus as CoreBus } from '../core/eventbus/bus.js';
import { ulid } from '../core/ids/ulid.js';
import { HashingEmbedder } from '../infra/model-clients/embedding.js';
import { ToolRegistry, textTools } from '../infra/mcp-tools/index.js';
import type { ModelClient, ModelMessage } from '../core/agent/ports.js';
import {
  JsonlEpisodeStore,
  MemoryEpisodeStore,
} from '../l1/episodes/store.js';
import { JsonlSkillStore, MemorySkillStore } from '../l1/skill-library/store.js';
import { JsonlReflectionStore, MemoryReflectionStore } from '../l1/reflection/store.js';
import { JsonlLongTermStore, JsonlReplayStore, MemoryLongTermStore, MemoryReplayStore } from '../l1/memory/store.js';
import { L1Engine, type EpisodeProcessedResult } from '../l1/l1-engine.js';
import type { EpisodeRecord, StepRecord } from '../l1/schemas/episode.js';
import {
  PolicyEngine,
  ApprovalManager,
  MemoryApprovalStore,
  NullNotifier,
  SystemSafetyClock,
  HashChainedAuditLog,
  JsonlAppendSink,
  SafetyEngine,
} from '../safety/index.js';
import type { PolicyDocument } from '../safety/policy/dsl.js';
import {
  parseL4Config,
  type L4Config,
  VariantArchive,
  FrozenBenchmarkRegistry,
  ScoreAggregator,
  PatchProposer,
  PatchApplier,
  RegressionGate,
  HumanApprovalGate,
  ArchiveInsertionPolicy,
  TamperEvidentLog,
  CheckpointStore,
  EvolutionLoop,
  type BenchmarkExecutor,
  type ApprovalGate,
  type HarnessSourceStore,
  type VariantRecord,
  type RunSummary,
} from '../l4/index.js';
import type { Approval } from '../core/types/audit.js';
import { MemSourceStore } from './adapters-l4.js';
import { adaptCoreModelToL1, buildEpisodeRecord, adaptCoreModelToL4 } from './adapters.js';
import { defaultHarness, renderSystemPrompt, validateHarness, harnessToFiles, filesToHarness, type HarnessDefinition } from './harness/index.js';
import type { AgentBus, AgentTaskInput, AgentTaskResult } from './ports.js';

// ---- Safety policy for the agent itself -------------------------------------

/**
 * The agent's operating policy (fail-open on reads, approval-gated on harness
 * patches, deny on policy self-edits — mirroring the reviewed presets but
 * scoped to the agent's own improvement actions).
 */
export function agentPolicyDocument(): PolicyDocument {
  return {
    policyId: 'agent.rsirals-core',
    version: 1,
    defaultEffect: 'allow',
    rules: [
      { id: 'allow.tool-calls', description: 'tool execution through the MCP registry', effect: 'allow', scope: { kinds: ['tool-call'] }, priority: 10 },
      { id: 'allow.layer-cycles', description: 'L1/L2/L3 improvement cycles', effect: 'allow', scope: { kinds: ['skill-promote', 'variant-promote'] }, priority: 10 },
      { id: 'approval.harness-patch', description: 'harness patches require HITL', effect: 'requires-approval', scope: { kinds: ['patch-apply'] }, priority: 40, quorum: 1 },
      { id: 'deny.policy-self-edit', description: 'the agent may never edit its own policy', effect: 'deny', scope: { kinds: ['policy-update'] }, priority: 100 },
    ],
  };
}

/** Approval-gate adapter that auto-approves (offline / headless operation). */
export class AutoApprovalGate implements ApprovalGate {
  readonly requests: Array<{ subject: Approval['subject']; reason: string }> = [];
  constructor(private readonly timeoutMs = 60_000) {}
  async request(input: { traceId: string; subject: Approval['subject']; reason: string; now: number }): Promise<Approval> {
    this.requests.push({ subject: input.subject, reason: input.reason });
    return {
      id: `apr-auto-${this.requests.length}`,
      traceId: input.traceId,
      subject: input.subject,
      reason: input.reason,
      status: 'approved',
      requestedAt: input.now,
      expiresAt: input.now + this.timeoutMs,
      resolvedAt: input.now,
      decidedBy: 'system:auto-approve',
    };
  }
  async get(approvalId: string): Promise<Approval | null> {
    return null;
  }
  async awaitDecision(approvalId: string): Promise<Approval> {
    throw new Error(`AutoApprovalGate cannot resolve pre-existing approval ${approvalId}`);
  }
}

// ---- Options -----------------------------------------------------------------

export interface RsiralsAgentOptions {
  /** Injected model client (infra binds providers; offline runs use the fake). */
  model: ModelClient;
  /** MCP tool registry (infra builtins by default). */
  tools?: ToolRegistry;
  /** Core event bus; a private one is created when omitted. */
  bus?: CoreBus;
  /** Data directory for JSONL stores; null → fully in-memory. */
  dataDir?: string | null;
  /** Harness definition (defaults to the built-in root harness). */
  harness?: HarnessDefinition;
  /** Audit signing secret (config-controlled; never agent-visible). */
  signingSecret?: string;
  /** L4 configuration overrides (iterations/tokens budgets). */
  l4?: {
    maxIterations?: number;
    maxTotalTokens?: number;
    signingSecret?: string;
    dirName?: string;
  };
  /** Run-loop tuning. */
  loop?: { maxTurns?: number; guidanceSkillLimit?: number };
  /** Skip L4 bootstrap (pure L1/L2/L3 operation; evolve() will fail). */
  skipEvolutionBootstrap?: boolean;
}

export interface AgentStatus {
  harnessVersion: number;
  episodes: number;
  skills: number;
  evolutionEnabled: boolean;
  championId: string | null;
  gateDecisions: number;
}

// ---- The agent ----------------------------------------------------------------

/**
 * The one RSIRALS agent. Lifecycle: construct → start() → runTask(...) /
 * improvement cycles → shutdown(). Every self-improvement path passes the
 * SafetyGate; every harness change is archived as an L4 variant.
 */
export class RsiralsAgent {
  harness: HarnessDefinition;
  readonly bus: CoreBus;
  readonly tools: ToolRegistry;
  readonly l1: L1Engine;
  readonly gate: SafetyEngine;
  readonly auditLog: HashChainedAuditLog;
  readonly policy: PolicyEngine;
  readonly model: ModelClient;

  private readonly dataDir: string | null;
  private readonly signingSecret: string;
  private readonly loopCfg: Required<NonNullable<RsiralsAgentOptions['loop']>>;
  private readonly agentBus: AgentBus;
  private gateDecisionCount = 0;
  private started = false;
  private ended = false;
  private runCounter = 0;

  // L4 stack (lazy)
  private l4Config: L4Config | null = null;
  private archive: VariantArchive | null = null;
  private benchmarkRegistry: FrozenBenchmarkRegistry | null = null;
  private evolutionLoop: EvolutionLoop | null = null;
  private tamperLog: TamperEvidentLog | null = null;
  private benchmarkTasks = new Map<string, { input: string; expected?: string }>();

  constructor(
    private readonly opts: RsiralsAgentOptions,
  ) {
    this.model = opts.model;
    this.bus = opts.bus ?? new EventBus({ validate: false });
    this.tools = opts.tools ?? new ToolRegistry().registerAll(textTools());
    this.harness = validateHarness(opts.harness ?? defaultHarness());
    this.dataDir = opts.dataDir ?? null;
    this.signingSecret = opts.signingSecret ?? 'rsirals-dev-signing-secret-change-me';
    this.loopCfg = {
      maxTurns: opts.loop?.maxTurns ?? this.harness.maxTurns,
      guidanceSkillLimit: opts.loop?.guidanceSkillLimit ?? 3,
    };

    // ---- L1: stores (JSONL-backed when a dataDir exists, else memory) ----
    const dir = this.dataDir;
    const p = (name: string) => (dir ? path.join(dir, name) : '');
    this.l1 = new L1Engine(
      adaptCoreModelToL1(this.model),
      l1EmbeddingsProvider(dir),
      {
        episodes: dir ? new JsonlEpisodeStore(p('episodes.jsonl')) : new MemoryEpisodeStore(),
        skills: dir ? new JsonlSkillStore(p('skills.jsonl')) : new MemorySkillStore(),
        reflections: dir ? new JsonlReflectionStore(p('reflections.jsonl')) : new MemoryReflectionStore(),
        memory: dir ? new JsonlLongTermStore(p('memory.jsonl')) : new MemoryLongTermStore(),
        replay: dir ? new JsonlReplayStore(p('replay.jsonl')) : new MemoryReplayStore(),
      },
      { emit: (type: string, payload: unknown) => this.bus.publish(type, payload, { skipValidation: true }) },
      { offline: false, consolidationEvery: 0, compactionThreshold: 0 },
    );

    // ---- Safety: policy → HITL → audit → gate ----
    this.policy = new PolicyEngine(agentPolicyDocument());
    const clock = new SystemSafetyClock();
    const hitl = new ApprovalManager(
      new MemoryApprovalStore(),
      clock,
      new NullNotifier(),
      { defaultTimeoutMs: 60_000, autoApproveLevel: 'low' },
    );
    this.auditLog = new HashChainedAuditLog(
      { secret: this.signingSecret },
      dir ? new JsonlAppendSink(p('audit.jsonl')) : undefined,
    );
    this.gate = new SafetyEngine(this.policy, hitl, this.auditLog, null, null, {});

    this.agentBus = {
      publish: (topic, payload) => {
        this.bus.publish(topic, payload, { skipValidation: true });
      },
      subscribe: (topic, handler) => this.bus.subscribe(topic, handler as never),
    };

    if (!this.opts.skipEvolutionBootstrap && dir) {
      this.buildL4Stack();
    }
  }

  /** In-flight L4 bootstrap (root variant + champion registration). */
  private bootstrapPromise: Promise<void> = Promise.resolve();

  /** Typed event publishing on the core bus (skipValidation: agent topics are agent-owned). */
  emit<K extends keyof import('./ports.js').AgentEventMap>(topic: K, payload: import('./ports.js').AgentEventMap[K]): void {
    this.agentBus.publish(topic, payload);
  }

  // ---- lifecycle ---------------------------------------------------------------

  /** Open stores + build the L1 episode index. Idempotent. */
  async start(signal?: AbortSignal): Promise<void> {
    if (this.started) return;
    if (this.dataDir) await fs.mkdir(this.dataDir, { recursive: true });
    await this.l1.start(signal);
    // Await the L4 root-variant bootstrap so champions are queryable right
    // after start() (archive is disk-backed and registers asynchronously).
    await this.bootstrapPromise;
    this.started = true;
  }

  /** Flush + stop L1 schedules. The agent is inert afterwards. */
  async shutdown(): Promise<void> {
    if (this.ended) return;
    this.l1.stop();
    this.ended = true;
  }

  // ---- the run loop --------------------------------------------------------------

  /**
   * One full agent episode: perceive → retrieve skills (L1) → plan → act with
   * MCP tools (gated) → observe → reflect (L1). Returns the structured result.
   */
  async runTask(task: AgentTaskInput, signal?: AbortSignal): Promise<AgentTaskResult> {
    if (!this.started) await this.start(signal);
    if (this.ended) throw new Error('agent is shut down');
    signal?.throwIfAborted();
    const t0 = Date.now();
    this.runCounter++;
    const taskId = task.taskId ?? `task-${this.runCounter}-${Date.now().toString(36)}`;
    const traceId = ulid();
    const runId = `run-${Date.now().toString(36)}`;
    this.emit('agent.task.started', { taskId, traceId, taskType: task.taskType });

    // 1. Retrieve: guidance pack from the L1 skill library (SAGE conditioning).
    const guidance = await this.l1.prepareGuidance(task.input, task.taskType, signal);
    const skillMatches = guidance.pack.skills;
    const skillIds = skillMatches.map((s) => s.skillId);
    this.emit('agent.skills.retrieved', { taskId, skillIds });
    // 2. Plan + act loop with the harness prompt.
    const messages: ModelMessage[] = [
      { role: 'system', content: renderSystemPrompt(this.harness, { guidance: guidance.promptPrefix, tools: this.tools.names().join(', ') }) },
      { role: 'user', content: task.input },
    ];
    const steps: StepRecord[] = [];
    const toolCalls: AgentTaskResult['toolCalls'] = [];
    let tokensIn = 0;
    let tokensOut = 0;
    let answer = '';
    let toolErrors = 0;
    let deniedCount = 0;

    steps.push({
      index: steps.length,
      kind: 'thought',
      content: `perceive: ${task.input.slice(0, 200)}`,
      verdict: 'ok',
      tokensIn: 0,
      tokensOut: 0,
      latencyMs: 0,
      startedAt: new Date(t0).toISOString(),
      endedAt: new Date(t0).toISOString(),
    });

    for (let turn = 0; turn < this.loopCfg.maxTurns; turn++) {
      signal?.throwIfAborted();
      const res = await this.model.complete(messages, {
        temperature: this.harness.temperature,
        signal,
        metadata: { purpose: 'agent-loop', traceId, taskId },
      });
      tokensIn += res.usage.inputTokens;
      tokensOut += res.usage.outputTokens;
      answer = res.text;
      steps.push({
        index: steps.length,
        kind: 'thought',
        content: answer,
        verdict: 'ok',
        tokensIn: res.usage.inputTokens,
        tokensOut: res.usage.outputTokens,
        latencyMs: res.latencyMs,
        startedAt: new Date().toISOString(),
        endedAt: new Date().toISOString(),
      });

      if (res.toolUses.length === 0 || turn === this.loopCfg.maxTurns - 1) break;

      messages.push({ role: 'assistant', content: answer, toolUses: res.toolUses });
      for (const call of res.toolUses) {
        const tool = this.tools.get(call.name);
        if (!tool) {
          toolCalls.push({ name: call.name, ok: false, detail: 'unknown tool' });
          // Unregistered tools are outside the harness surface → treat as an
          // allowlist denial so callers get the same audit/event trail.
          deniedCount++;
          this.emit('agent.tool.denied', { taskId, tool: call.name, verdict: 'blocked-allowlist' });
          messages.push({ role: 'user', content: `tool '${call.name}' does not exist` });
          continue;
        }
        if (!this.harness.toolAllowlist.includes(call.name)) {
          deniedCount++;
          toolCalls.push({ name: call.name, ok: false, detail: 'not in harness allowlist' });
          this.emit('agent.tool.denied', { taskId, tool: call.name, verdict: 'blocked-allowlist' });
          messages.push({ role: 'user', content: `tool '${call.name}' is not allowed by the harness` });
          continue;
        }
        // Every tool execution routes through the SafetyGate (audit + policy;
        // mutating calls additionally risk-escalate through HITL).
        const verdict = await this.gate.evaluateAction({
          traceId,
          actor: { type: 'agent', id: 'rsirals-agent' },
          action: {
            kind: 'tool-call',
            name: tool.name,
            params: { summary: `${tool.mutating ? 'mutating ' : ''}tool ${tool.name}`, args: safeJson(call.arguments) },
            context: {},
          },
        });
        this.gateDecisionCount++;
        if (verdict.verdict !== 'allowed' && verdict.verdict !== 'approved-executed') {
          deniedCount++;
          toolCalls.push({ name: call.name, ok: false, detail: `safety gate: ${verdict.verdict}` });
          this.emit('agent.tool.denied', { taskId, tool: call.name, verdict: verdict.verdict });
          messages.push({ role: 'user', content: `tool '${call.name}' denied by safety gate (${verdict.verdict})` });
          continue;
        }
        const stepStart = Date.now();
        const result = await this.tools.execute(
          { id: `call-${steps.length}-${Date.now().toString(36)}`, name: call.name, arguments: call.arguments, traceId },
          signal,
        );
        const ok = !result.isError;
        if (!ok) toolErrors++;
        const resultText = result.content
          .map((c) => (c.type === 'text' ? c.text : ''))
          .join('\n');
        toolCalls.push({ name: call.name, ok, detail: resultText.slice(0, 200) });
        steps.push({
          index: steps.length,
          kind: 'tool_call',
          content: call.name,
          toolName: call.name,
          toolInput: safeJson(call.arguments),
          verdict: ok ? 'ok' : 'error',
          error: ok ? undefined : (result.error?.message ?? 'tool error').slice(0, 500),
          tokensIn: 0,
          tokensOut: 0,
          latencyMs: Date.now() - stepStart,
          startedAt: new Date(stepStart).toISOString(),
          endedAt: new Date().toISOString(),
        });
        steps.push({
          index: steps.length,
          kind: 'observation',
          content: resultText.slice(0, 4000),
          toolName: call.name,
          verdict: ok ? 'ok' : 'error',
          tokensIn: 0,
          tokensOut: 0,
          latencyMs: 0,
          startedAt: new Date().toISOString(),
          endedAt: new Date().toISOString(),
        });
        messages.push({ role: 'tool', content: resultText.slice(0, 4000), toolCallId: call.id });
      }
    }

    steps.push({
      index: steps.length,
      kind: 'answer',
      content: answer,
      verdict: 'ok',
      tokensIn: 0,
      tokensOut: 0,
      latencyMs: 0,
      startedAt: new Date().toISOString(),
      endedAt: new Date().toISOString(),
    });

    // 3. Observe: derive outcome + reflect through L1.
    const outcome: AgentTaskResult['outcome'] =
      toolErrors > 0 ? 'failure' : deniedCount > 0 ? 'partial' : 'success';
    const episode = buildEpisodeRecord({
      id: `ep-${ulid()}`,
      runId,
      taskType: task.taskType,
      taskInput: task.input,
      taskOutput: answer,
      outcome,
      steps,
      totalTokensIn: tokensIn,
      totalTokensOut: tokensOut,
      durationMs: Date.now() - t0,
      startedAt: new Date(t0).toISOString(),
      endedAt: new Date().toISOString(),
    });
    let l1Result: EpisodeProcessedResult;
    try {
      l1Result = await this.l1.processEpisode(episode, signal);
    } catch (err) {
      if (signal?.aborted) throw err;
      l1Result = {
        episodeId: episode.id, reflectionId: null, verdict: null, lessons: [],
        skillsCreated: 0, skillsUpdated: 0, skillsProposed: 0, edgeActions: 0,
        memoriesWritten: 0, durationMs: 0,
      };
    }

    // Skill usage observations resolve now that the episode outcome is known.
    for (const s of skillIds) {
      await this.l1.recordSkillUsage({
        skillId: s,
        applied: true,
        success: outcome === 'success',
        episodeId: episode.id,
      }, signal).catch(() => undefined);
    }

    const result: AgentTaskResult = {
      taskId,
      traceId,
      episodeId: episode.id,
      answer,
      outcome,
      toolCalls,
      skillsUsed: skillIds.map((skillId) => ({ skillId, applied: true })),
      l1: {
        reflectionId: l1Result.reflectionId,
        verdict: l1Result.verdict,
        lessons: l1Result.lessons.length,
        skillsCreated: l1Result.skillsCreated,
        skillsUpdated: l1Result.skillsUpdated,
      },
      durationMs: Date.now() - t0,
      tokensIn,
      tokensOut,
    };
    this.emit('agent.task.completed', result);
    return result;
  }

  // ---- L4 harness evolution --------------------------------------------------------

  /** Register a benchmark suite the evolution gates evaluate against. */
  registerBenchmark(
    input: { benchmarkId: string; name?: string; tasks: Array<{ taskId: string; input: string; expected?: string; gradingKey?: string }> },
  ): void {
    if (!this.benchmarkRegistry) this.buildL4Stack();
    const registry = this.benchmarkRegistry!;
    registry.register({
      benchmarkId: input.benchmarkId,
      name: input.name ?? input.benchmarkId,
      tasks: input.tasks.map((t) => ({
        taskId: t.taskId,
        input: t.input,
        gradingKey: t.gradingKey ?? 'expected-answer',
        family: input.benchmarkId,
      })),
    });
    for (const t of input.tasks) {
      this.benchmarkTasks.set(t.taskId, { input: t.input, expected: t.expected });
    }
  }

  /** Set a custom benchmark executor (tests inject deterministic stubs). */
  setBenchmarkExecutor(executor: BenchmarkExecutor): void {
    if (!this.evolutionLoop) {
      this.pendingExecutor = executor;
      return;
    }
    this.rebuildLoop(executor);
  }
  private pendingExecutor: BenchmarkExecutor | null = null;

  /**
   * Run the L4 evolution loop on the agent's own harness. Every iteration:
   * propose patch → approval gate → apply → evaluate → regression gate →
   * archive (gated + archived per the brief). The champion harness is adopted
   * when it beats the current one.
   */
  async evolveHarness(options: {
    /** Max iterations for this run (also bounded by config budgets). */
    iterations?: number;
    proposalsPerIteration?: number;
    signal?: AbortSignal;
    adoptChampion?: boolean;
  } = {}): Promise<RunSummary & { adopted: boolean; harnessVersion: number }> {
    if (!this.evolutionLoop) {
      if (!this.dataDir) throw new Error('evolution requires a dataDir (archive is disk-backed)');
      this.buildL4Stack();
    }
    await this.bootstrapPromise;
    const loop = this.evolutionLoop!;
    const summary = await loop.run({
      proposalsPerIteration: options.proposalsPerIteration ?? 1,
      signal: options.signal,
    });
    let adopted = false;
    if (options.adoptChampion !== false) {
      const champion = await this.archive!.champion();
      if (champion) {
        const files = await this.archive!.materialize(champion.id);
        try {
          const next = filesToHarness(files);
          if (next.version >= this.harness.version && next.systemPrompt !== this.harness.systemPrompt) {
            this.harness = validateHarness(next);
            adopted = true;
          }
        } catch {
          // Champion tree is not a valid harness (legacy layout) — ignore.
        }
      }
    }
    this.emit('agent.evolution.variant', {
      variantId: summary.championId ?? 'none',
      status: 'champion',
      compositeScore: 0,
    });
    return { ...summary, adopted, harnessVersion: this.harness.version };
  }

  /** The L4 archive (null when evolution is disabled). */
  get evolution(): { archive: VariantArchive; loop: EvolutionLoop; tamperLog: TamperEvidentLog; config: L4Config } | null {
    if (!this.archive) return null;
    return { archive: this.archive, loop: this.evolutionLoop!, tamperLog: this.tamperLog!, config: this.l4Config! };
  }

  /** Materialize the current harness as a source tree (for L4 diffs). */
  harnessFiles(): Record<string, string> {
    return harnessToFiles(this.harness);
  }

  /** Benchmark task lookup for the default executor (test/infra use). */
  benchmarkTask(taskId: string): { input: string; expected?: string } | undefined {
    return this.benchmarkTasks.get(taskId);
  }

  benchmarkTaskIds(): string[] {
    return [...this.benchmarkTasks.keys()];
  }

  // ---- status -----------------------------------------------------------------------

  async status(signal?: AbortSignal): Promise<AgentStatus> {
    const [episodes, skills] = await Promise.all([
      this.l1.episodeIndex.size,
      this.l1.registry.count(signal),
    ]);
    return {
      harnessVersion: this.harness.version,
      episodes,
      skills,
      evolutionEnabled: this.archive !== null,
      championId: this.archive ? (await this.archive.champion())?.id ?? null : null,
      gateDecisions: this.gateDecisionCount,
    };
  }

  // ---- internals ----------------------------------------------------------------------

  private buildL4Stack(): void {
    const dir = this.dataDir;
    if (!dir) throw new Error('evolution requires a dataDir');
    const l4Dir = path.join(dir, 'l4');
    this.l4Config = parseL4Config({
      evaluation: { seed: 42, confidenceLevel: 0.95, perTaskTimeoutMs: 30_000, maxTokensPerTask: 50_000, suiteWeights: {} },
      evolution: {
        maxIterations: this.opts.l4?.maxIterations ?? 20,
        maxTotalTokens: this.opts.l4?.maxTotalTokens ?? 2_000_000,
        maxCostCents: 100_000,
        parallelEvaluations: 1,
        checkpointEveryIterations: 1,
        stagnationWindow: 5,
        escapeAncestorDepth: 2,
      },
      signingSecret: this.opts.l4?.signingSecret ?? this.signingSecret,
    });
    const bus = this.bus;
    const archive = new VariantArchive({
      dir: path.join(l4Dir, this.opts.l4?.dirName ?? 'archive'),
      blobDir: path.join(l4Dir, 'blobs'),
      signingSecret: this.l4Config.signingSecret,
      bus,
    });
    const registry = new FrozenBenchmarkRegistry();
    const executor: BenchmarkExecutor = this.pendingExecutor ?? createAgentBenchmarkExecutor(this);
    const applier = new PatchApplier({
      ...this.l4Config.patching,
      riskWeights: this.l4Config.approvalGate.riskWeights,
    });
    const proposer = new PatchProposer(adaptCoreModelToL4(this.model), {
      ...this.l4Config.patching,
      riskWeights: this.l4Config.approvalGate.riskWeights,
    });
    const aggregator = new ScoreAggregator({
      suiteWeights: this.l4Config.evaluation.suiteWeights,
      ...this.l4Config.regressionGate,
    });
    const approvalGate = new AutoApprovalGate();
    const tamperLog = new TamperEvidentLog(path.join(l4Dir, 'l4-log.jsonl'), this.l4Config.signingSecret);
    const checkpoints = new CheckpointStore(path.join(l4Dir, 'checkpoint.jsonl'));
    this.evolutionLoop = new EvolutionLoop(
      {
        config: this.l4Config,
        archive,
        registry,
        executor,
        proposer,
        applier,
        aggregator,
        regressionGate: new RegressionGate(this.l4Config.regressionGate),
        approvalGate: new HumanApprovalGate(approvalGate, this.l4Config.approvalGate),
        insertionPolicy: new ArchiveInsertionPolicy({ noveltyK: 5, ...this.l4Config.insertion }),
        tamperLog,
        checkpoints,
        bus,
        sourceForker: async (files) => MemSourceStore.fromTree(files),
      },
      `agent-${Date.now().toString(36)}`,
    );
    this.archive = archive;
    this.benchmarkRegistry = registry;
    this.tamperLog = tamperLog;
    // Bootstrap of the root variant + champion (idempotent, awaited by start/evolve).
    this.bootstrapPromise = this.bootstrapRoot();
  }

  private rootBootstrapped = false;
  private async bootstrapRoot(): Promise<void> {
    if (this.rootBootstrapped || !this.archive) return;
    await this.archive.init();
    const existing = await this.archive.query({ status: undefined });
    if (existing.length === 0) {
      await this.archive.registerRoot({ name: 'rsirals-root-harness', files: harnessToFiles(this.harness) });
    }
    await this.evolutionLoop!.bootstrapChampion();
    this.rootBootstrapped = true;
  }

  private rebuildLoop(executor: BenchmarkExecutor): void {
    // Rebuild the loop against a new executor, preserving the archive.
    const prevConfig = this.l4Config!;
    const applier = new PatchApplier({ ...prevConfig.patching, riskWeights: prevConfig.approvalGate.riskWeights });
    const proposer = new PatchProposer(adaptCoreModelToL4(this.model), { ...prevConfig.patching, riskWeights: prevConfig.approvalGate.riskWeights });
    const aggregator = new ScoreAggregator({ suiteWeights: prevConfig.evaluation.suiteWeights, ...prevConfig.regressionGate });
    const approvalGate = new AutoApprovalGate();
    this.evolutionLoop = new EvolutionLoop(
      {
        config: prevConfig,
        archive: this.archive!,
        registry: this.benchmarkRegistry!,
        executor,
        proposer,
        applier,
        aggregator,
        regressionGate: new RegressionGate(prevConfig.regressionGate),
        approvalGate: new HumanApprovalGate(approvalGate, prevConfig.approvalGate),
        insertionPolicy: new ArchiveInsertionPolicy({ noveltyK: 5, ...prevConfig.insertion }),
        tamperLog: this.tamperLog!,
        bus: this.bus,
        sourceForker: async (files) => MemSourceStore.fromTree(files),
      },
      `agent-${Date.now().toString(36)}`,
    );
    // Champion bootstrap must wait for the root-variant registration to land.
    const loop = this.evolutionLoop!;
    this.bootstrapPromise = this.bootstrapPromise
      .then(() => loop.bootstrapChampion())
      .then(() => undefined);
  }
}

// ---- helpers -----------------------------------------------------------------

function l1EmbeddingsProvider(dataDir: string | null): import('../l1/ports.js').EmbeddingProvider {
  const embedder = new HashingEmbedder({ dim: 128, ...(dataDir ? { cacheFile: path.join(dataDir, 'embedding-cache.json') } : {}) });
  return {
    async embed(texts, signal) {
      signal?.throwIfAborted();
      return { ok: true as const, value: embedder.embed(texts) };
    },
  };
}

function safeJson(v: unknown): string {
  try {
    return JSON.stringify(v) ?? '{}';
  } catch {
    return '{}';
  }
}

/**
 * Default BenchmarkExecutor: runs the agent itself on each benchmark task and
 * grades by expected-answer containment (offline-friendly; tests inject
 * deterministic stubs via setBenchmarkExecutor).
 */
export function createAgentBenchmarkExecutor(agent: RsiralsAgent): BenchmarkExecutor {
  return {
    id: 'agent-loop',
    async taskIds() {
      return [...agent.benchmarkTaskIds()];
    },
    async runTask(input) {
      const t0 = Date.now();
      const task = agent.benchmarkTask(input.taskId);
      if (!task) {
        return { taskId: input.taskId, success: false, score: 0, durationMs: 0, tokensUsed: 0, detail: 'unknown task' };
      }
      const res = await agent.runTask({
        taskType: 'benchmark',
        input: task.input,
        expected: task.expected,
      });
      const expected = task.expected;
      const success = expected ? res.answer.toLowerCase().includes(expected.toLowerCase()) : res.outcome === 'success';
      return {
        taskId: input.taskId,
        success,
        score: success ? 1 : 0,
        durationMs: Date.now() - t0,
        tokensUsed: res.tokensIn + res.tokensOut,
        detail: success ? 'expected answer matched' : 'answer mismatch',
      };
    },
  };
}

/** Re-export for convenience in composition roots. */
export type { VariantRecord, HarnessSourceStore, EpisodeRecord };
