/**
 * @co-think/testkit — deterministic fixtures for engine tests and evals:
 * temp engine builder, scripted model proposals, fixture workspaces.
 */

import * as nodeFs from "node:fs";
import * as nodeOs from "node:os";
import * as nodePath from "node:path";
import { nowIso, type ModelConfig, type RunEventEnvelope } from "@co-think/contracts";
import { InMemorySecretsResolver } from "@co-think/providers";
import { buildEngine, startupEngine, type Engine, type EngineOptions } from "@co-think/agent-core";

export const TEST_MODEL_CONFIG: ModelConfig = {
  provider: "fake",
  model: "fake-test",
  apiKeyRef: null,
  baseUrl: null,
  temperature: 0,
  maxOutputTokens: 4096,
  timeoutMs: 30_000,
  maxRetries: 0,
  dataPolicy: { sendFileContents: true, redactionLevel: "standard" },
};

export interface TestEngineHandle {
  readonly engine: Engine;
  readonly workspace: string;
  readonly dbPath: string;
  readonly events: RunEventEnvelope[];
  close(): void;
}

export interface TestEngineConfig {
  readonly fixtureFiles?: Readonly<Record<string, string>>;
  readonly grantOperations?: readonly ("read" | "list" | "search" | "create" | "edit" | "delete" | "move")[];
  readonly writePolicy?: "draft-first" | "preview-approve" | "strict";
  readonly networkFetchAllowed?: boolean;
}

/** Build a fully wired engine against temp dirs with a fake model. */
export function createTestEngine(config: TestEngineConfig = {}): TestEngineHandle {
  const workspace = nodeFs.mkdtempSync(nodePath.join(nodeOs.tmpdir(), "cothink-ws-"));
  const dbPath = nodePath.join(nodeFs.mkdtempSync(nodePath.join(nodeOs.tmpdir(), "cothink-db-")), "test.db");
  for (const [name, content] of Object.entries(config.fixtureFiles ?? {})) {
    const target = nodePath.join(workspace, name);
    nodeFs.mkdirSync(nodePath.dirname(target), { recursive: true });
    nodeFs.writeFileSync(target, content);
  }
  const events: RunEventEnvelope[] = [];
  const options: EngineOptions = {
    dbOptions: { path: dbPath, synchronous: "OFF" },
    appVersion: "test",
    modelConfig: () => TEST_MODEL_CONFIG,
    secrets: new InMemorySecretsResolver(),
    onEvent: (envelope) => events.push(envelope),
  };
  const engine = buildEngine(options);
  engine.settings.set("writePolicy", config.writePolicy ?? "preview-approve");
  if (config.networkFetchAllowed === true) {
    engine.settings.set("networkFetchAllowed", true);
  }
  startupEngine(engine);
  engine.grants.add({
    path: workspace,
    label: "test-workspace",
    operations: config.grantOperations ?? ["read", "list", "search", "create", "edit", "move"],
  });
  return {
    engine,
    workspace,
    dbPath,
    events,
    close(): void {
      engine.lock.release();
      engine.db.close();
      nodeFs.rmSync(workspace, { recursive: true, force: true });
      nodeFs.rmSync(nodePath.dirname(dbPath), { recursive: true, force: true });
    },
  };
}

export async function settle(handle: TestEngineHandle, runId: string, timeoutMs = 8000): Promise<string | null> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    await sleep(15);
    const status = handle.engine.runs.get(runId)?.status ?? null;
    if (status !== null && status !== "running" && status !== "ready" && status !== "verifying" && status !== "planning") {
      return status;
    }
  }
  return handle.engine.runs.get(runId)?.status ?? null;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function eventsOf(handle: TestEngineHandle, runId: string, type?: string): readonly RunEventEnvelope[] {
  return handle.events.filter((event) => event.runId === runId && (type === undefined || event.type === type));
}

export function writeFile(workspace: string, name: string, content: string): string {
  const target = nodePath.join(workspace, name);
  nodeFs.mkdirSync(nodePath.dirname(target), { recursive: true });
  nodeFs.writeFileSync(target, content);
  return target;
}

export function readFile(workspace: string, name: string): string {
  return nodeFs.readFileSync(nodePath.join(workspace, name), "utf8");
}

export { nowIso, startupEngine };
