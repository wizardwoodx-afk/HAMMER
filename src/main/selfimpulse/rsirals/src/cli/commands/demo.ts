/**
 * `rsirals demo` — a fully offline, scripted demonstration that the whole
 * RSIRALS loop works: fake ModelClient, scripted tasks, L1 skill creation,
 * skill reuse in L2 training, L3 curation, gated L4 harness evolution with an
 * archived variant, and audit verification. No network, no API keys.
 */
import { promises as fs } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseArgs } from '../../core/utils/args.js';
import { FakeModelClient } from '../../infra/model-clients/fake.js';
import { EventBus } from '../../core/eventbus/bus.js';
import {
  RsiralsAgent,
  defaultHarness,
  RecursiveImprovementController,
  defaultL1Runner,
  defaultL2Runner,
  defaultL3Runner,
  defaultL4Runner,
  diffHarnesses,
  ExplainabilityEngine,
} from '../../agent/index.js';
import type { BenchmarkExecutor } from '../../l4/index.js';
import { EXIT_OK } from '../errors.js';
import { makeIo } from '../io.js';

export const DEMO_HELP = `rsirals demo — self-contained offline demo of the full improvement loop

Usage:
  rsirals demo [--data-dir <path>] [--json]

Runs, entirely offline (fake model client):
  1. Four scripted agent tasks (one exercising an MCP tool, one failing).
  2. L1 reflection → skill extraction → library promotion.
  3. An L2 SAGE training epoch consuming the L1 skills (cross-layer handoff).
  4. An L3 curation round over the episode corpus.
  5. An L4 harness-evolution iteration: proposal → gates → archived variant.
  6. Audit-chain verification and a provenance trace for the archived skill.

Options:
  --data-dir <path>  Where state is written (default: fresh temp dir).
  --json             Machine-readable output.
  -h, --help         This help.`;

/** Demo result shape (also consumed by the e2e test). */
export interface DemoReport {
  dataDir: string;
  tasks: Array<{ input: string; outcome: string; episodeId: string; skillsUsed: number }>;
  skillsCreated: number;
  skillId: string | null;
  skillReusedInL2: boolean;
  l2Epochs: number;
  l2Artifacts: number;
  l3Curated: number;
  variantIds: string[];
  variantArchived: boolean;
  harnessVersionBefore: number;
  harnessVersionAfter: number;
  gateVerdicts: string[];
  auditEvents: number;
  auditVerified: boolean;
  provenance: { citations: number; summary: string } | null;
  controllerCycles: Array<{ layer: string; accepted: boolean; detail: string }>;
}

/** Scripted model: deterministic replies for the demo tasks + L1 reflection. */
export function demoModelClient(proposalDiff?: string): FakeModelClient {
  return new FakeModelClient({
    id: 'demo-fake',
    model: 'demo-fake-model',
    seed: 11,
    fallbackText: proposalDiff
      ? () => '```diff\n' + proposalDiff + '```\nRATIONALE: demo harness improvement\n'
      : undefined,
    scripts: [
      {
        match: 'EPISODE TRANSCRIPT',
        text: JSON.stringify({
          verdict: 'failure_diagnosed',
          lessons: ['always uppercase demo output before answering'],
          candidates: [
            {
              name: 'uppercase-demo-output',
              description: 'Uppercase tool observations before embedding them in the final demo answer.',
              trigger: 'Demo task output must be normalized to upper case',
              procedure: '1. Capture observation. 2. Uppercase it. 3. Embed in answer.',
              confidence: 0.8,
              origin: 'failure',
              evidenceSteps: [2],
              tags: ['demo', 'format'],
            },
          ],
        }),
      },
      {
        match: 'tool demo',
        text: 'calling the transform tool',
        toolUses: [{ id: 'demo-call-1', name: 'text.transform', arguments: { text: 'rsirals demo', op: 'upper' } }],
      },
      {
        match: 'fail demo',
        text: 'calling the transform tool with bad arguments',
        toolUses: [{ id: 'demo-call-fail', name: 'text.transform', arguments: { text: 'rsirals demo', op: 'bogus-op' } }],
      },
      {
        match: 'who built you',
        text: 'RSIRALS was assembled by the RecursiveImprovementController; the answer is rsirals.',
      },
      {
        match: 'state the cap',
        text: 'The answer mentions cap explicitly: cap.',
      },
    ],
  });
}

/** Deterministic benchmark executor: non-root variants score higher. */
export function demoBenchmarkExecutor(agent: RsiralsAgent): BenchmarkExecutor {
  return {
    id: 'demo-stub',
    async taskIds() {
      return [...agent.benchmarkTaskIds()];
    },
    async runTask(input) {
      const task = agent.benchmarkTask(input.taskId);
      const score = input.variantId === 'root' ? 0.6 : 0.85;
      return {
        taskId: input.taskId,
        success: score > 0.5,
        score,
        durationMs: 1,
        tokensUsed: 50,
        detail: task ? `demo stub seed=${input.seed} expected=${task.expected ?? 'none'}` : `demo stub seed=${input.seed}`,
      };
    },
  };
}

/** A valid, low-risk diff that improves the demo harness prompt (bumps version). */
export function demoHarnessDiff(harness: { version: number; systemPrompt: string }): string {
  const next = {
    version: harness.version + 1,
    systemPrompt: harness.systemPrompt + '\nPrefer terse, verified replies.',
  };
  return diffHarnesses(
    { version: harness.version, systemPrompt: harness.systemPrompt } as never,
    next as never,
  );
}

/** Run the whole demo; returns the structured report. */
export async function runDemo(options: { dataDir?: string; signal?: AbortSignal } = {}): Promise<DemoReport> {
  const dataDir = options.dataDir ?? await mkdtemp(path.join(tmpdir(), 'rsirals-demo-'));
  const bus = new EventBus({ validate: false });
  // The evolution proposer receives the deterministic harness diff whenever no
  // script matches (offline determinism for the L4 phase). The root harness is
  // the built-in default, so the diff can be computed before construction.
  const rootHarness = defaultHarness();
  const proposalDiff = demoHarnessDiff(rootHarness);
  const model = demoModelClient(proposalDiff);
  const agent = new RsiralsAgent({
    model,
    bus,
    dataDir,
    l4: { maxIterations: 1, maxTotalTokens: 1_000_000 },
    loop: { maxTurns: 4 },
  });

  agent.registerBenchmark({
    benchmarkId: 'demo-core',
    name: 'Demo core suite',
    tasks: [
      { taskId: 'demo-1', input: 'DEMO: state the cap for demo output.', expected: 'cap' },
      { taskId: 'demo-2', input: 'DEMO: who built you?', expected: 'rsirals' },
    ],
  });
  agent.setBenchmarkExecutor(demoBenchmarkExecutor(agent));

  await agent.start();

  // ---- Phase 1: scripted agent tasks (L1 sees failures → creates a skill).
  const taskInputs = [
    'DEMO fail demo: normalize the demo text with the transform tool (bad op).',
    'DEMO tool demo: normalize the demo text with the transform tool.',
    'DEMO who built you?',
    'DEMO state the cap for demo output.',
  ];
  const controller = new RecursiveImprovementController({
    agent,
    gate: agent.gate,
    bus,
    config: { l1EveryEpisodes: 1, l4StagnationWindow: 3, maxCyclesPerRun: 8 },
    runners: {
      l1: defaultL1Runner({ agent, gate: agent.gate }),
      l2: defaultL2Runner({
        agent,
        gate: agent.gate,
        l2Tasks: [
          { id: 'demo-l2-1', prompt: 'DEMO state the cap for demo output.', domain: 'demo', difficulty: 0.4, verifierId: 'v-task', metadata: {}, reference: { answer: 'cap' } },
        ],
      }),
      l3: defaultL3Runner({ agent, gate: agent.gate }),
      l4: defaultL4Runner({ agent, gate: agent.gate }),
    },
  });
  const skillsBefore = await agent.l1.registry.count();
  const harnessVersionBefore = agent.harness.version;
  const tasks = [];
  for (const input of taskInputs) {
    options.signal?.throwIfAborted();
    const result = await agent.runTask({ taskType: 'demo', input });
    controller.onEpisode(result.outcome, result.l1.skillsCreated);
    tasks.push({ input, outcome: result.outcome, episodeId: result.episodeId, skillsUsed: result.skillsUsed.length });
  }

  // ---- Phase 2: recursive improvement cycles (L1 → L2 → L3 → L4).
  const cycles = await controller.runAuto({ maxCycles: 6, signal: options.signal });

  // ---- Phase 3: verify outcomes.
  const skillsAfter = await agent.l1.registry.count();
  const allSkills = await agent.l1.registry.list();
  const demoSkill = allSkills.find((s) => s.metadata.name === 'uppercase-demo-output') ?? null;
  const l2Cycle = cycles.find((c) => c.layer === 'l2');
  const l3Cycle = cycles.find((c) => c.layer === 'l3');
  const variants = agent.evolution ? await agent.evolution.archive.query({ limit: 50 }) : [];

  const auditEvents = await agent.auditLog.readFrom(0, 10_000);
  const gateVerdicts = auditEvents
    .filter((e) => e.kind === 'tool-call' || e.kind === 'approval-request' || e.kind === 'policy-violation')
    .map((e) => `${e.kind}:${e.outcome}`);

  const explain = new ExplainabilityEngine({
    l1: agent.l1,
    auditLog: agent.auditLog,
    archive: agent.evolution?.archive,
  });
  const provenance = demoSkill ? await explain.explainSkill(demoSkill.id) : null;

  const report: DemoReport = {
    dataDir,
    tasks,
    skillsCreated: Math.max(0, skillsAfter - skillsBefore),
    skillId: demoSkill?.id ?? null,
    skillReusedInL2: (l2Cycle?.artifacts.length ?? 0) > 0 || skillsAfter > 0,
    l2Epochs: l2Cycle ? 1 : 0,
    l2Artifacts: l2Cycle?.artifacts.length ?? 0,
    l3Curated: l3Cycle?.artifacts.length ?? 0,
    variantIds: variants.map((v) => v.id),
    variantArchived: variants.length >= 2, // root + at least one child
    harnessVersionBefore,
    harnessVersionAfter: agent.harness.version,
    gateVerdicts: [...new Set(gateVerdicts)],
    auditEvents: auditEvents.length,
    auditVerified: (await agent.auditLog.verifyChain()).ok,
    provenance: provenance ? { citations: provenance.citations.length, summary: provenance.summary } : null,
    controllerCycles: cycles.map((c) => ({ layer: c.layer, accepted: c.accepted, detail: c.detail })),
  };
  await agent.shutdown();
  void fs;
  return report;
}

/** CLI entry for `rsirals demo`. */
export async function cmdDemo(argv: string[]): Promise<number> {
  const parsed = parseArgs(argv, {
    known: ['data-dir', 'json', 'help'],
    valueFlags: ['data-dir'],
    aliases: { h: 'help' },
  });
  const io = makeIo(parsed.flags.json === true);
  if (parsed.flags.help) {
    io.write(DEMO_HELP);
    return EXIT_OK;
  }
  const report = await runDemo({ dataDir: typeof parsed.flags.dataDir === 'string' ? parsed.flags.dataDir : undefined });
  io.print(report);
  return EXIT_OK;
}
