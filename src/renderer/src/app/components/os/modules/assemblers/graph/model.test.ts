import { beforeEach, describe, expect, it } from "vitest";
import {
  AssemblerGraphError,
  NODE_SIZE,
  addNode,
  connect,
  createGraph,
  disconnect,
  moveNode,
  portPosition,
  removeNode,
  setAssemblerIdCounter,
  validateGraph,
} from "./model";
import type {
  AssemblerEngineId,
  AssemblerGraph,
  AssemblerNode,
  AssemblerNodeKind,
  AssemblerPortId,
} from "./model";

beforeEach(() => {
  setAssemblerIdCounter(0);
});

function add(
  graph: AssemblerGraph,
  kind: AssemblerNodeKind,
  over: { label?: string; x?: number; y?: number } = {}
): { graph: AssemblerGraph; nodeId: string } {
  return addNode(graph, {
    kind,
    label: over.label ?? kind,
    x: over.x ?? 0,
    y: over.y ?? 0,
  });
}

function expectCode(run: () => unknown, code: AssemblerGraphError["code"]): void {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(AssemblerGraphError);
    expect((error as AssemblerGraphError).code).toBe(code);
    return;
  }
  throw new Error(`expected AssemblerGraphError with code "${code}"`);
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child);
  }
  return value;
}

/** trigger -> agent -> output, fully wired. */
function chain(): AssemblerGraph {
  let graph = createGraph("chain");
  const trigger = add(graph, "trigger");
  graph = trigger.graph;
  const agent = add(graph, "agent", { x: 250 });
  graph = agent.graph;
  const output = add(graph, "output", { x: 500 });
  graph = output.graph;
  graph = connect(graph, { nodeId: trigger.nodeId, port: "out" }, agent.nodeId).graph;
  graph = connect(graph, { nodeId: agent.nodeId, port: "out" }, output.nodeId).graph;
  return graph;
}

describe("createGraph", () => {
  it("builds an empty version-1 graph with a deterministic id", () => {
    const graph = createGraph("  Support triage  ");
    expect(graph.name).toBe("Support triage");
    expect(graph.version).toBe(1);
    expect(graph.nodes).toEqual([]);
    expect(graph.edges).toEqual([]);
    expect(graph.id).toMatch(/^ag_\d+$/);
  });

  it("accepts an explicit id and falls back to a generated one", () => {
    expect(createGraph("flow", "custom-id").id).toBe("custom-id");
    expect(createGraph("flow", "   ").id).toMatch(/^ag_\d+$/);
  });

  it("tolerates an empty name", () => {
    expect(createGraph("   ").name).toBe("Untitled assembler");
  });

  it("never shares mutable arrays between graphs", () => {
    const first = createGraph("a");
    const second = createGraph("b");
    expect(first.nodes).not.toBe(second.nodes);
    expect(first.edges).not.toBe(second.edges);
    expect(first.id).not.toBe(second.id);
  });
});

describe("addNode", () => {
  it("appends a node and returns its generated id", () => {
    const graph = createGraph("flow");
    const { graph: next, nodeId } = addNode(graph, {
      kind: "agent",
      label: "  Research  ",
      x: 12,
      y: 34,
      agentId: "agent-7",
      engineId: "work",
      config: { retries: 2 },
    });
    expect(nodeId).toMatch(/^an_\d+$/);
    expect(next.nodes).toHaveLength(1);
    expect(next.nodes[0]).toEqual({
      id: nodeId,
      kind: "agent",
      label: "Research",
      x: 12,
      y: 34,
      agentId: "agent-7",
      engineId: "work",
      config: { retries: 2 },
    });
    expect(graph.nodes).toHaveLength(0);
  });

  it("generates unique ids for every node", () => {
    let graph = createGraph("flow");
    const ids = new Set<string>();
    for (let index = 0; index < 5; index += 1) {
      const added = add(graph, "agent", { x: index * 100 });
      graph = added.graph;
      ids.add(added.nodeId);
    }
    expect(ids.size).toBe(5);
  });

  it("skips ids already present in a loaded graph", () => {
    const seeded: AssemblerGraph = {
      ...createGraph("loaded"),
      nodes: [{ id: "an_1", kind: "agent", label: "Loaded", x: 0, y: 0 }],
    };
    const { nodeId } = add(seeded, "agent");
    expect(nodeId).not.toBe("an_1");
    expect(nodeId).toMatch(/^an_\d+$/);
  });

  it("copies config so later caller mutations cannot leak in", () => {
    const config: Record<string, unknown> = { retries: 2 };
    const { graph } = addNode(createGraph("flow"), {
      kind: "agent",
      label: "A",
      x: 0,
      y: 0,
      config,
    });
    config.retries = 9;
    expect(graph.nodes[0].config).toEqual({ retries: 2 });
  });

  it("rejects invalid input", () => {
    const graph = createGraph("flow");
    expectCode(
      () => addNode(graph, { kind: "http" as AssemblerNodeKind, label: "x", x: 0, y: 0 }),
      "invalid-input"
    );
    expectCode(() => addNode(graph, { kind: "agent", label: "   ", x: 0, y: 0 }), "invalid-input");
    expectCode(() => addNode(graph, { kind: "agent", label: "x", x: Number.NaN, y: 0 }), "invalid-input");
    expectCode(
      () => addNode(graph, { kind: "agent", label: "x", x: 0, y: 0, engineId: "cloud" as AssemblerEngineId }),
      "invalid-input"
    );
  });
});

describe("moveNode", () => {
  it("moves only the target node", () => {
    let graph = createGraph("flow");
    const first = add(graph, "trigger");
    graph = first.graph;
    const second = add(graph, "agent", { x: 250 });
    graph = second.graph;
    const moved = moveNode(graph, second.nodeId, 400, 120);
    expect(moved.nodes.find((node) => node.id === second.nodeId)).toMatchObject({ x: 400, y: 120 });
    expect(moved.nodes.find((node) => node.id === first.nodeId)).toMatchObject({ x: 0, y: 0 });
    expect(graph.nodes.find((node) => node.id === second.nodeId)).toMatchObject({ x: 250, y: 0 });
  });

  it("rejects unknown nodes and non-finite coordinates", () => {
    const graph = add(createGraph("flow"), "agent").graph;
    expectCode(() => moveNode(graph, "ghost", 0, 0), "unknown-node");
    expectCode(() => moveNode(graph, graph.nodes[0].id, Number.POSITIVE_INFINITY, 0), "invalid-input");
  });
});

describe("connect", () => {
  it("adds an edge with a deterministic id", () => {
    let graph = createGraph("flow");
    const source = add(graph, "trigger");
    graph = source.graph;
    const target = add(graph, "agent", { x: 250 });
    graph = target.graph;
    const { graph: next, edgeId } = connect(graph, { nodeId: source.nodeId, port: "out" }, target.nodeId);
    expect(edgeId).toMatch(/^ae_\d+$/);
    expect(next.edges).toEqual([
      { id: edgeId, from: source.nodeId, to: target.nodeId, fromPort: "out" },
    ]);
    expect(graph.edges).toHaveLength(0);
  });

  it("exposes only out from trigger, agent and output", () => {
    for (const kind of ["trigger", "agent", "output"] as const) {
      const source = add(createGraph("ports"), kind);
      const target = add(source.graph, "agent", { x: 300 });
      expectCode(
        () => connect(target.graph, { nodeId: source.nodeId, port: "true" }, target.nodeId),
        "invalid-port"
      );
      expect(
        connect(target.graph, { nodeId: source.nodeId, port: "out" }, target.nodeId).graph.edges
      ).toHaveLength(1);
    }
  });

  it("exposes true and false from a gate, but not out", () => {
    const gate = add(createGraph("ports"), "gate");
    const target = add(gate.graph, "output", { x: 300 });
    expectCode(
      () => connect(target.graph, { nodeId: gate.nodeId, port: "out" }, target.nodeId),
      "invalid-port"
    );
    const truthy = connect(target.graph, { nodeId: gate.nodeId, port: "true" }, target.nodeId);
    expect(truthy.graph.edges).toHaveLength(1);
    const falsy = connect(truthy.graph, { nodeId: gate.nodeId, port: "false" }, target.nodeId);
    expect(falsy.graph.edges).toHaveLength(2);
  });

  it("rejects an unknown port at runtime", () => {
    const source = add(createGraph("ports"), "agent");
    const target = add(source.graph, "agent", { x: 300 });
    expectCode(
      () =>
        connect(
          target.graph,
          { nodeId: source.nodeId, port: "sideways" as unknown as AssemblerPortId },
          target.nodeId
        ),
      "invalid-port"
    );
  });

  it("rejects unknown endpoints", () => {
    const graph = add(createGraph("flow"), "agent").graph;
    expectCode(() => connect(graph, { nodeId: "ghost", port: "out" }, graph.nodes[0].id), "unknown-node");
    expectCode(() => connect(graph, { nodeId: graph.nodes[0].id, port: "out" }, "ghost"), "unknown-node");
  });

  it("rejects self edges", () => {
    const graph = add(createGraph("flow"), "agent").graph;
    expectCode(
      () => connect(graph, { nodeId: graph.nodes[0].id, port: "out" }, graph.nodes[0].id),
      "self-edge"
    );
  });

  it("rejects duplicate connections but allows a second gate branch", () => {
    const gate = add(createGraph("flow"), "gate");
    const target = add(gate.graph, "agent", { x: 300 });
    const first = connect(target.graph, { nodeId: gate.nodeId, port: "true" }, target.nodeId);
    expectCode(
      () => connect(first.graph, { nodeId: gate.nodeId, port: "true" }, target.nodeId),
      "duplicate-edge"
    );
    expect(() =>
      connect(first.graph, { nodeId: gate.nodeId, port: "false" }, target.nodeId)
    ).not.toThrow();
  });

  it("refuses a cycle A -> B -> C -> A", () => {
    let graph = createGraph("loop");
    const a = add(graph, "agent");
    graph = a.graph;
    const b = add(graph, "agent", { x: 250 });
    graph = b.graph;
    const c = add(graph, "agent", { x: 500 });
    graph = c.graph;
    graph = connect(graph, { nodeId: a.nodeId, port: "out" }, b.nodeId).graph;
    graph = connect(graph, { nodeId: b.nodeId, port: "out" }, c.nodeId).graph;
    expectCode(() => connect(graph, { nodeId: c.nodeId, port: "out" }, a.nodeId), "cycle");
    expectCode(() => connect(graph, { nodeId: b.nodeId, port: "out" }, a.nodeId), "cycle");
  });

  it("allows converging branches into one target", () => {
    let graph = createGraph("join");
    const a = add(graph, "agent");
    graph = a.graph;
    const b = add(graph, "agent", { x: 0, y: 200 });
    graph = b.graph;
    const target = add(graph, "output", { x: 400 });
    graph = target.graph;
    graph = connect(graph, { nodeId: a.nodeId, port: "out" }, target.nodeId).graph;
    expect(() => connect(graph, { nodeId: b.nodeId, port: "out" }, target.nodeId)).not.toThrow();
  });
});

describe("disconnect", () => {
  it("removes only the given edge", () => {
    const graph = chain();
    const [first, second] = graph.edges;
    const next = disconnect(graph, first.id);
    expect(next.edges).toEqual([second]);
    expect(graph.edges).toHaveLength(2);
  });

  it("is a no-op for unknown edges", () => {
    const graph = chain();
    expect(disconnect(graph, "ghost")).toEqual(graph);
  });
});

describe("removeNode", () => {
  it("removes the node and every attached edge", () => {
    const graph = chain();
    const agent = graph.nodes[1];
    const next = removeNode(graph, agent.id);
    expect(next.nodes.map((node) => node.id)).toEqual([graph.nodes[0].id, graph.nodes[2].id]);
    expect(next.edges).toEqual([]);
    expect(graph.nodes).toHaveLength(3);
    expect(graph.edges).toHaveLength(2);
  });

  it("keeps unrelated edges", () => {
    let graph = createGraph("flow");
    const a = add(graph, "agent");
    graph = a.graph;
    const b = add(graph, "agent", { x: 250 });
    graph = b.graph;
    const c = add(graph, "agent", { x: 500 });
    graph = c.graph;
    graph = connect(graph, { nodeId: a.nodeId, port: "out" }, b.nodeId).graph;
    graph = connect(graph, { nodeId: b.nodeId, port: "out" }, c.nodeId).graph;
    const next = removeNode(graph, c.nodeId);
    expect(next.edges).toHaveLength(1);
    expect(next.edges[0].from).toBe(a.nodeId);
  });

  it("is a no-op for unknown nodes", () => {
    const graph = chain();
    expect(removeNode(graph, "ghost")).toEqual(graph);
  });
});

describe("validateGraph", () => {
  it("accepts a fully wired trigger -> agent -> output chain", () => {
    expect(validateGraph(chain())).toEqual({ ok: true, problems: [] });
  });

  it("requires exactly one trigger", () => {
    const empty = validateGraph(createGraph("empty"));
    expect(empty.ok).toBe(false);
    expect(empty.problems.some((problem) => problem.includes("exactly one trigger"))).toBe(true);

    let graph = createGraph("twice");
    const first = add(graph, "trigger");
    graph = first.graph;
    const second = add(graph, "trigger", { x: 250 });
    graph = second.graph;
    const report = validateGraph(graph);
    expect(report.problems.some((problem) => problem.includes("found 2"))).toBe(true);
  });

  it("flags nodes unreachable from the trigger", () => {
    let graph = createGraph("island");
    const trigger = add(graph, "trigger");
    graph = trigger.graph;
    const agent = add(graph, "agent", { x: 250 });
    graph = agent.graph;
    graph = connect(graph, { nodeId: trigger.nodeId, port: "out" }, agent.nodeId).graph;
    const island = add(graph, "agent", { x: 0, y: 300 });
    graph = island.graph;
    const report = validateGraph(graph);
    expect(report.ok).toBe(false);
    expect(
      report.problems.some((problem) => problem === `node "${island.nodeId}" is not reachable from the trigger`)
    ).toBe(true);
  });

  it("flags edges whose endpoints do not exist", () => {
    const trigger: AssemblerNode = { id: "t", kind: "trigger", label: "T", x: 0, y: 0 };
    const graph: AssemblerGraph = {
      ...createGraph("broken"),
      nodes: [trigger],
      edges: [{ id: "e1", from: "t", to: "ghost", fromPort: "out" }],
    };
    const report = validateGraph(graph);
    expect(report.ok).toBe(false);
    expect(report.problems.some((problem) => problem.includes('"ghost"'))).toBe(true);
  });

  it("flags cycles that bypass connect", () => {
    const nodes: AssemblerNode[] = [
      { id: "t", kind: "trigger", label: "T", x: 0, y: 0 },
      { id: "a", kind: "agent", label: "A", x: 250, y: 0 },
      { id: "b", kind: "agent", label: "B", x: 500, y: 0 },
    ];
    const graph: AssemblerGraph = {
      ...createGraph("loop"),
      nodes,
      edges: [
        { id: "e1", from: "t", to: "a", fromPort: "out" },
        { id: "e2", from: "a", to: "b", fromPort: "out" },
        { id: "e3", from: "b", to: "a", fromPort: "out" },
      ],
    };
    const report = validateGraph(graph);
    expect(report.ok).toBe(false);
    expect(report.problems.some((problem) => problem.startsWith("cycle detected:"))).toBe(true);
  });

  it("flags a dangling output with no incoming edge", () => {
    const graph = add(chain(), "output", { x: 0, y: 300 }).graph;
    const report = validateGraph(graph);
    expect(report.problems.some((problem) => problem.includes("has no incoming edge"))).toBe(true);
  });

  it("flags a dead end that is not an output", () => {
    let graph = createGraph("dead");
    const trigger = add(graph, "trigger");
    graph = trigger.graph;
    const agent = add(graph, "agent", { x: 250 });
    graph = agent.graph;
    graph = connect(graph, { nodeId: trigger.nodeId, port: "out" }, agent.nodeId).graph;
    const report = validateGraph(graph);
    expect(report.problems).toContain(`node "${agent.nodeId}" has no outgoing edge`);
  });

  it("tolerates malformed data instead of crashing", () => {
    expect(validateGraph(null as unknown as AssemblerGraph)).toEqual({
      ok: false,
      problems: ["graph must have nodes and edges arrays"],
    });

    const graph: AssemblerGraph = {
      ...createGraph("broken"),
      nodes: [null as unknown as AssemblerNode, { id: "" } as unknown as AssemblerNode],
    };
    const report = validateGraph(graph);
    expect(report.ok).toBe(false);
    expect(report.problems.filter((problem) => problem.includes("malformed"))).toHaveLength(2);
  });
});

describe("portPosition", () => {
  const node: AssemblerNode = { id: "n", kind: "gate", label: "Gate", x: 10, y: 20 };

  it("puts in on the left edge and out on the right edge, vertically centered", () => {
    expect(portPosition(node, "in")).toEqual({ x: 10, y: 20 + NODE_SIZE.height / 2 });
    expect(portPosition(node, "out")).toEqual({ x: 10 + NODE_SIZE.width, y: 20 + NODE_SIZE.height / 2 });
  });

  it("splits the gate branches between a third and two thirds of the height", () => {
    expect(portPosition(node, "true")).toEqual({ x: 10 + NODE_SIZE.width, y: 20 + NODE_SIZE.height / 3 });
    expect(portPosition(node, "false")).toEqual({
      x: 10 + NODE_SIZE.width,
      y: 20 + (NODE_SIZE.height * 2) / 3,
    });
  });

  it("rejects an unknown port at runtime", () => {
    expectCode(
      () => portPosition(node, "sideways" as unknown as AssemblerPortId),
      "invalid-port"
    );
  });
});

describe("AssemblerGraphError", () => {
  it("carries a stable code and a readable message", () => {
    const error = new AssemblerGraphError("cycle");
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe("AssemblerGraphError");
    expect(error.code).toBe("cycle");
    expect(error.message.length).toBeGreaterThan(0);
    expect(new AssemblerGraphError("invalid-input", "custom").message).toBe("custom");
  });
});

describe("immutability", () => {
  it("never mutates a frozen input graph", () => {
    const graph = deepFreeze(chain());
    const snapshot = structuredClone(graph);
    const added = addNode(graph, { kind: "agent", label: "Extra", x: 0, y: 200 });
    const moved = moveNode(graph, graph.nodes[0].id, 42, 43);
    const linked = connect(graph, { nodeId: graph.nodes[0].id, port: "out" }, graph.nodes[2].id);
    const cut = disconnect(graph, graph.edges[0].id);
    const pruned = removeNode(graph, graph.nodes[1].id);

    expect(graph).toEqual(snapshot);
    expect(added.graph).not.toBe(graph);
    expect(moved).not.toBe(graph);
    expect(linked.graph).not.toBe(graph);
    expect(cut).not.toBe(graph);
    expect(pruned).not.toBe(graph);
  });
});
