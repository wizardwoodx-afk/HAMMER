// runPlan replanner-null fallback (audit remediation, 2026-12-12).
/**
 * When the replan hook returns null (hook unavailable or its model call
 * failed), the runner must NOT hard-fail the whole run on the first null.
 * Instead it resets failed steps to pending and retries them under the
 * same replan budget; only when that budget is spent does the run fail.
 *
 * Both fallback sites are exercised:
 * - loop-top (a resumed plan whose only step is already `failed`), and
 * - batch-decide (a step fails with its attempt budget spent, triggering
 *   a replan that comes back null).
 *
 * The drive step is the built-in `llm.reason` marker against a stub
 * gateway: first call fails transiently, later calls succeed. No tools,
 * no gate, no disk — todo.md writes land in an in-memory HostFs.
 */
import { describe, expect, it } from "vitest";
import type { IGateway } from "../shared/gateway";
import type { Plan, PlanStep } from "../shared/plan";
import type { HostFs } from "../host/types";
import { createInMemoryStorage } from "../storage/memory";
import { resolveExecutorDeps } from "./createExecutor";
import { runPlan } from "./runner";
import { NullEvents, type ExecutorDeps } from "./types";

const FIXED_NOW = "2026-01-01T00:00:00.000Z";

/** Map-backed HostFs: enough for todo.md render + mark syncs. */
function memoryFs(): HostFs {
  const files = new Map<string, string>();
  const ok = (content: string) => ({ ok: true as const, content, bytes: Buffer.byteLength(content) });
  const fail = (code: string, message: string) => ({ ok: false as const, code, message });
  return {
    async readFile(path) {
      const content = files.get(path);
      return content === undefined ? fail("not_found", `no such file: ${path}`) : ok(content);
    },
    async writeFile(path, content) {
      files.set(path, content);
      return { ok: true as const, bytes: Buffer.byteLength(content) };
    },
    async appendFile(path, content) {
      files.set(path, (files.get(path) ?? "") + content);
      return { ok: true as const };
    },
    async stat(path) {
      return files.has(path)
        ? { path, kind: "file" as const, bytes: Buffer.byteLength(files.get(path) ?? ""), modifiedAt: FIXED_NOW }
        : null;
    },
    async list() {
      return [];
    },
    async mkdir() {
      return { ok: true as const };
    },
    async rm(path) {
      files.delete(path);
      return { ok: true as const };
    },
    async rename(from, to) {
      const content = files.get(from);
      if (content === undefined) return fail("not_found", `no such file: ${from}`);
      files.set(to, content);
      files.delete(from);
      return { ok: true as const };
    },
    async exists(path) {
      return files.has(path);
    },
  };
}

/**
 * Gateway stub: fails `failures` times with a transient provider error,
 * then succeeds. `calls()` counts invocations.
 */
function stubGateway(failures: number): { gateway: IGateway; calls: () => number } {
  let calls = 0;
  const gateway: IGateway = {
    async call() {
      calls += 1;
      if (calls <= failures) {
        return {
          ok: false as const,
          failure: { kind: "provider_error" as const, message: "transient 503", attempts: 1, lastError: "503" },
        };
      }
      return {
        ok: true as const,
        response: {
          output: "done",
          text: "done",
          usage: { inputTokens: 1, outputTokens: 1, cachedInputTokens: 0, costUsd: 0 },
          model: "stub-model",
          provider: "stub",
          attempts: 1,
          warnings: [],
          durationMs: 1,
        },
      };
    },
    budget: () => undefined,
    setBudget: () => {},
    routing: () => [],
    setRouting: () => {},
    providers: () => [],
    cacheHitRate: () => undefined,
    recordUsage: () => {},
  };
  return { gateway, calls: () => calls };
}

function makeDeps(gateway: IGateway, config: Parameters<typeof resolveExecutorDeps>[0]["config"]): ExecutorDeps {
  const storage = createInMemoryStorage();
  return resolveExecutorDeps({
    runId: "run-replan-test",
    workspaceRoot: "/co-work",
    principal: "tester",
    config: { maxParallel: 1, stalePlanAfterSteps: 100, ...config },
    registry: {
      register: () => ({ kind: "rejected", reason: "test registry is read-only" }) as never,
      unregister: () => false,
      get: () => undefined,
      getVersion: () => undefined,
      list: () => [],
      digest: () => [],
      search: () => [],
      families: () => [],
      size: () => 0,
    },
    gate: {
      decide: async () => ({ allow: false as const, reason: "no tools in this test", code: "policy_denied" as const }),
    },
    gateway,
    artifacts: storage.artifacts,
    checkpoints: storage.checkpoints,
    approvals: storage.approvals,
    fs: memoryFs(),
    clock: () => FIXED_NOW,
    events: new NullEvents(),
  });
}

function reasonStep(overrides: Partial<PlanStep>): PlanStep {
  return {
    id: "s1",
    title: "Reason once",
    action: "llm.reason",
    args: { prompt: "say done" },
    dependsOn: [],
    checks: [],
    riskLevel: "low",
    status: "pending",
    resultRef: null,
    attempts: 0,
    usesSkill: null,
    ...overrides,
  };
}

function planWith(step: PlanStep): Plan {
  return {
    goal: "exercise the replanner-null fallback",
    assumptions: [],
    steps: [step],
    openQuestions: [],
    createdAt: FIXED_NOW,
    modelUsed: "stub-model",
    depth: "fast",
    revision: 0,
  };
}

describe("runPlan replanner-null fallback", () => {
  it("loop-top: a failed step is reset to pending and retried when the replanner returns null", async () => {
    const { gateway, calls } = stubGateway(0);
    const deps = makeDeps(gateway, { maxReplans: 3, maxStepAttempts: 2 });
    // A resumed run arrives with its only step already failed: the loop-top
    // path fires before any dispatch.
    const plan = planWith(reasonStep({ status: "failed", attempts: 1 }));
    let replans = 0;

    const result = await runPlan(plan, deps, {
      replan: async () => {
        replans += 1;
        return null;
      },
    });

    expect(result.kind).toBe("complete");
    expect(result.replansUsed).toBe(1);
    expect(replans).toBe(1);
    expect(calls()).toBe(1);
    expect(result.plan.steps[0]?.status).toBe("done");
  });

  it("batch-decide: a spent attempt budget triggers one null replan, then the fallback retry succeeds", async () => {
    const { gateway, calls } = stubGateway(1);
    // maxStepAttempts 1: the first failure goes straight to replan.
    const deps = makeDeps(gateway, { maxReplans: 3, maxStepAttempts: 1 });
    const plan = planWith(reasonStep({}));
    let replans = 0;

    const result = await runPlan(plan, deps, {
      replan: async () => {
        replans += 1;
        return null;
      },
    });

    expect(result.kind).toBe("complete");
    expect(result.replansUsed).toBe(1);
    expect(replans).toBe(1);
    expect(calls()).toBe(2);
    expect(result.plan.steps[0]?.status).toBe("done");
  });

  it("stops at the replan budget instead of retrying a permanently failing step forever", async () => {
    const { gateway, calls } = stubGateway(Number.POSITIVE_INFINITY);
    const deps = makeDeps(gateway, { maxReplans: 1, maxStepAttempts: 1 });
    const plan = planWith(reasonStep({}));
    let replans = 0;

    const result = await runPlan(plan, deps, {
      replan: async () => {
        replans += 1;
        return null;
      },
    });

    expect(result.kind).toBe("failed");
    expect(result.reason).toContain("budget exhausted");
    expect(replans).toBe(1);
    expect(calls()).toBe(2);
  });
});
