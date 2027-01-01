import { describe, expect, it } from "vitest";
import {
  BUILTIN_TOOL_NAMES,
  FieldChecks,
  ToolCatalog,
  ToolRunner,
  ToolSafetyClass,
  ok,
  registerBuiltinTools,
  type ToolDefinition,
  type ToolIntent,
} from "@co-think/tools";

function localTool(name: string, overrides: Partial<ToolDefinition> = {}): ToolDefinition {
  return {
    name,
    description: name,
    safety: ToolSafetyClass.Local,
    blastRadius: "none",
    spoonCost: 0.1,
    readOnly: true,
    fields: [],
    dryRun: async () => ok({ preview: true }),
    execute: async () => ok({ done: true }),
    ...overrides,
  };
}

describe("pipeline stages", () => {
  it("resolves, validates, runs, and journals a successful call", async () => {
    const catalog = new ToolCatalog();
    catalog.register(localTool("ops.echo"));
    const runner = new ToolRunner(catalog, { now: () => 100 });

    const result = await runner.run({ tool: "ops.echo", args: {} });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.status).toBe("ok");
    expect(result.value.stage).toBe("execute");
    expect(result.value.reason).toBe("executed");
    expect(result.value.at).toBe(100);
    expect(result.value.durationMs).toBe(0);
    expect(result.value.value).toEqual({ done: true });
    expect(runner.entries()).toHaveLength(1);
  });

  it("records the failing stage for unresolved and invalid calls", async () => {
    const catalog = new ToolCatalog();
    catalog.register(
      localTool("ops.write", {
        fields: [{ name: "title", required: true, validate: FieldChecks.string(1, 10), description: "Title" }],
      }),
    );
    const runner = new ToolRunner(catalog, { now: () => 7 });

    const missing = await runner.run({ tool: "ops.missing", args: {} });
    expect(missing.ok).toBe(false);
    if (missing.ok) return;
    expect(missing.error.code).toBe("tool/unknown");
    expect(runner.entries().at(-1)?.status).toBe("unresolved");
    expect(runner.entries().at(-1)?.stage).toBe("resolve");

    const invalid = await runner.run({ tool: "ops.write", args: {} });
    expect(invalid.ok).toBe(false);
    if (invalid.ok) return;
    expect(invalid.error.code).toBe("tools/invalid-arguments");
    expect(runner.entries().at(-1)?.status).toBe("invalid");
    expect(runner.entries().at(-1)?.stage).toBe("validate");
  });
});

describe("authorization gate", () => {
  it("runs the injected authorize callback and records a denial", async () => {
    const catalog = new ToolCatalog();
    catalog.register(localTool("ops.net", { safety: ToolSafetyClass.Net, blastRadius: "single" }));
    const runner = new ToolRunner(catalog);

    const denied = await runner.run({
      tool: "ops.net",
      args: {},
      authorize: () => ({ allowed: false, reason: "no grant" }),
    });
    expect(denied.ok).toBe(false);
    if (denied.ok) return;
    expect(denied.error.code).toBe("policy/denied");
    expect(runner.entries().at(-1)?.status).toBe("denied");
    expect(runner.entries().at(-1)?.stage).toBe("gate");
    expect(runner.entries().at(-1)?.gated).toBe(true);

    const allowed = await runner.run({
      tool: "ops.net",
      args: {},
      authorize: () => ({ allowed: true, reason: "granted" }),
    });
    expect(allowed.ok).toBe(true);
    if (allowed.ok) expect(allowed.value.gated).toBe(true);
  });

  it("refuses a blast radius above the ceiling", async () => {
    const catalog = new ToolCatalog();
    catalog.register(localTool("ops.delete", { blastRadius: "shared" }));
    const runner = new ToolRunner(catalog, { blastCeiling: "none" });

    const result = await runner.run({ tool: "ops.delete", args: {} });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("policy/denied");
    expect(result.error.message).toContain("exceeds the ceiling");
    expect(runner.entries().at(-1)?.status).toBe("denied");
  });
});

describe("dry run", () => {
  it("rehearses without calling execute", async () => {
    let executions = 0;
    const catalog = new ToolCatalog();
    catalog.register(
      localTool("ops.write", {
        dryRun: async () => ok({ wouldWrite: true }),
        execute: async () => {
          executions += 1;
          return ok({ written: true });
        },
      }),
    );
    const runner = new ToolRunner(catalog);

    const result = await runner.run({ tool: "ops.write", args: {}, dryRun: true });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.status).toBe("dry-run");
    expect(result.value.stage).toBe("dry-run");
    expect(result.value.value).toEqual({ wouldWrite: true });
    expect(executions).toBe(0);
    expect(runner.entries()).toHaveLength(1);
  });
});

describe("timeout", () => {
  it("aborts a hanging execute and journals the timeout", async () => {
    const catalog = new ToolCatalog();
    catalog.register(
      localTool("ops.hang", {
        execute: async (_args, ctx) => {
          await new Promise<never>((_, reject) => {
            ctx.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
          });
          return ok({});
        },
      }),
    );
    const runner = new ToolRunner(catalog, { timeoutMs: 15 });

    const result = await runner.run({ tool: "ops.hang", args: {} });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("tool/timeout");
    expect(runner.entries().at(-1)?.status).toBe("timeout");
    expect(runner.entries().at(-1)?.stage).toBe("execute");
  });
});

describe("journaling", () => {
  it("redacts sensitive arguments and truncates long strings", async () => {
    const catalog = new ToolCatalog();
    catalog.register(localTool("ops.args"));
    const runner = new ToolRunner(catalog);

    await runner.run({
      tool: "ops.args",
      args: { apiToken: "s3cr3t", password: "pw", note: "x".repeat(300), count: 2 },
    });
    const record = runner.entries()[0];
    expect(record?.argsRedacted.apiToken).toBe("****");
    expect(record?.argsRedacted.password).toBe("****");
    expect(String(record?.argsRedacted.note).length).toBeLessThan(300);
    expect(record?.argsRedacted.count).toBe(2);
  });

  it("bounds the journal to the configured size", async () => {
    const catalog = new ToolCatalog();
    catalog.register(localTool("ops.echo"));
    const runner = new ToolRunner(catalog, { journalLimit: 2, now: () => 1 });

    for (let i = 0; i < 5; i++) {
      expect((await runner.run({ tool: "ops.echo", args: {} })).ok).toBe(true);
    }
    expect(runner.entries()).toHaveLength(2);
    expect(runner.recent(1)).toHaveLength(1);
    expect(runner.perTool()["ops.echo"]?.runs).toBe(2);
  });
});

describe("builtin specifications", () => {
  it("registers ten side-effect-free tool definitions", () => {
    const catalog = new ToolCatalog();
    const names = registerBuiltinTools(catalog);
    expect(names).toEqual([...BUILTIN_TOOL_NAMES]);
    expect(names).toHaveLength(10);
    expect(catalog.size).toBe(10);
    expect(catalog.namespacesList()).toEqual(["drafts", "notes", "reminders", "state"]);
    expect(catalog.autoRunnable("none")).toHaveLength(8);
    expect(registerBuiltinTools(catalog)).toEqual([]);
  });

  it("returns a structured intent from a write tool and rejects bad arguments", async () => {
    const catalog = new ToolCatalog();
    registerBuiltinTools(catalog);
    const runner = new ToolRunner(catalog, { now: () => 0 });

    const created = await runner.run({ tool: "notes.create", args: { title: "Hello", tags: ["a"] } });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const intent = (created.value.value as { intent: ToolIntent }).intent;
    expect(intent.tool).toBe("notes.create");
    expect(intent.operation).toBe("note.create");
    expect(intent.effect).toBe("local-write");
    expect(intent.payload.title).toBe("Hello");

    const invalid = await runner.run({ tool: "notes.create", args: {} });
    expect(invalid.ok).toBe(false);
    if (invalid.ok) return;
    expect(invalid.error.code).toBe("tools/invalid-arguments");
  });

  it("keeps read-only tools free of side effects", async () => {
    const catalog = new ToolCatalog();
    registerBuiltinTools(catalog);
    const runner = new ToolRunner(catalog);

    const result = await runner.run({ tool: "state.digest", args: {} });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const intent = (result.value.value as { intent: ToolIntent }).intent;
    expect(intent.effect).toBe("none");
    expect(intent.operation).toBe("state.digest");

    const rehearsal = await runner.run({ tool: "reminders.set", args: { message: "Hi", dueAt: 1 }, dryRun: true });
    expect(rehearsal.ok).toBe(true);
    if (rehearsal.ok) expect(rehearsal.value.status).toBe("dry-run");
  });
});
