/**
 * Shared test helpers for the agent suite: offline RsiralsAgent wiring with
 * a scripted fake ModelClient and temp data directories.
 */
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventBus } from '../../src/core/eventbus/bus.js';
import { FakeModelClient, type FakeScriptEntry } from '../../src/infra/model-clients/fake.js';
import { RsiralsAgent, defaultHarness, diffHarnesses } from '../../src/agent/index.js';

export interface AgentWorld {
  agent: RsiralsAgent;
  model: FakeModelClient;
  bus: EventBus;
  dataDir: string;
}

/** Scripted L1 reflection reply (critique + one skill candidate). */
export function reflectionScript(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    verdict: 'failure_diagnosed',
    lessons: ['always validate tool arguments'],
    candidates: [
      {
        name: 'validate-tool-arguments',
        description: 'Validate tool arguments against the schema before calling the tool.',
        trigger: 'Any tool call with unvalidated arguments',
        procedure: '1. Read the tool schema. 2. Validate args. 3. Call the tool.',
        confidence: 0.8,
        origin: 'failure',
        evidenceSteps: [2],
        tags: ['tools', 'validation'],
        ...overrides,
      },
    ],
  });
}

const DIFF_TOOL_BAD: FakeScriptEntry = {
  match: 'fail demo',
  text: 'calling the transform tool with bad arguments',
  toolUses: [{ id: 'call-fail', name: 'text.transform', arguments: { text: 'x', op: 'bogus-op' } }],
};

const DIFF_TOOL_OK: FakeScriptEntry = {
  match: 'tool demo',
  text: 'calling the transform tool',
  toolUses: [{ id: 'call-ok', name: 'text.transform', arguments: { text: 'hello world', op: 'upper' } }],
};

/**
 * Offline agent world: scripted model (reflection + tool tasks), temp dataDir
 * so the L4 archive and audit log are real files.
 */
export async function makeAgentWorld(options: {
  scripts?: FakeScriptEntry[];
  proposalDiff?: string;
  l4?: { maxIterations?: number };
} = {}): Promise<AgentWorld> {
  const dataDir = await mkdtemp(join(tmpdir(), 'rsirals-agent-'));
  const bus = new EventBus({ validate: false });
  const model = new FakeModelClient({
    id: 'test-fake',
    model: 'fake-test-model',
    seed: 3,
    scripts: [
      { match: 'EPISODE TRANSCRIPT', text: reflectionScript() },
      DIFF_TOOL_BAD,
      DIFF_TOOL_OK,
      ...(options.scripts ?? []),
    ],
    fallbackText: options.proposalDiff
      ? () => '```diff\n' + options.proposalDiff + '```\nRATIONALE: test harness improvement\n'
      : undefined,
  });
  const agent = new RsiralsAgent({
    model,
    bus,
    dataDir,
    l4: { maxIterations: options.l4?.maxIterations ?? 3 },
    loop: { maxTurns: 4 },
  });
  return { agent, model, bus, dataDir };
}

/** A valid, version-bumping diff against the default harness prompt file. */
export function goodHarnessDiff(): string {
  const h = defaultHarness();
  return diffHarnesses(h, {
    ...h,
    version: h.version + 1,
    systemPrompt: h.systemPrompt + '\nPrefer terse, verified replies.',
  });
}

/** Deterministic benchmark executor: non-root variants score higher. */
export function stubBenchmarkExecutor(agent: RsiralsAgent, base = 0.6, boost = 0.25): import('../../src/l4/index.js').BenchmarkExecutor {
  return {
    id: 'spec-stub',
    async taskIds() {
      return [...agent.benchmarkTaskIds()];
    },
    async runTask(input) {
      const score = input.variantId === 'root' ? base : Math.min(1, base + boost);
      return { taskId: input.taskId, success: score > 0.5, score, durationMs: 1, tokensUsed: 40, detail: `stub seed=${input.seed}` };
    },
  };
}

/** Register a small benchmark suite on the agent. */
export function registerDemoBenchmark(agent: RsiralsAgent): void {
  agent.registerBenchmark({
    benchmarkId: 'spec-core',
    name: 'Spec core suite',
    tasks: [
      { taskId: 'spec-1', input: 'spec task one', expected: 'one' },
      { taskId: 'spec-2', input: 'spec task two', expected: 'two' },
    ],
  });
}
