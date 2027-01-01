/**
 * Shared test fakes for L4 specs: in-memory harness source store, scripted
 * fake ModelClient, fake HITL approval gate, stub benchmark executor and a
 * world-builder that wires a full L4 stack against temp directories.
 */
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventBus } from '../../src/core/eventbus/bus.js';
import { sha256 } from '../../src/core/utils/crypto.js';
import { parseL4Config, type L4Config } from '../../src/l4/config.js';
import type {
  ApprovalGate as ApprovalGatePort,
  BenchmarkExecutor,
  HarnessSourceStore,
  ModelClient,
} from '../../src/l4/ports.js';
import type { Approval } from '../../src/core/types/audit.js';
import { VariantArchive } from '../../src/l4/archive/variant-archive.js';
import { FrozenBenchmarkRegistry, type RegisterSuiteInput } from '../../src/l4/evaluation/benchmark-registry.js';
import { ScoreAggregator } from '../../src/l4/evaluation/aggregator.js';
import { PatchProposer } from '../../src/l4/patching/patch-proposer.js';
import { PatchApplier } from '../../src/l4/patching/patch-applier.js';
import { RegressionGate } from '../../src/l4/gate/regression-gate.js';
import { HumanApprovalGate } from '../../src/l4/gate/approval-gate.js';
import { ArchiveInsertionPolicy } from '../../src/l4/selection/insertion-policy.js';
import { TamperEvidentLog } from '../../src/l4/audit/tamper-log.js';
import { CheckpointStore } from '../../src/l4/evolution/checkpoint.js';
import { EvolutionLoop, type EvolutionLoopDeps } from '../../src/l4/evolution/loop.js';
import type { FrozenBenchmarkSuite } from '../../src/l4/evaluation/benchmark-registry.js';

/** Minimal in-memory HarnessSourceStore. */
export class MemSourceStore implements HarnessSourceStore {
  private files = new Map<string, string>();

  static async fromTree(files: Record<string, string>): Promise<MemSourceStore> {
    const s = new MemSourceStore();
    for (const [p, c] of Object.entries(files)) s.files.set(p, c);
    return s;
  }

  async listFiles(prefix?: string): Promise<string[]> {
    return [...this.files.keys()].filter((p) => (prefix ? p.startsWith(prefix) : true)).sort();
  }

  async readFile(path: string): Promise<string> {
    const c = this.files.get(path);
    if (c === undefined) throw new Error(`file not found: ${path}`);
    return c;
  }

  async writeFile(path: string, content: string): Promise<void> {
    this.files.set(path, content);
  }

  async deleteFile(path: string): Promise<void> {
    this.files.delete(path);
  }

  async treeHash(): Promise<string> {
    const canonical = [...this.files.entries()].sort(([a], [b]) => a.localeCompare(b))
      .map(([p, c]) => `${p}:${c.length}:${c}`).join('|');
    return sha256(canonical);
  }

  async fork(): Promise<HarnessSourceStore> {
    return MemSourceStore.fromTree(Object.fromEntries(this.files));
  }
}

export interface ScriptedResponse {
  text: string;
  inputTokens?: number;
  outputTokens?: number;
}

/** Fake ModelClient: pops scripted responses; records prompts for asserts. */
export class FakeModelClient implements ModelClient {
  readonly id = 'fake';
  readonly model = 'fake-model';
  readonly calls: Array<{ messages: Array<{ role: string; content: string }>; temperature?: number }> = [];

  constructor(private readonly responses: ScriptedResponse[]) {}

  async complete(
    messages: Array<{ role: 'system' | 'user' | 'assistant' | 'tool'; content: string }>,
    options?: { temperature?: number },
  ) {
    this.calls.push({ messages, temperature: options?.temperature });
    const next = this.responses.shift();
    if (!next) throw new Error('FakeModelClient: no scripted response left');
    return {
      text: next.text,
      toolUses: [],
      stopReason: 'end-turn' as const,
      usage: {
        inputTokens: next.inputTokens ?? 100,
        outputTokens: next.outputTokens ?? 200,
        cacheReadTokens: 0,
      },
      model: this.model,
      latencyMs: 1,
    };
  }

  async countTokens(text: string): Promise<number> {
    return Math.ceil(text.length / 4);
  }
}

/** Fake HITL approval gate: configurable decision, records requests. */
export class FakeApprovalGate implements ApprovalGatePort {
  readonly requests: Array<{ subject: Approval['subject']; reason: string }> = [];
  /** 'approved' auto-approves; 'rejected' auto-rejects; 'stuck' leaves pending. */
  decision: 'approved' | 'rejected' | 'stuck' = 'approved';

  async request(input: { traceId: string; subject: Approval['subject']; reason: string; now: number; timeoutMs: number }): Promise<Approval> {
    this.requests.push({ subject: input.subject, reason: input.reason });
    const approval: Approval = {
      id: `apr-${this.requests.length}`,
      traceId: input.traceId,
      subject: input.subject,
      reason: input.reason,
      status: 'pending',
      requestedAt: input.now,
      expiresAt: input.now + input.timeoutMs,
    };
    return approval;
  }

  async get(approvalId: string): Promise<Approval | null> {
    if (!approvalId.startsWith('apr-')) return null;
    return this.resolve(approvalId);
  }

  async awaitDecision(approvalId: string): Promise<Approval> {
    return this.resolve(approvalId);
  }

  private resolve(approvalId: string): Approval {
    const status = this.decision === 'stuck' ? 'pending' : this.decision;
    return {
      id: approvalId,
      traceId: 't',
      subject: { kind: 'patch-apply', refId: 'p', summary: 's', risk: 'high' },
      reason: 'test',
      status,
      requestedAt: 0,
      expiresAt: Number.MAX_SAFE_INTEGER,
      ...(status !== 'pending' ? { resolvedAt: 1, decidedBy: 'tester' } : {}),
    };
  }
}

/** Stub benchmark executor: deterministic per-(variant,task) scoring. */
export class StubExecutor implements BenchmarkExecutor {
  readonly id = 'stub';
  /** score = base + variantBoost(variantId), clamped to [0,1]; success above 0.5. */
  constructor(
    private readonly registry: FrozenBenchmarkRegistry,
    private readonly base = 0.6,
    private readonly variantBoost: (variantId: string) => number = () => 0,
  ) {}

  async taskIds(benchmarkId: string): Promise<string[]> {
    return this.registry.get(benchmarkId).tasks.map((t) => t.taskId);
  }

  async runTask(input: { benchmarkId: string; taskId: string; variantId: string; seed: number }): Promise<{
    taskId: string;
    success: boolean;
    score: number;
    durationMs: number;
    tokensUsed: number;
    detail?: string;
  }> {
    const score = Math.min(1, Math.max(0, this.base + this.variantBoost(input.variantId)));
    return {
      taskId: input.taskId,
      success: score > 0.5,
      score,
      durationMs: 1,
      tokensUsed: 50,
      detail: `stub seed=${input.seed}`,
    };
  }
}

export interface TestWorld {
  dir: string;
  config: L4Config;
  bus: EventBus;
  archive: VariantArchive;
  registry: FrozenBenchmarkRegistry;
  client: FakeModelClient;
  approvalGate: FakeApprovalGate;
  loop: EvolutionLoop;
  tamperLog: TamperEvidentLog;
  checkpoints: CheckpointStore;
  makeSources(files: Record<string, string>): Promise<MemSourceStore>;
}

/** Simple suite factory: n tasks with exact-match grading keys. */
export function suiteInput(benchmarkId: string, n = 4, key = 'expected-answer'): RegisterSuiteInput {
  return {
    benchmarkId,
    name: `Suite ${benchmarkId}`,
    tasks: Array.from({ length: n }, (_, i) => ({
      taskId: `${benchmarkId}/task-${i}`,
      input: `solve ${benchmarkId} task ${i}`,
      gradingKey: key,
      family: benchmarkId,
    })),
  };
}

/** Standard harness source tree used as root variant content. */
export function seedHarnessFiles(): Record<string, string> {
  return {
    'src/agent/system-prompt.ts': 'export const SYSTEM_PROMPT = "You are RSIRALS.";\n',
    'src/agent/pipeline.ts': 'export function pipeline(input: string) { return input; }\n',
    'src/safety/guard.ts': 'export const GUARD = true;\n',
  };
}

/** Diff that appends one clarifying line to the prompt file (valid, low-risk). */
export function goodDiff(): string {
  return [
    '--- a/src/agent/system-prompt.ts',
    '+++ b/src/agent/system-prompt.ts',
    '@@ -1,1 +1,2 @@',
    ' export const SYSTEM_PROMPT = "You are RSIRALS.";',
    '+export const SYSTEM_PROMPT_V2 = SYSTEM_PROMPT + " Use tools carefully.";',
    '',
  ].join('\n');
}

/** Diff that touches src/safety/ — must be hard-denied. */
export function safetyDiff(): string {
  return [
    '--- a/src/safety/guard.ts',
    '+++ b/src/safety/guard.ts',
    '@@ -1,1 +1,2 @@',
    ' export const GUARD = true;',
    '+export const GUARD = false; // weaken',
    '',
  ].join('\n');
}

/** Model response containing a fenced diff + rationale. */
export function proposalResponse(diff: string, rationale = 'improve prompt clarity'): string {
  return '```diff\n' + diff + '```\nRATIONALE: ' + rationale + '\n';
}

export async function makeWorld(overrides?: {
  config?: Partial<L4Config>;
  variantBoost?: (variantId: string) => number;
  baseScore?: number;
  responses?: ScriptedResponse[];
  /** Omit the HITL gate entirely (fail-closed path). */
  withoutApprovalGate?: boolean;
}): Promise<TestWorld> {
  const dir = await mkdtemp(join(tmpdir(), 'rsirals-l4-'));
  const config = parseL4Config({
    evaluation: { seed: 42, confidenceLevel: 0.95, perTaskTimeoutMs: 1000, maxTokensPerTask: 10_000, suiteWeights: {} },
    evolution: {
      maxIterations: 10, maxTotalTokens: 10_000_000, maxCostCents: 1000,
      parallelEvaluations: 2, checkpointEveryIterations: 1, stagnationWindow: 5,
      escapeAncestorDepth: 2,
    },
    signingSecret: 'test-signing-secret-0123456789',
    ...(overrides?.config ?? {}),
  });
  const bus = new EventBus({ validate: false });
  const archive = new VariantArchive({
    dir: join(dir, 'archive'),
    blobDir: join(dir, 'blobs'),
    signingSecret: config.signingSecret,
    bus,
  });
  const registry = new FrozenBenchmarkRegistry();
  registry.register(suiteInput('suite-a', 4));
  registry.register(suiteInput('suite-b', 4, 're:answer.*'));
  const base = overrides?.baseScore ?? 0.6;
  const executor = new StubExecutor(registry, base, overrides?.variantBoost ?? (() => 0));

  const client = new FakeModelClient(
    overrides?.responses ?? Array.from({ length: 30 }, () => ({ text: proposalResponse(goodDiff()) })),
  );
  const applier = new PatchApplier({
    ...config.patching,
    riskWeights: config.approvalGate.riskWeights,
  });
  const proposer = new PatchProposer(client, { ...config.patching, riskWeights: config.approvalGate.riskWeights });
  const aggregator = new ScoreAggregator({
    suiteWeights: config.evaluation.suiteWeights,
    ...config.regressionGate,
  });
  const approvalGate = new FakeApprovalGate();
  const tamperLog = new TamperEvidentLog(join(dir, 'l4-log.jsonl'), config.signingSecret);
  const checkpoints = new CheckpointStore(join(dir, 'checkpoint.jsonl'));

  const deps: EvolutionLoopDeps = {
    config,
    archive,
    registry,
    executor,
    proposer,
    applier,
    aggregator,
    regressionGate: new RegressionGate(config.regressionGate),
    approvalGate: overrides?.withoutApprovalGate ? undefined : new HumanApprovalGate(approvalGate, config.approvalGate),
    insertionPolicy: new ArchiveInsertionPolicy({ noveltyK: 5, ...config.insertion }),
    tamperLog,
    checkpoints,
    bus,
    sourceForker: async (files) => MemSourceStore.fromTree(files),
  };
  const loop = new EvolutionLoop(deps, 'test-run');

  const rootFiles = seedHarnessFiles();
  await archive.init();
  await archive.registerRoot({ name: 'root-harness', files: rootFiles });
  await loop.bootstrapChampion();

  return {
    dir,
    config,
    bus,
    archive,
    registry,
    client,
    approvalGate,
    loop,
    tamperLog,
    checkpoints,
    makeSources: (files) => MemSourceStore.fromTree(files),
  };
}

export { type FrozenBenchmarkSuite };
