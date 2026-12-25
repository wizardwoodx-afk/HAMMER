/**
 * Wiring test — classify.file must expose the ported deep analyzer signals.
 * The analyzers themselves are covered in classifier/extra/deepBinary.test.ts;
 * this proves the builtin tool actually consumes them (no dead port).
 */
import { describe, expect, it } from "vitest";
import type { ToolContext } from "../../shared/tool";
import type { ToolDeps } from "../types";
import { createClassifyFileTool } from "./classify";

const content = JSON.stringify({ name: "demo", version: "1.0.0", dependencies: {} });

const deps = {
  fs: {
    async readFile() {
      return { ok: true as const, content, bytes: content.length };
    },
    async stat() {
      return { kind: "file" as const, bytes: content.length, mtimeMs: 0 };
    },
    async writeFile() {
      return { ok: false as const, code: "unavailable", message: "not used" };
    },
    async appendFile() {
      return { ok: false as const, code: "unavailable", message: "not used" };
    },
    async list() {
      return [];
    },
    async mkdir() {
      return { ok: false as const, code: "unavailable", message: "not used" };
    },
    async rm() {
      return { ok: false as const, code: "unavailable", message: "not used" };
    },
    async rename() {
      return { ok: false as const, code: "unavailable", message: "not used" };
    },
    async exists() {
      return true;
    },
  },
  process: {
    async spawn() {
      return { ok: false as const, code: "unavailable", message: "not used" };
    },
  },
  clock: () => "2026-01-01T00:00:00.000Z",
} as unknown as ToolDeps;

const ctx: ToolContext = {
  runId: "test-run",
  workspaceRoot: "/workspace",
  principal: "tester",
  authorization: { mode: "readonly", decidedAt: "2026-01-01T00:00:00.000Z" },
  log: { debug() {}, info() {}, warn() {}, error() {} },
};

describe("classify.file deep signals", () => {
  it("returns bounded deep signature and text-probe projections", async () => {
    const tool = createClassifyFileTool(deps);
    const outcome = await tool.execute({ path: "package.json" }, ctx);

    expect(outcome.ok).toBe(true);
    const result = outcome.result;
    expect(result).toBeDefined();
    expect(Array.isArray(result!.deep.signatures)).toBe(true);
    expect(result!.deep.signatures.length).toBeLessThanOrEqual(8);
    expect(Array.isArray(result!.deep.textProbes)).toBe(true);
    expect(result!.deep.textProbes.length).toBeGreaterThan(0);
    expect(result!.deep.textProbes.length).toBeLessThanOrEqual(8);
    expect(result!.deep.textProbes[0]).toHaveProperty("probeId");
    expect(result!.deep.textProbes[0]).toHaveProperty("confidence");
  });
});
