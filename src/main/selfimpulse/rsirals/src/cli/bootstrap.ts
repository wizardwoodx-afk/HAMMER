/**
 * CLI bootstrap: config loading, agent construction with profile application,
 * run-controller wiring. Shared by all commands so behavior stays uniform.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { loadConfig, type LoadedConfig } from '../core/config/loader.js';
import { buildAllClients } from '../infra/model-clients/factory.js';
import { FakeModelClient } from '../infra/model-clients/fake.js';
import { RsiralsAgent, bootstrapProfile, type AgentProfile, getProfile } from '../agent/index.js';
import { RunController } from '../agent/run/run-controller.js';
import { ExplainabilityEngine } from '../agent/explain.js';
import { usageError } from './errors.js';

/** Resolve the effective config (file → env) for the CLI. */
export function loadCliConfig(configPath?: string): LoadedConfig {
  return loadConfig(configPath ? { filePath: configPath } : {});
}

export interface CreateAgentOptions {
  /** Profile id ('research-agent' | 'coding-agent' | 'ops-agent'). */
  profileId?: string;
  /** Data directory override (CLI --data-dir wins over config). */
  dataDir?: string;
  /** Force the offline fake model client (demo/tests). */
  offline?: boolean;
  /** Override token budgets for L4 evolution. */
  maxIterations?: number;
}

/** Build a configured agent: model client from infra (or fake when offline). */
export async function createAgentForCli(config: LoadedConfig, opts: CreateAgentOptions = {}): Promise<{ agent: RsiralsAgent; profile: AgentProfile; dataDir: string }> {
  const profile = opts.profileId ? getProfile(opts.profileId) : null;
  const dataDir = path.resolve(opts.dataDir ?? config.config.store.dataDir);
  await fs.mkdir(dataDir, { recursive: true });

  let model;
  if (opts.offline) {
    model = offlineModelClient();
  } else {
    const built = buildAllClients(config.config.models);
    model = built.byId.get('primary') ?? built.clients[0];
    if (!model) throw usageError('config.models must define at least one client');
  }

  const agent = new RsiralsAgent({
    model,
    dataDir,
    harness: profile?.harness,
    signingSecret: process.env.RSIRALS_AUDIT_SECRET ?? 'rsirals-dev-signing-secret-change-me',
    l4: { maxIterations: opts.maxIterations ?? 10 },
  });

  if (profile) {
    await applyProfile(agent, profile);
  }
  return { agent, profile: profile ?? getProfile('research-agent'), dataDir };
}

/** Apply a profile: validated harness swap, skill seeding, benchmark suites. */
export async function applyProfile(agent: RsiralsAgent, profile: AgentProfile): Promise<void> {
  await bootstrapProfile(agent, profile);
}

/** Deterministic offline model client used by `rsirals demo` and tests. */
export function offlineModelClient(): FakeModelClient {
  return new FakeModelClient({
    id: 'offline-fake',
    model: 'fake-model',
    seed: 7,
  });
}

/** Build a RunController driving the given agent. */
export function buildRunController(
  agent: RsiralsAgent,
  checkpointPath?: string,
  concurrency = 1,
): RunController {
  return new RunController({
    execute: (task, signal) => agent.runTask(task, signal),
    concurrency,
    checkpointPath: checkpointPath ?? null,
  });
}

/** Build the explainability engine over an agent's stores. */
export function buildExplainability(agent: RsiralsAgent): ExplainabilityEngine {
  return new ExplainabilityEngine({
    l1: agent.l1,
    auditLog: agent.auditLog,
    archive: agent.evolution?.archive,
  });
}
