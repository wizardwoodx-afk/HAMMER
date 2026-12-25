import { beforeEach, describe, expect, it } from "vitest";
import { setAssemblerIdCounter, validateGraph } from "./graph/model";
import { buildTeamStackGraph } from "./team-stack";

beforeEach(() => {
  setAssemblerIdCounter(0);
});

describe("buildTeamStackGraph", () => {
  it("generates a valid multi-agent SaaS Growth & Support Team graph", () => {
    const graph = buildTeamStackGraph("SaaS Growth & Support Team");
    expect(graph.name).toBe("SaaS Growth & Support Team");
    expect(validateGraph(graph)).toEqual({ ok: true, problems: [] });

    const kinds = new Set(graph.nodes.map((n) => n.kind));
    expect(kinds.has("trigger")).toBe(true);
    expect(kinds.has("agent")).toBe(true);
    expect(kinds.has("tool")).toBe(true);
    expect(kinds.has("approval")).toBe(true);
    expect(kinds.has("output")).toBe(true);

    const agentEngines = graph.nodes.filter((n) => n.kind === "agent").map((n) => n.engineId);
    expect(agentEngines).toHaveLength(3);
    expect(agentEngines).toContain("work");
    expect(agentEngines).toContain("personal");
  });

  it("generates a valid Personal Life & Finance Stack graph", () => {
    const graph = buildTeamStackGraph("Personal Life & Finance Stack");
    expect(validateGraph(graph)).toEqual({ ok: true, problems: [] });
    const engines = graph.nodes.filter((n) => n.kind === "agent").map((n) => n.engineId);
    expect(engines.filter((engine) => engine === "personal")).toHaveLength(2);
    expect(engines.filter((engine) => engine === "work")).toHaveLength(1);
  });

  it("generates a valid graph for arbitrary custom domain goals", () => {
    const graph = buildTeamStackGraph("Podcast Production & Distribution");
    expect(graph.name).toBe("Podcast Production & Distribution");
    expect(validateGraph(graph)).toEqual({ ok: true, problems: [] });
    expect(graph.nodes.filter((n) => n.kind === "agent")).toHaveLength(3);
  });
});
